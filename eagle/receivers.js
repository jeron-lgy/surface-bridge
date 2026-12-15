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
    const receiverVersion = text => /^RECEIVER_VERSION\s*=\s*"(\d+\.\d+\.\d+)"/m.exec(text)?.[1] || "";
    const normalized = text => text.replace(/\r\n/g,"\n");
    async function tagResources(bundle, target, previous) {
        const source = path.join(bundle, "res");
        const history = JSON.parse(await fs.readFile(path.join(bundle,"c4d-resources.json"),"utf8"));
        const changes = [];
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
                    const key = path.relative(source,file).split(path.sep).join("/");
                    if (dest) {
                        if (!dest.isFile()) return false;
                        const original = normalized(await read(out));
                        if (original === normalized(await read(file))) continue;
                        const digest = crypto.createHash("sha256").update(original).digest("hex");
                        if (history[previous]?.[key] !== digest) return false;
                    }
                    changes.push({file,out,replace:!!dest});
                } else return false;
            }
            return true;
        }
        return await visit(source,path.join(path.dirname(target),"res")) ? changes : null;
    }
    async function inspect(app, target, pluginRoot) {
        const bundle = path.join(pluginRoot, "packages");
        const entry = await statEntry(target);
        if (app.profiles) {
            const source = path.join(bundle, "EagleOctane.pyp");
            if (entry && !entry.isFile()) return {status:"conflict"};
            const content = entry ? await fs.readFile(target,"utf8") : "";
            if (entry && !receiverId.test(content)) return {status:"conflict"};
            const bundled = await fs.readFile(source, "utf8");
            const previous = receiverVersion(content), version = receiverVersion(bundled);
            if (previous && previous.localeCompare(version,"en",{numeric:true}) > 0)
                return {status:"newer",previous,version};
            const resources = await tagResources(bundle,target,previous);
            if (!resources) return {status:"conflict"};
            const current = normalized(content) === normalized(bundled) && !resources.length;
            return {status:!entry ? "missing" : current ? "current" : "update", source, resources,previous,version};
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
        if (app.profiles && (await statEntry(path.dirname(requested)))?.isSymbolicLink())
            throw new Error(t("receivers.unsupportedEntry"));
        const target = path.join(await resolvedDirectory(path.dirname(requested)), path.basename(requested));
        const info = await inspect(app, target, pluginRoot);
        const plan = {app, dir, target, ...info};
        if (app.profiles && (info.status === "missing" || info.status === "update")) {
            plan.tree = path.dirname(target);
            if (await statEntry(plan.tree)) plan.original = await fingerprint(plan.tree);
        } else if (info.status === "update") plan.original = await fingerprint(target);
        if (info.status === "update" || info.status === "missing") {
            plan.bundled = await fingerprint(info.source);
            if (app.profiles) plan.bundled += await fingerprint(path.join(path.dirname(info.source),"res"));
            if (!app.profiles) plan.repo = repository(app.repositories, path.dirname(target));
        }
        return plan;
    }
    async function backup(plan) {
        const root = await resolvedDirectory(backupRoot());
        const relative = path.relative(plan.tree || plan.target, root);
        if (!relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)))
            throw new Error(t("receivers.backupOverlap"));
        await fs.mkdir(root, {recursive:true});
        const folder = await fs.mkdtemp(path.join(root, new Date().toISOString().replace(/:/g,"-") + "-"));
        const copy = path.join(folder, path.basename(plan.tree || plan.target));
        try {
            await fs.cp(plan.tree || plan.target, copy, {recursive:true, force:false, errorOnExist:true});
            if (await fingerprint(copy) !== plan.original) throw changed();
            // Keep the legacy single-file backup path for older recovery instructions.
            if (plan.tree && await statEntry(plan.target))
                await fs.copyFile(path.join(copy,path.basename(plan.target)),path.join(folder,path.basename(plan.target)),COPYFILE_EXCL);
            await fs.writeFile(path.join(folder,"RESTORE.txt"), [
                plan.app.name, plan.target, "", t(plan.app.profiles ? "receivers.restoreFile" : "receivers.restoreFolder")
            ].join("\r\n"), {flag:"wx"});
            return folder;
        } catch (error) {
            await fs.rm(folder, {recursive:true, force:true});
            throw new Error(t("receivers.backupFailed", {reason:error.message}));
        }
    }
    // Prepare a complete sibling tree before switching the receiver and resources together.
    async function installC4D(plan, pluginRoot) {
        const parent = path.dirname(plan.tree);
        await fs.mkdir(parent,{recursive:true});
        const work = await fs.mkdtemp(path.join(parent,".sb-update-"));
        const staged = path.join(work,"next"), old = path.join(work,"previous");
        let moved = false, activated = false;
        try {
            if (plan.original) {
                await fs.cp(plan.tree,staged,{recursive:true,force:false,errorOnExist:true});
                if (await fingerprint(staged) !== plan.original) throw changed();
            } else await fs.mkdir(staged);
            for (const {file,out,replace} of plan.resources) {
                const dest = path.join(staged,path.relative(plan.tree,out));
                await fs.mkdir(path.dirname(dest),{recursive:true});
                await fs.copyFile(file,dest,replace ? 0 : COPYFILE_EXCL);
            }
            const script = path.join(staged,path.basename(plan.target));
            await fs.copyFile(plan.source,script);
            if ((await inspect(plan.app,script,pluginRoot)).status !== "current") throw changed();
            const fresh = await planInstall(plan.app,plan.dir,pluginRoot);
            if (fresh.target !== plan.target || fresh.original !== plan.original ||
                fresh.bundled !== plan.bundled || fresh.status !== plan.status) throw changed();
            if (plan.original) {
                await fs.rename(plan.tree,old);
                moved = true;
                if (await fingerprint(old) !== plan.original) throw changed();
            }
            await fs.rename(staged,plan.tree);
            activated = true;
            if ((await inspect(plan.app,plan.target,pluginRoot)).status !== "current")
                throw new Error(t("plugin.receiverMissingFromDestination"));
            moved = false;
        } catch (error) {
            try {
                if (activated) await fs.rename(plan.tree,staged);
                if (moved) await fs.rename(old,plan.tree);
                moved = false;
            } catch (rollback) {
                throw new Error(t("receivers.rollbackFailed",{folder:work,reason:rollback.message}));
            }
            throw error;
        } finally {
            // Never remove the displaced tree if restoring it failed.
            if (!moved) await fs.rm(work,{recursive:true,force:true}).catch(()=>{});
        }
    }
    async function install(plan, pluginRoot) {
        if (!["missing","update"].includes(plan.status)) throw changed();
        const latest = await planInstall(plan.app, plan.dir, pluginRoot);
        if (latest.target !== plan.target || latest.status !== plan.status || latest.original !== plan.original ||
            JSON.stringify(latest.resources) !== JSON.stringify(plan.resources) ||
            latest.bundled !== plan.bundled || latest.repo?.id !== plan.repo?.id || latest.repo?.register !== plan.repo?.register)
            throw changed();

        const folder = plan.original ? await backup(plan) : null;
        async function checkTarget() {
            if (plan.status === "missing" ? await statEntry(plan.target) : await fingerprint(plan.target) !== plan.original)
                throw changed();
        }
        try {
            if (plan.app.profiles) {
                await installC4D(latest,pluginRoot);
                return folder;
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
