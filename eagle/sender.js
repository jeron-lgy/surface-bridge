const EagleOctane = (() => {
    const t = (typeof SurfaceLocale !== "undefined" ? SurfaceLocale : require("./locale")).t;
    const fs = require("fs").promises;
    const path = require("path");
    const { randomUUID, createHash } = require("crypto");
    function libraryKey(directory) {
        if (!directory || !path.win32.isAbsolute(directory)) return "";
        const normalized = path.win32.normalize(directory).replace(/[\\/]+$/, "").toLowerCase();
        return createHash("sha256").update(normalized).digest("hex");
    }
    async function identify(library, folder, size, rows, maps) {
        if (!library || !folder) return null;
        const files = new Map(rows.map(row => [row.item.filePath, row.item.id]));
        const items = {}, revisions = new Map();
        for (const [slot, file] of Object.entries(maps)) {
            if (!revisions.has(file)) {
                const stat = await fs.stat(file);
                revisions.set(file, [stat.size, stat.mtimeMs]);
            }
            items[slot] = [files.get(file) || "", ...revisions.get(file)];
        }
        return {library, folder, size, items};
    }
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
        if (typeof session.engine === "number" && session.originalPathsOnly !== true)
            return t("sender.originalPathsRequired");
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
    function assignment(session, latest, enabled) {
        if (!enabled || !Object.hasOwn(latest, "selection")) return {};
        return {applyTo: latest.selection && latest.selection === session.selection ? latest.selection : null};
    }
    function previewLease(target) {
        const key = randomUUID().replaceAll("-", "");
        const file = path.join(target.directory, key + ".preview");
        const sync = require("fs");
        sync.writeFileSync(file, "", {flag:"wx"});
        const timer = setInterval(() => {
            const now = new Date();
            try { sync.utimesSync(file, now, now); } catch { clearInterval(timer); }
        }, 2500);
        return {key, close() {
            clearInterval(timer);
            try { sync.unlinkSync(file); } catch { /* receiver expires stale leases */ }
        }};
    }
    function checkDisplacement(session, maps, options) {
        if (typeof session.engine !== "number" || !maps?.displacement || options?.connectDisplacement === true) return;
        // 1.5.0 shipped the switch before the capability flag.
        if (session.supportsDisplacementToggle === true ||
            (session.supportsDisplacementToggle == null && session.receiverVersion === "1.5.0")) return;
        throw new Error(t("sender.displacementUpgrade"));
    }

    async function preview(target, key, step, candidate = {}) {
        const {directory, session} = target;
        const latest = (await discover()).find(entry => entry.directory === directory)?.session;
        if (!latest || latest.doc !== session.doc || latest.engine !== session.engine ||
            latest.previewVersion !== 1 || issue(latest))
            throw Object.assign(new Error(t("preview.expired")), {code:"preview.expired"});
        if (step === "begin" && (!session.selection || latest.selection !== session.selection))
            throw new Error(t("preview.selection"));
        if (step === "begin" || step === "show") checkDisplacement(latest,candidate.maps,candidate.options);
        const payload = {...candidate, doc:session.doc, engine:session.engine, preview:key, step,
            applyTo:session.selection, expires:Date.now()/1000 + 15};
        return exchange(path.join(directory, randomUUID()), payload);
    }
    async function send(name, maps, options = {}, chooseTarget, preferred = "", explicitTarget = null, apply = false, tracking = null) {
        const target = await selectTarget(chooseTarget, preferred, explicitTarget);
        const { directory, session } = target;
        const latest = (await discover()).find(t => t.directory === directory)?.session;
        if (!latest || latest.doc !== session.doc || latest.engine !== session.engine || issue(latest))
            throw new Error(t("sender.projectOrEngineChangedSendAgain"));
        const compatible = compatibleMaps(session.engine, maps, options, latest);
        if (compatible.maps.displacement && typeof session.engine === "number")
            compatible.options.connectDisplacement = options.connectDisplacement === true;
        checkDisplacement(latest,compatible.maps,compatible.options);
        if (!Object.keys(compatible.maps).length)
            return {empty:true, skipped:compatible.skipped, destination:label(session)};
        const prefix = path.join(directory, randomUUID());
        const payload = { name, maps:compatible.maps, options:compatible.options, doc: session.doc, engine: session.engine,
            ...assignment(session, latest, apply), expires: Date.now() / 1000 + 25 };
        if (tracking && latest.tracking === 1 && tracking.source) {
            payload.source = tracking.source;
            payload.action = tracking.action;
            payload.expected = tracking.expected;
        } else if (tracking?.action === "update" || tracking?.action === "reuse") {
            throw new Error(t("linked.stale"));
        }
        const result = await exchange(prefix, payload);
        return {...result, skipped:compatible.skipped, destination:label(session)};
    }
    async function resources(target, operation = null) {
        const {directory, session} = target;
        const latest = (await discover()).find(entry=>entry.directory===directory)?.session;
        if (!latest || latest.doc !== session.doc || latest.engine !== session.engine ||
            latest.resourceVersion !== 1 || issue(latest)) throw new Error(t("resources.stale"));
        return exchange(path.join(directory, randomUUID()), {
            doc:session.doc, engine:session.engine, resourceAction:operation ? "apply" : "scan",
            root:operation?.root, changes:operation?.changes, expires:Date.now()/1000+25
        });
    }
    async function exchange(prefix, payload) {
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
                await wait(payload.preview ? 80 : 250);
                continue;
            }
            await fs.unlink(prefix + ".result");
            if (!result.ok) {
                const error = new Error(/^(preview|resources)\.\w+$/.test(result.error) ? t(result.error) : result.error);
                error.code = result.error;
                throw error;
            }
            return result;
        }
        throw new Error(t("sender.noReceiptYetCheckTheMaterialListBeforeRetrying"));
    }
    return { send, discover, label, issue, application, route, compatibleMaps, selectTarget, accepts, assignment, libraryKey, identify, previewLease, preview, resources };
})();
if (typeof module !== "undefined") module.exports = EagleOctane;
