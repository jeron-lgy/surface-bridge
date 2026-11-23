const SurfaceReceivers = (() => {
    const t = (typeof SurfaceLocale !== "undefined" ? SurfaceLocale : require("./locale")).t;
    const fs = require("fs").promises;
    const path = require("path");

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
            try {
                const list = await blenderCommand(root, ["repo-list"]);
                for (const repo of parseRepositories(list.stdout)) candidates.add(repo.dir);
            } catch { /* Older Blender versions may not expose the extensions CLI. */ }
            for (const dir of candidates) {
                const version = await installedBlenderVersion(dir);
                if (version) locations.push({dir, version});
            }
            rows.push({name:app, root, locations, repository:path.join(repos,"user_default")});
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
    async function installationStatus(app, dir, pluginRoot) {
        if (!path.isAbsolute(dir)) return "missing";
        const bundle = path.join(pluginRoot, "packages");
        if (app.profiles) {
            const source = await read(path.join(dir,"EagleOctane","EagleOctane.pyp"));
            if (!receiverId.test(source)) return "missing";
            const expected = await fs.readFile(path.join(bundle,"EagleOctane.pyp"),"utf8");
            return source.replace(/\r\n/g,"\n") === expected.replace(/\r\n/g,"\n") ? "current" : "update";
        }
        const version = await installedBlenderVersion(dir);
        if (!version) return "missing";
        const expected = (await blenderBundle(bundle)).version;
        if (version === expected) return "current";
        return version.localeCompare(expected, "en", {numeric:true}) > 0 ? "newer" : "update";
    }
    async function install(app, pluginRoot, destination) {
        const bundle = path.join(pluginRoot, "packages");
        if (!app.profiles) {
            const command = args => blenderCommand(app.root,args);
            const dir = destination || app.repository;
            if (!path.isAbsolute(dir)) throw new Error(t("receivers.enterAnAbsoluteExtensionRepositoryPath"));
            if (await installationStatus(app,dir,pluginRoot) === "newer") throw new Error(t("receivers.aNewerVersionIsAlreadyInstalled"));
            const normalize = p => path.resolve(p).toLowerCase();
            const {stdout} = await command(["repo-list"]);
            let repo = parseRepositories(stdout).find(r=>normalize(r.dir) === normalize(dir))?.id;
            if (!repo) {
                repo = "surface_" + require("crypto").createHash("sha256").update(normalize(dir)).digest("hex").slice(0,12);
                await command(["repo-add",repo,"--name","Surface Bridge","--directory",dir]);
            }
            await command(["install-file","--repo",repo,"--enable",(await blenderBundle(bundle)).file]);
            return;
        }
        if (!path.isAbsolute(destination) || !/^[^/\\]+[.]pyp$/i.test(path.basename(destination)) ||
            path.basename(destination).toLowerCase() !== "eagleoctane.pyp") throw new Error(t("receivers.chooseAReceiverPluginLocation"));
        const dir = path.dirname(destination);
        await fs.mkdir(dir, {recursive:true});
        const previous = await read(destination);
        if (previous && !receiverId.test(previous))
            throw new Error(t("receivers.aDifferentPluginAlreadyExistsHere"));
        const temp = destination + "." + require("crypto").randomUUID() + ".tmp";
        try {
            await fs.copyFile(path.join(bundle, "EagleOctane.pyp"), temp);
            await fs.rename(temp, destination);
        } finally { await fs.rm(temp, {force:true}); }
    }
    return {installations, installationStatus, install};
})();
if (typeof module !== "undefined") module.exports = SurfaceReceivers;
