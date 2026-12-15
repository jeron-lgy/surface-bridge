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
        if (step === "begin" && await optional(receiptFile(directory))) throw pendingError();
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
            doc:session.doc, engine:session.engine, resourceAction:operation?.recover ? "recover" : operation ? "apply" : "scan",
            trialId:operation?.recover?.trialId, object:operation?.recover?.object, material:operation?.recover?.material,
            root:operation?.root, changes:operation?.changes, expires:Date.now()/1000+25
        });
    }
    // A durable per-session slot protects imports across panel closes and late replies.
    // The receiver already writes <uuid>.result atomically, even for older versions.
    const receiptFile = directory => path.join(directory,"surface-inflight.json");
    const active = new Set();
    const pendingError = () => Object.assign(new Error(t("sender.pending")), {code:"RECEIPT_PENDING"});
    async function optional(file) {
        try { return await readJson(file); }
        catch (e) { if (e.code!=="ENOENT") throw e; return null; }
    }
    async function readReceipt(directory) {
        const file = receiptFile(directory);
        let record;
        try { record = await optional(file); }
        catch(error) {
            // A crash can interrupt writing the reservation, before publishing the request.
            if (!(error instanceof SyntaxError)) throw error;
            const stat = await fs.stat(file);
            return {directory,id:"incomplete",time:stat.mtimeMs,destination:path.basename(directory),
                kind:"import",state:"unknown",result:null};
        }
        if (!record || active.has(record.id)) return null;
        if (!/^[a-f0-9-]{36}$/.test(record.id)) throw pendingError();
        const prefix = path.join(directory,record.id);
        const result = await optional(prefix+".result");
        let state;
        if (result) state = !result.ok ? "failed" : result.choice ? "choice" : "done";
        else {
            const heartbeat = await optional(path.join(directory,"session.json"));
            const busy = await fs.stat(prefix+".working").catch(e=>{if(e.code!=="ENOENT")throw e;});
            const queued = await fs.stat(prefix+".request").catch(e=>{if(e.code!=="ENOENT")throw e;});
            state = queued ? "queued" : busy ? "working" : "unknown";
            if (Date.now()-record.time > 120000 && (!heartbeat || Date.now()/1000-heartbeat.updated>120))
                state = "unknown";
        }
        return {...record,directory,state,result};
    }
    async function receipts() {
        const root = path.join(process.env.LOCALAPPDATA,"EagleMaterialBridgeV2");
        const entries = await fs.readdir(root,{withFileTypes:true}).catch(e=>{if(e.code==="ENOENT")return []; throw e;});
        const rows = [];
        for (const item of entries) {
            if (!item.isDirectory() || !/^[a-f0-9]{32}$/.test(item.name)) continue;
            const row = await readReceipt(path.join(root,item.name));
            if (row) rows.push(row);
        }
        return rows.sort((a,b)=>b.time-a.time);
    }
    async function acknowledge(row) {
        const fresh = await readReceipt(row.directory);
        if (!fresh || fresh.id!==row.id || fresh.state!==row.state || ["working","queued"].includes(fresh.state))
            throw pendingError();
        // An abandoned request file must not execute after the user clears it.
        if (fresh.id==="incomplete") {
            if (fresh.time!==row.time || Date.now()-fresh.time<120000) throw pendingError();
            await fs.unlink(receiptFile(row.directory));
            return;
        }
        if (!fresh.result) {
            if (Date.now()-fresh.time<120000) throw pendingError();
            await fs.rm(path.join(row.directory,row.id+".request"),{force:true});
            if (await optional(path.join(row.directory,row.id+".result"))) throw pendingError();
        }
        await finishReceipt(row.directory,row.id);
    }
    async function finishReceipt(directory,id) {
        const receipt = receiptFile(directory);
        if ((await optional(receipt))?.id!==id) throw pendingError();
        await fs.unlink(receipt);
        await fs.rm(path.join(directory,id+".result"),{force:true}).catch(()=>{});
    }
    async function exchange(prefix, payload) {
        const directory = path.dirname(prefix), id = path.basename(prefix);
        const tracked = payload.preview ? payload.step==="keep" : payload.resourceAction!=="scan";
        let reserved = false, submitted = false;
        active.add(id);
        try {
            if (tracked) {
                const session = await readJson(path.join(directory,"session.json"));
                const record = {id,time:Date.now(),destination:label(session),
                    name:payload.name || "",kind:payload.preview ? "keep" : payload.resourceAction || "import"};
                try { await fs.writeFile(receiptFile(directory),JSON.stringify(record),{flag:"wx"}); }
                catch(e) { if(e.code==="EEXIST") throw pendingError(); throw e; }
                reserved = true;
            }
            await fs.writeFile(prefix + ".pending", JSON.stringify(payload), { flag: "wx" });
            await fs.rename(prefix + ".pending", prefix + ".request");
            submitted = true;
            const end = Date.now() + 120000;
            while (Date.now() < end) {
                const result = await optional(prefix + ".result");
                if (!result) {
                    if (Date.now() / 1000 > payload.expires) {
                        try { await fs.unlink(prefix + ".request"); }
                        catch (err) { if (err.code !== "ENOENT") throw err; await wait(300); continue; }
                        submitted = false;
                        throw new Error(t("sender.applicationIsBusyCloseModalDialogsOrTryAgainLater"));
                    }
                    await wait(payload.preview ? 80 : 250);
                    continue;
                }
                if (tracked) await finishReceipt(directory,id);
                else await fs.unlink(prefix+".result");
                if (!result.ok) {
                    const error = new Error(/^(preview|resources)\.\w+$/.test(result.error) ? t(result.error) : result.error);
                    error.code = result.error;
                    throw error;
                }
                return result;
            }
            if (tracked) throw pendingError();
            throw new Error(t("sender.noReceiptYetCheckTheMaterialListBeforeRetrying"));
        } finally {
            active.delete(id);
            if (!submitted && reserved) {
                await fs.rm(prefix+".pending",{force:true});
                await finishReceipt(directory,id);
            }
        }
    }
    return { send, receipts, acknowledge, discover, label, issue, application, route, compatibleMaps, selectTarget, accepts, assignment, libraryKey, identify, previewLease, preview, resources };
})();
if (typeof module !== "undefined") module.exports = EagleOctane;
