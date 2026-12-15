// Project texture operations run only from an explicit, reviewed plan.
const BridgeResources = (() => {
    const fs = require("fs");
    const io = fs.promises;
    const path = require("path");
    const {createHash} = require("crypto");
    const t = (typeof SurfaceLocale !== "undefined" ? SurfaceLocale : require("./locale")).t;
    const image = /\.(?:png|jpg|jpeg|exr|tif|tiff|bmp|tga)$/i;
    const archived = /^sb_[a-f0-9]{64}\.(png|jpg|jpeg|exr|tif|tiff|bmp|tga)$/i;

    async function stamp(file) {
        if (!file || !path.isAbsolute(file) || !image.test(file)) return null;
        try {
            const info = await io.stat(file);
            return info.isFile() && info.size > 0 ? [info.size, info.mtimeMs] : null;
        } catch (e) {
            if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
            throw e;
        }
    }
    async function digest(file) {
        const hash = createHash("sha256");
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
        return hash.digest("hex");
    }
    function same(a,b) {
        return !!a && !!b && a[0] === b[0] && a[1] === b[1];
    }
    function memo(cache, key, fn) {
        if (!cache.has(key)) cache.set(key, fn());
        return cache.get(key);
    }
    async function inspect(snapshot, library, lookup) {
        const rows = [], stats = new Map(), items = new Map();
        const digests = new Map();
        const stat = file => memo(stats,file,()=>stamp(file));
        for (const mat of snapshot.materials) {
            const row = {mat, files:[], blocked:mat.blocked};
            rows.push(row);
            const grouped = new Map();
            for (const [role, original] of Object.entries(mat.maps)) {
                const local = mat.archive?.[role];
                const namedCopy = (mat.proxySize || /^[a-f0-9]{64}$/.test(mat.archiveHashes?.[role])) && typeof local === "string" &&
                    path.basename(local) === local && !local.includes(":") && image.test(local);
                if (typeof original !== "string" || !path.isAbsolute(original) || !image.test(original) ||
                    (mat.archive && (!snapshot.root || typeof local !== "string" || !(archived.test(local) || namedCopy)))) {
                    row.blocked = true;
                    continue;
                }
                const current = local ? (mat.absolute?.[role] || path.join(snapshot.root,"tex",local)) : original;
                if (mat.absolute && (!local || path.basename(current)!==local || path.basename(path.dirname(current))!=="tex")) {
                    row.blocked = true;
                    continue;
                }
                if (!path.isAbsolute(current) || !image.test(current)) { row.blocked = true; continue; }
                const id = mat.source.items?.[role]?.[0];
                const key = JSON.stringify([current,original,id]);
                if (!grouped.has(key)) grouped.set(key,{current, original, id, roles:[]});
                grouped.get(key).roles.push(role);
            }
            for (const file of grouped.values()) {
                row.files.push(file);
                try {
                    file.stamp = await stat(file.current);
                    file.missing = !file.stamp;
                    file.from = file.current;
                    if (mat.proxySize && mat.absolute && snapshot.root && !row.blocked) {
                        const moved = path.join(snapshot.root,"tex",mat.archive[file.roles[0]]);
                        if (path.relative(file.current,moved) !== "") {
                            row.external = true;
                            file.from = moved;
                            file.stamp = null;
                            const expected = mat.proxyHashes?.[file.roles[0]];
                            if (snapshot.proxyRelink && /^[a-f0-9]{64}$/.test(expected) &&
                                file.roles.every(role=>mat.proxyHashes[role]===expected) && await stat(moved)) {
                                await safeDirectory(snapshot.root,false);
                                if (!(await io.lstat(moved)).isSymbolicLink() &&
                                    await memo(digests,moved,()=>digest(moved)) === expected) {
                                    file.stamp = await stat(moved);
                                    file.hash = expected;
                                }
                            }
                        }
                    }
                    if (!file.missing || row.blocked || mat.proxySize) continue;
                    file.from = null;
                    if (mat.absolute) {
                        const moved = path.join(snapshot.root,"tex",mat.archive[file.roles[0]]);
                        if (await stat(moved)) file.from = moved;
                    }
                    if (!file.from && mat.archive && await stat(file.original)) file.from = file.original;
                    if (!file.from && library && file.id) {
                        const item = await memo(items,file.id,async()=>lookup(file.id));
                        const saved = mat.source.items[file.roles[0]];
                        if (item && item.id === file.id && !item.isDeleted && item.filePath &&
                            path.extname(file.original).toLowerCase() === path.extname(item.filePath).toLowerCase()) {
                            const observed = await stat(item.filePath);
                            // Cross-library candidates must also match the recorded file revision.
                            if (observed && observed[0] === saved[1] &&
                                (library === mat.source.library || Math.abs(observed[1]-saved[2]) < 2)) {
                                file.from = item.filePath;
                                file.migrated = library !== mat.source.library;
                            }
                        }
                    }
                    if (file.from) file.stamp = await stat(file.from);
                } catch (error) { row.blocked = true; file.error = error.message; }
            }
            row.missing = row.files.some(f => f.missing);
            row.ready = !row.blocked && row.files.length > 0 && row.files.every(f=>f.stamp && f.from);
            row.canRepair = row.ready && ((!mat.archive && row.missing) ||
                (!!row.external && row.files.every(f=>f.hash)));
            row.canArchive = row.ready && !!snapshot.root && !mat.proxySize && (!mat.archive || row.missing);
        }
        return {snapshot,library,rows};
    }

    async function safeDirectory(root, create) {
        const dir = path.join(root, "tex");
        if (create) await io.mkdir(dir).catch(e=>{ if(e.code!=="EEXIST") throw e; });
        let info;
        try { info = await io.lstat(dir); }
        catch(e) { if (!create && e.code==="ENOENT") return dir; throw e; }
        if (info.isSymbolicLink() || !info.isDirectory() ||
            path.dirname(await io.realpath(dir)) !== await io.realpath(root)) throw new Error(t("resources.unsafe"));
        return dir;
    }

    async function archiveName(dir, original, hash, reserved) {
        const {name,ext} = path.parse(original);
        for (let index=1; index<10000; index++) {
            const filename = name + (index===1 ? "" : "_" + String(index).padStart(2,"0")) + ext;
            const key = filename.toLowerCase();
            if (reserved.has(key)) {
                if (reserved.get(key).hash === hash) return reserved.get(key).filename;
                continue;
            }
            const target = path.join(dir,filename);
            const info = await io.lstat(target).catch(e=>{ if(e.code!=="ENOENT") throw e; });
            if (info && (!info.isFile() || info.isSymbolicLink() || await digest(target)!==hash)) continue;
            reserved.set(key,{filename,hash});
            return filename;
        }
        throw new Error(t("resources.unsafe"));
    }

    async function plan(report, mode, progress = ()=>{}) {
        const archive = mode === "archive";
        const {snapshot, library} = report;
        const rows = report.rows.filter(row=>archive ? row.canArchive : row.canRepair);
        if (!rows.length) throw new Error(t("resources.noAction"));
        const dir = archive ? await safeDirectory(snapshot.root,false) : "";
        const hashes = new Map(), outputs = new Map(), changes = [], files = [], reserved = new Map();
        for (const {mat,files:input} of rows) {
            progress(changes.length+1, rows.length);
            if (mat.proxySize) {
                for (const file of input) {
                    if (!same(file.stamp,await stamp(file.from))) throw new Error(t("resources.stale"));
                    files.push({...file,token:mat.token,name:mat.name,to:file.from});
                }
                changes.push({token:mat.token,maps:mat.maps,source:mat.source,archive:mat.archive,
                    archiveHashes:mat.proxyHashes,relinkProxy:true});
                continue;
            }
            const maps = {...mat.maps}, names = {}, fingerprints = {}, source = {...mat.source,items:{...mat.source.items}};
            for (const file of input) {
                if (!archive && !file.missing) continue;
                const {from, roles, current} = file;
                if (!same(file.stamp,await stamp(from))) throw new Error(t("resources.stale"));
                let to = from;
                if (archive) {
                    const hash = await memo(hashes,from,()=>digest(from));
                    const legacyName = "sb_" + hash + path.extname(from).toLowerCase();
                    const name = snapshot.nativeNames ? await archiveName(dir,file.original,hash,reserved) : legacyName;
                    to = path.join(dir,name);
                    for (const role of roles) {
                        const recorded = mat.archiveHashes?.[role];
                        if (mat.archive && (recorded ? hash !== recorded : legacyName !== mat.archive[role]))
                            throw new Error(t("resources.changedCopy"));
                        names[role] = name;
                        fingerprints[role] = hash;
                    }
                    if (!outputs.has(to)) {
                        const existing = await io.lstat(to).catch(e=>{ if(e.code!=="ENOENT") throw e; });
                        const exists = !!existing;
                        if (exists && (!existing.isFile() || existing.isSymbolicLink())) throw new Error(t("resources.unsafe"));
                        if (exists && await digest(to) !== hash) throw new Error(t("resources.changedCopy"));
                        outputs.set(to,{from,to,hash,exists,bytes:file.stamp[0]});
                    }
                } else {
                    for (const role of roles) {
                        maps[role] = from;
                        source.items[role] = [file.id,...file.stamp];
                    }
                }
                files.push({...file,token:mat.token,name:mat.name,current,from,to});
            }
            if (!archive && input.every(f=>f.migrated)) source.library = library;
            changes.push({token:mat.token, maps, source, archive:archive ? names : null,
                ...(archive && snapshot.nativeNames ? {archiveHashes:fingerprints} : {})});
        }
        return {mode,root:snapshot.root,library,files,changes,outputs:[...outputs.values()]};
    }

    async function execute(operation, currentLibrary, validate, commit, progress = ()=>{}) {
        const stale = () => {throw new Error(t("resources.stale"));};
        if (operation.library !== currentLibrary()) stale();
        await validate();
        for (const file of operation.files) {
            if (!same(file.stamp,await stamp(file.from))) stale();
            if (file.hash && ((await io.lstat(file.from)).isSymbolicLink() ||
                await digest(file.from)!==file.hash)) stale();
            if (file.missing && await stamp(file.current)) stale();
        }
        if (operation.outputs.length) await safeDirectory(operation.root,true);
        let copied = 0, done = 0;
        for (const {from,to,hash,exists} of operation.outputs) {
            progress(++done,operation.outputs.length);
            if (!exists) {
                // Never replace a destination, even if another job just created it.
                await io.copyFile(from,to,fs.constants.COPYFILE_EXCL);
                copied++;
            }
            if ((await io.lstat(to)).isSymbolicLink() || await digest(to)!==hash) stale();
        }
        if (operation.library !== currentLibrary()) stale();
        const result = await commit(operation.changes);
        return {...result,copied};
    }
    return {inspect,plan,execute};
})();
if (typeof module !== "undefined") module.exports = BridgeResources;
