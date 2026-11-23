const SurfaceReceivers = (() => {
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
            for (const repo of await directories(repos)) {
                const addon = path.join(repos, repo, "eagle_material_bridge");
                const manifest = await read(path.join(addon, "blender_manifest.toml"));
                if (/^id\s*=\s*"eagle_material_bridge"/m.test(manifest) && await exists(path.join(addon, "__init__.py"))) {
                    const v = /^version\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
                    locations.push(addon + (v ? " · v" + v : ""));
                }
            }
            rows.push({name:app, root, locations, repository:path.join(repos,"user_default")});
        }
        return rows;
    }
    async function installedAt(app, dir) {
        if (!path.isAbsolute(dir)) return false;
        try {
            if (app.profiles) return receiverId.test(await read(path.join(dir,"EagleOctane","EagleOctane.pyp")));
            const addon = path.join(dir,"eagle_material_bridge");
            return /^id\s*=\s*"eagle_material_bridge"/m.test(await read(path.join(addon,"blender_manifest.toml"))) &&
                await exists(path.join(addon,"__init__.py"));
        } catch { return false; }
    }
    async function install(app, pluginRoot, destination) {
        const bundle = path.join(pluginRoot, "packages");
        if (!app.profiles) {
            const exec = require("util").promisify(require("child_process").execFile);
            const command = args => exec(path.join(app.root, "blender.exe"), ["--command","extension", ...args],
                {windowsHide:true, timeout:120000});
            const dir = destination || app.repository;
            if (!path.isAbsolute(dir)) throw new Error("请输入完整扩展仓库目录");
            const normalize = p => path.resolve(p).toLowerCase();
            const {stdout} = await command(["repo-list"]);
            let id, repo;
            for (const line of stdout.split(/\r?\n/)) {
                const header = /^(\w+):$/.exec(line);
                if (header) id = header[1];
                const entry = /^\s+directory: "(.*)"$/.exec(line);
                if (entry && normalize(entry[1]) === normalize(dir)) repo = id;
            }
            if (!repo) {
                repo = "surface_" + require("crypto").createHash("sha256").update(normalize(dir)).digest("hex").slice(0,12);
                await command(["repo-add",repo,"--name","Surface Bridge","--directory",dir]);
            }
            await command(["install-file","--repo",repo,"--enable",path.join(bundle,"eagle_material_bridge-0.1.1.zip")]);
            return;
        }
        if (!path.isAbsolute(destination) || !/^[^/\\]+[.]pyp$/i.test(path.basename(destination)) ||
            path.basename(destination).toLowerCase() !== "eagleoctane.pyp") throw new Error("请选择接收插件位置");
        const dir = path.dirname(destination);
        await fs.mkdir(dir, {recursive:true});
        const previous = await read(destination);
        if (previous && !receiverId.test(previous))
            throw new Error("此位置已存在不同的插件");
        const temp = destination + "." + require("crypto").randomUUID() + ".tmp";
        try {
            await fs.copyFile(path.join(bundle, "EagleOctane.pyp"), temp);
            await fs.rename(temp, destination);
        } finally { await fs.rm(temp, {force:true}); }
    }
    return {installations, installedAt, install};
})();
if (typeof module !== "undefined") module.exports = SurfaceReceivers;
