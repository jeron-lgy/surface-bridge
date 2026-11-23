const EagleGrid = (() => {
    const fs = require("fs").promises;
    const path = require("path");
    const { createHash, randomUUID } = require("crypto");
    const run = require("util").promisify(require("child_process").execFile);

    async function getReader(pluginPath) {
        const source = path.join(pluginPath, "windows", "GridSelection.cs");
        const digest = createHash("sha256").update(await fs.readFile(source)).digest("hex").slice(0, 20);
        const cache = path.join(process.env.LOCALAPPDATA, "EagleOctaneBridge", "tools");
        const reader = path.join(cache, "grid-" + digest + ".exe");
        try { await fs.access(reader); return reader; }
        catch (e) { if (e.code !== "ENOENT") throw e; }
        await fs.mkdir(cache, { recursive: true });
        const framework = process.arch === "ia32" ? "Framework" : "Framework64";
        const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", framework, "v4.0.30319", "csc.exe");
        const temporary = path.join(cache, randomUUID() + ".exe");
        try {
            await run(compiler, ["/nologo", "/r:Accessibility.dll", "/out:" + temporary, source],
                { windowsHide: true, timeout: 15000 });
            try { await fs.link(temporary, reader); }
            catch (e) { if (e.code !== "EEXIST") throw e; }
        } finally {
            await fs.rm(temporary, { force: true });
        }
        return reader;
    }

    async function read(pluginPath) {
        try {
            const reader = await getReader(pluginPath);
            const { stdout } = await run(reader, [], { windowsHide: true, timeout: 8000 });
            return stdout.trim().split(/\s+/).filter(Boolean).map(s => Buffer.from(s, "base64").toString("utf8"));
        } catch (e) {
            console.warn("Eagle folder grid unavailable", e.message);
            return null;
        }
    }

    function resolve(candidates, names) {
        if (!names?.length) return { settings:true };
        const matches = candidates.filter(folder => names.includes(folder.name));
        if (names.some(name => !matches.some(folder => folder.name === name))) return {stale:true};
        if (names.length === 1 && matches.length === 1) return {folder:matches[0]};
        return {choices:matches};
    }
    return { read, resolve };
})();
if (typeof module !== "undefined") module.exports = EagleGrid;
