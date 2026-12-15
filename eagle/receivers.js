const SurfaceReceivers = (() => {
    const t = (typeof SurfaceLocale !== "undefined" ? SurfaceLocale : require("./locale")).t;
    const fs = require("fs").promises;
    const path = require("path");

    const crypto = require("crypto");
    const {COPYFILE_EXCL} = require("fs").constants;
    const backupRoot = () => path.join(process.env.LOCALAPPDATA, "EagleMaterialBridgeV2", "ReceiverBackups");
    const receiverId = /^PLUGIN_ID\s*=\s*(?:1074746|105987631)\b/m;

    async function directories(root) {
        try {
            const entries = await fs.readdir(root, {withFileTypes:true});
            return entries.filter(e => e.isDirectory() || e.isSymbolicLink()).map(e => e.name);
        } catch (error) {
            if (error.code === "ENOENT") return [];
            throw error;
        }
    }
    async function read(file) {
        try { return await fs.readFile(file, "utf8"); }
        catch (error) { if (error.code === "ENOENT") return ""; throw error; }
    }
    async function exists(file) {
        try { return (await fs.stat(file)).isFile(); }
        catch (error) { if (error.code === "ENOENT") return false; throw error; }
    }
    async function installations(env = process.env) {
        const programs = env.ProgramW6432 || env.ProgramFiles;
        const maxon = path.join(env.APPDATA, "Maxon");
        const profiles = await directories(maxon);
        const rows = [];
        for (const app of (await directories(programs)).filter(n => /^Maxon Cinema 4D /i.test(n))) {
            const root = path.join(programs, app);
            if (!await exists(path.join(root, "Cinema 4D.exe"))) continue;
            const roots = [root, ...profiles.filter(n => n.startsWith(app + "_")).map(n => path.join(maxon, n))];
            const locations = [];
            for (const base of roots) {
                const file = path.join(base, "plugins", "EagleOctane", "EagleOctane.pyp");
                if (receiverId.test(await read(file))) locations.push(file);
            }
            rows.push({name:app.replace(/^Maxon /, ""), root, locations, profiles:roots.slice(1)});
        }
        const foundation = path.join(programs, "Blender Foundation");
        for (const app of await directories(foundation)) {
            const version = /^Blender (\d+\.\d+)/i.exec(app)?.[1];
            const root = path.join(foundation, app);
            if (!version || !await exists(path.join(root, "blender.exe"))) continue;
            const repos = path.join(env.APPDATA, "Blender Foundation", "Blender", version, "extensions");
            const locations = [];
            const candidates = new Set((await directories(repos)).map(repo => path.join(repos,repo)));
            // Include registered external repositories even when the GUI is closed.
            let repositories;
            try {
                const list = await blenderCommand(root, ["repo-list"]);
                repositories = parseRepositories(list.stdout);
                for (const repo of repositories) candidates.add(repo.dir);
            } catch { /* Older Blender versions may not expose the extensions CLI. */ }
            for (const dir of candidates) {
                const version = await installedBlenderVersion(dir);
                if (version) locations.push({dir, version});
            }
            rows.push({name:app, root, locations, repositories, repository:path.join(repos,"user_default")});
        }
        return rows;
    }
    function blenderCommand(root, args) {
        const exec = require("util").promisify(require("child_process").execFile);
        return exec(path.join(root, "blender.exe"), ["--command", "extension", ...args],
            {windowsHide:true, timeout:args[0] === "repo-list" ? 10000 : 120000});
    }
    function parseRepositories(output) {
        let id;
        const repos = [];
        for (const line of output.split(/\r?\n/)) {
            const header = /^(\w+):$/.exec(line.trimEnd());
            if (header) id = header[1];
            const entry = /^\s+directory: "(.*)"$/.exec(line.trimEnd());
            if (id && entry && path.isAbsolute(entry[1])) repos.push({id,dir:entry[1]});
        }
        return repos;
    }
    async function installedBlenderVersion(dir) {
        const addon = path.join(dir,"eagle_material_bridge");
        const manifest = await read(path.join(addon,"blender_manifest.toml"));
        if (!/^id\s*=\s*"eagle_material_bridge"/m.test(manifest) || !await exists(path.join(addon,"__init__.py"))) return "";
        return /^version\s*=\s*"([^"]+)"/m.exec(manifest)?.[1] || "";
    }
    async function blenderBundle(bundle) {
        const packages = (await fs.readdir(bundle)).filter(f=>/^eagle_material_bridge-\d+\.\d+\.\d+\.zip$/.test(f));
        if (packages.length !== 1) throw new Error(t("receivers.bundledBlenderExtensionIsMissingOrDuplicated"));
        const file = packages[0];
        return {file:path.join(bundle,file), version:file.slice("eagle_material_bridge-".length,-4)};
    }
    async function statEntry(file) {
        try { return await fs.lstat(file); }
        catch (error) { if (error.code === "ENOENT") return null; throw error; }
    }
    async function resolvedDirectory(dir) {
        if (await statEntry(dir)) return fs.realpath(dir);
        if (path.dirname(dir) === dir) throw new Error(t("plugin.enterAnAbsolutePluginDirectory"));
        return path.join(await resolvedDirectory(path.dirname(dir)), path.basename(dir));
    }
    function changed() {
        return new Error(t("receivers.planChanged"));
    }
    // Install the native tag's description alongside the receiver. Resource
    // files are immutable. Never replace an unrelated file or follow links.
    async function tagResources(bundle, target) {
        const root = path.dirname(target);
        const source = path.join(bundle, "res");
        const dir = path.join(root, "res");
        const missing = [];
        async function visit(from, to) {
            const folder = await statEntry(to);
            if (folder && !folder.isDirectory()) return false;
            for (const name of (await fs.readdir(from)).sort()) {
                const file = path.join(from,name), out = path.join(to,name);
                const stat = await fs.lstat(file);
                if (stat.isDirectory()) {
                    if (!await visit(file,out)) return false;
                } else if (stat.isFile()) {
                    const dest = await statEntry(out);
                    if (!dest) missing.push({file,out});
                    else if (!dest.isFile() || (await read(out)).replace(/\r\n/g,"\n") !==
                             (await read(file)).replace(/\r\n/g,"\n")) return false;
                } else return false;
            }
            return true;
        }
        return await visit(source,dir) ? missing : null;
    }
    async function inspect(app, target, pluginRoot) {
        const bundle = path.join(pluginRoot, "packages");
        const entry = await statEntry(target);
        if (app.profiles) {
            const source = path.join(bundle, "EagleOctane.pyp");
            const resources = await tagResources(bundle,target);
            if (!resources) return {status:"conflict"};
            if (!entry) return {status:"missing", source, resources};
            if (!entry.isFile()) return {status:"conflict"};
            const content = await fs.readFile(target, "utf8");
            if (!receiverId.test(content)) return {status:"conflict"};
            const bundled = await fs.readFile(source, "utf8");
            const current = content.replace(/\r\n/g,"\n") === bundled.replace(/\r\n/g,"\n");
            return {status:current && !resources.length ? "current" : "update", source, resources};
        }
        const {file:source, version} = await blenderBundle(bundle);
        if (!entry) return {status:"missing", source, version};
        if (!entry.isDirectory()) return {status:"conflict"};
        const previous = await installedBlenderVersion(path.dirname(target));
        if (!previous) return {status:"conflict"};
        const status = previous === version ? "current" :
            previous.localeCompare(version, "en", {numeric:true}) > 0 ? "newer" : "update";
        return {status, previous, version, source};
    }
    function targetPath(app, dir) {
        return app.profiles ? path.join(dir, "EagleOctane", "EagleOctane.pyp") : path.join(dir, "eagle_material_bridge");
    }
    async function installationStatus(app, dir, pluginRoot) {
        if (!path.isAbsolute(dir)) return "invalid";
        return (await inspect(app, targetPath(app,dir), pluginRoot)).status;
    }
    async function fingerprint(target) {
        const digest = crypto.createHash("sha256");
        async function visit(file, relative) {
            const stat = await fs.lstat(file);
            if (!stat.isFile() && !stat.isDirectory()) throw new Error(t("receivers.unsupportedEntry"));
            digest.update(JSON.stringify([relative, stat.isFile() ? stat.size : "dir"]) + "\n");
            if (stat.isDirectory()) {
                for (const name of (await fs.readdir(file)).sort()) {
                    await visit(path.join(file,name), path.join(relative,name));
                }
            } else {
                for await (const chunk of require("fs").createReadStream(file)) digest.update(chunk);
            }
        }
        await visit(target, "");
        return digest.digest("hex");
    }
    function repository(repos, dir) {
        if (!repos) throw new Error(t("receivers.repositoriesUnavailable"));
        const existing = repos.find(repo => path.relative(repo.dir, dir) === "");
        if (existing) return {id:existing.id, register:false};
        const suffix = crypto.createHash("sha256").update(dir.toLowerCase()).digest("hex").slice(0,12);
        const id = "surface_" + suffix;
        if (repos.some(repo => repo.id === id)) throw changed();
        return {id, register:true};
    }
    async function planInstall(app, dir, pluginRoot) {
        if (!path.isAbsolute(dir) || (process.platform === "win32" && path.parse(dir).root.length === 1)) {
            throw new Error(t("plugin.enterAnAbsolutePluginDirectory"));
        }
        const requested = targetPath(app,path.resolve(dir));
        const target = path.join(await resolvedDirectory(path.dirname(requested)), path.basename(requested));
        const info = await inspect(app, target, pluginRoot);
        const plan = {app, dir, target, ...info};
        if (info.status === "update") plan.original = await fingerprint(target);
        if (info.status === "update" || info.status === "missing") {
            plan.bundled = await fingerprint(info.source);
            if (app.profiles) plan.bundled += await fingerprint(path.join(path.dirname(info.source),"res"));
            if (!app.profiles) plan.repo = repository(app.repositories, path.dirname(target));
        }
        return plan;
    }
    async function backup(plan) {
        const root = await resolvedDirectory(backupRoot());
        const relative = path.relative(plan.target, root);
        if (!relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)))
            throw new Error(t("receivers.backupOverlap"));
        await fs.mkdir(root, {recursive:true});
        const folder = await fs.mkdtemp(path.join(root, new Date().toISOString().replace(/:/g,"-") + "-"));
        const copy = path.join(folder, path.basename(plan.target));
        try {
            await fs.cp(plan.target, copy, {recursive:true, force:false, errorOnExist:true});
            if (await fingerprint(copy) !== plan.original) throw changed();
            await fs.writeFile(path.join(folder,"RESTORE.txt"), [
                plan.app.name, plan.target, "", t(plan.app.profiles ? "receivers.restoreFile" : "receivers.restoreFolder")
            ].join("\r\n"), {flag:"wx"});
            return folder;
        } catch (error) {
            await fs.rm(folder, {recursive:true, force:true});
            throw new Error(t("receivers.backupFailed", {reason:error.message}));
        }
    }
    async function install(plan, pluginRoot) {
        if (!["missing","update"].includes(plan.status)) throw changed();
        const latest = await planInstall(plan.app, plan.dir, pluginRoot);
        if (latest.target !== plan.target || latest.status !== plan.status || latest.original !== plan.original ||
            JSON.stringify(latest.resources) !== JSON.stringify(plan.resources) ||
            latest.bundled !== plan.bundled || latest.repo?.id !== plan.repo?.id || latest.repo?.register !== plan.repo?.register)
            throw changed();

        const folder = plan.status === "update" ? await backup(plan) : null;
        async function checkTarget() {
            if (plan.status === "missing" ? await statEntry(plan.target) : await fingerprint(plan.target) !== plan.original)
                throw changed();
        }
        try {
            if (plan.app.profiles) {
                await fs.mkdir(path.dirname(plan.target), {recursive:true});
                for (const {file,out} of latest.resources) {
                    await fs.mkdir(path.dirname(out),{recursive:true});
                    if (await fs.realpath(path.dirname(out)) !== path.dirname(out)) throw changed();
                    await fs.copyFile(file,out,COPYFILE_EXCL);
                }
                if (!folder) {
                    await fs.copyFile(plan.source, plan.target, COPYFILE_EXCL);
                } else {
                    const temp = plan.target + "." + crypto.randomUUID() + ".tmp";
                    try {
                        await fs.copyFile(plan.source, temp, COPYFILE_EXCL);
                        await checkTarget();
                        await fs.rename(temp, plan.target);
                    } finally { await fs.rm(temp,{force:true}); }
                }
            } else {
                const dir = path.dirname(plan.target);
                const lookup = async () => {
                    const {stdout} = await blenderCommand(plan.app.root, ["repo-list"]);
                    return repository(parseRepositories(stdout), dir);
                };
                const before = await lookup();
                if (before.register !== plan.repo.register || before.id !== plan.repo.id) throw changed();
                await checkTarget();
                if (plan.repo.register) {
                    await blenderCommand(plan.app.root, ["repo-add",plan.repo.id,"--name","Surface Bridge","--directory",dir]);
                    const repo = await lookup();
                    if (repo.register || repo.id !== plan.repo.id) throw changed();
                    await checkTarget();
                }
                await blenderCommand(plan.app.root, ["install-file","--repo",plan.repo.id,"--enable",plan.source]);
            }
            if ((await inspect(plan.app, plan.target, pluginRoot)).status !== "current")
                throw new Error(t("plugin.receiverMissingFromDestination"));
            return folder;
        } catch (error) {
            error.backupFolder = folder;
            throw error;
        }
    }
    return {installations, installationStatus, planInstall, install, backupRoot};
})();
if (typeof module !== "undefined") module.exports = SurfaceReceivers;
