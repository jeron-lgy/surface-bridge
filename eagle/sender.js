const EagleOctane = (() => {
    const fs = require("fs").promises;
    const path = require("path");
    const { randomUUID } = require("crypto");
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function readJson(file) {
        return JSON.parse(await fs.readFile(file, "utf8"));
    }

    async function discover() {
        const base = path.join(process.env.LOCALAPPDATA, "EagleMaterialBridgeV2");
        const sessions = [];
        let entries = [];
        try { entries = await fs.readdir(base); }
        catch (e) { if (e.code !== "ENOENT") throw e; }
        for (const entry of entries.filter(s => /^[0-9a-f]{32}$/.test(s))) {
            const directory = path.join(base, entry);
            let session;
            try { session = await readJson(path.join(directory, "session.json")); }
            catch (e) { if (e.code === "ENOENT" || e instanceof SyntaxError) continue; throw e; }
            if (session && Date.now() / 1000 - session.updated < 12) {
                sessions.push({ directory, session });
            }
        }
        return sessions;
    }

    const engines = new Map([[1029525, "Octane"], [1036219, "Redshift"], ["CYCLES", "Cycles"],
        ["BLENDER_EEVEE", "EEVEE"], ["BLENDER_EEVEE_NEXT", "EEVEE"]]);
    function label(session) {
        return [session.host || "Cinema 4D", session.project, engines.get(session.engine) || String(session.engine)].join(" · ");
    }
    function issue(session) {
        if (session.version !== 2 || session.mappingVersion !== 2) return "请更新接收端";
        if (!engines.has(session.engine)) return "当前渲染器暂不支持";
        return "";
    }

    async function send(name, maps, options = {}, chooseTarget, confirmTarget = false) {
        const online = await discover();
        const sessions = online.filter(({session}) => !issue(session));
        if (online.length && !sessions.length)
            throw new Error(online.map(({session}) => label(session) + " · " + issue(session)).join("；"));
        if (!sessions.length) throw new Error("请打开已安装材质接收插件的 Cinema 4D 或 Blender，并等待工程就绪。");
        let target = sessions[0];
        if (sessions.length > 1 || confirmTarget) {
            if (!chooseTarget) throw new Error("请选择接收工程");
            target = sessions[await chooseTarget(sessions.map(({session}) =>
                label(session)))];
            if (!target) throw new Error("目标工程无效");
        }
        const { directory, session } = target;
        if (session.mappingVersion !== 2) throw new Error("请在 C4D 重载新版 Eagle 接收插件，或重新启动 C4D。");
        const prefix = path.join(directory, randomUUID());
        const payload = { name, maps, options, doc: session.doc, engine: session.engine, expires: Date.now() / 1000 + 25 };
        await fs.writeFile(prefix + ".pending", JSON.stringify(payload), { flag: "wx" });
        await fs.rename(prefix + ".pending", prefix + ".request");
        const end = Date.now() + 120000;
        while (Date.now() < end) {
            let result;
            try { result = await readJson(prefix + ".result"); }
            catch (e) {
                if (e.code !== "ENOENT") throw e;
                if (Date.now() / 1000 > payload.expires) {
                    try { await fs.unlink(prefix + ".request"); }
                    catch (err) { if (err.code !== "ENOENT") throw err; await wait(300); continue; }
                    throw new Error("目标程序正忙，请关闭模态窗口或等操作结束后重试。");
                }
                await wait(250);
                continue;
            }
            await fs.unlink(prefix + ".result");
            if (!result.ok) throw new Error(result.error);
            return result;
        }
        throw new Error("目标程序尚未回报结果，请先检查材质管理器，再决定是否重试。");
    }
    return { send, discover, label, issue };
})();
if (typeof module !== "undefined") module.exports = EagleOctane;
