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

    function resolve(parent, names) {
        if (names === null) return { prompt: "未能读取网格选择，请指定要导入的文件夹。", allowParent: true };
        if (!names.length) return { folder: parent };
        if (names.length > 1) return { prompt: "选中了多个文件夹，请指定其中一套材质。", names };
        const matches = parent.children.filter(folder => folder.name === names[0]);
        if (matches.length === 1) return { folder: matches[0] };
        if (matches.length) return { error: "当前目录中有同名文件夹，请在 Eagle 中打开目标文件夹再导出。" };
        return { error: "网格选择已变化，请重新选择材质文件夹。" };
    }
    return { read, resolve };
})();
if (typeof module !== "undefined") module.exports = EagleGrid;
