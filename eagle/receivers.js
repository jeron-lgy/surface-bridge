const SurfaceReceivers = (() => {
    const fs = require("fs").promises;
    const path = require("path");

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
                if (/^PLUGIN_ID\s*=\s*105987631\b/m.test(await read(file))) locations.push(file);
            }
            rows.push({name:app.replace(/^Maxon /, ""), root, locations});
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
            rows.push({name:app, root, locations});
        }
        return rows;
    }
    return {installations};
})();
if (typeof module !== "undefined") module.exports = SurfaceReceivers;
