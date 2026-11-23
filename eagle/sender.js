const EagleOctane = (() => {
    const t = (typeof SurfaceLocale !== "undefined" ? SurfaceLocale : require("./locale")).t;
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
        if (session.version !== 2 || session.mappingVersion !== 2) return t("sender.updateTheReceiver");
        if (!engines.has(session.engine)) return t("sender.unsupportedRenderEngine");
        return "";
    }

    function application(session) {
        // Blender patch updates share one installation/profile.
        return (session.host || "").replace(/^(Blender [0-9]+[.][0-9]+)[.][0-9]+$/, "$1");
    }
    function route(sessions, preferred) {
        const matches = preferred ? sessions.filter(t => application(t.session) === preferred) : sessions;
        return { candidates: matches.length ? matches : sessions, direct: matches.length === 1 };
    }

    function accepts(session, role, op = "") {
        if (session.capabilities) {
            const ops = session.capabilities[role];
            return Array.isArray(ops) && ops.includes(op);
        }
        // Protocol v2 receivers released before capability advertisement.
        if (session.engine === 1029525) return true;
        const redshift = session.engine === 1036219;
        const base = ["albedo", "metallic", "roughness", "normal", "anisotropy", "rotation"];
        return (base.includes(role) || (!redshift && role === "opacity")) &&
            (!op || (redshift && role === "normal" && op === "flipY"));
    }
    function compatibleMaps(engine, maps, options, session = {engine}) {
        const accepted = {}, operations = {}, skipped = [];
        for (const [role, file] of Object.entries(maps)) {
            const op = options[role];
            if (!accepts(session, role, op)) {
                skipped.push(path.basename(file) + t("sender.unsupportedMapping") + role + (op ? " (" + op + ")" : ""));
                continue;
            }
            accepted[role] = file;
            if (op) operations[role] = op;
        }
        return {maps:accepted, options:operations, skipped};
    }

    async function selectTarget(chooseTarget, preferred = "", explicitTarget = null) {
        const online = await discover();
        const sessions = online.filter(({session}) => !issue(session));
        if (!sessions.length) {
            const error = new Error(online.length ? online.map(t => label(t.session) + " · " + issue(t.session)).join("；") : t("sender.noCompatibleProjectOnline"));
            error.code = "NO_TARGET";
            throw error;
        }
        const { candidates, direct } = route(sessions, preferred);
        let target;
        if (explicitTarget) {
            target = explicitTarget;
        } else if (direct) {
            target = candidates[0];
        } else {
            if (!chooseTarget) throw new Error(t("sender.chooseADestinationProject"));
            const offline = preferred && !candidates.some(t => application(t.session) === preferred);
            target = candidates[await chooseTarget(candidates, offline ? preferred + t("sender.isOfflineOrTheEngineIsUnsupported") : "")];
        }
        if (!target) throw new Error(t("sender.projectWentOfflineSelectItAgain"));
        return target;
    }
    async function send(name, maps, options = {}, chooseTarget, preferred = "", explicitTarget = null) {
        const target = await selectTarget(chooseTarget, preferred, explicitTarget);
        const { directory, session } = target;
        const latest = (await discover()).find(t => t.directory === directory)?.session;
        if (!latest || latest.doc !== session.doc || latest.engine !== session.engine || issue(latest))
            throw new Error(t("sender.projectOrEngineChangedSendAgain"));
        const compatible = compatibleMaps(session.engine, maps, options, latest);
        if (!Object.keys(compatible.maps).length)
            return {empty:true, skipped:compatible.skipped, destination:label(session)};
        const prefix = path.join(directory, randomUUID());
        const payload = { name, maps:compatible.maps, options:compatible.options, doc: session.doc, engine: session.engine, expires: Date.now() / 1000 + 25 };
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
                    throw new Error(t("sender.applicationIsBusyCloseModalDialogsOrTryAgainLater"));
                }
                await wait(250);
                continue;
            }
            await fs.unlink(prefix + ".result");
            if (!result.ok) throw new Error(result.error);
            return {...result, skipped:compatible.skipped, destination:label(session)};
        }
        throw new Error(t("sender.noReceiptYetCheckTheMaterialListBeforeRetrying"));
    }
    return { send, discover, label, issue, application, route, compatibleMaps, selectTarget, accepts };
})();
if (typeof module !== "undefined") module.exports = EagleOctane;
