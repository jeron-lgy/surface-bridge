(() => {
const t = SurfaceLocale.t;
const el = id => document.getElementById(id);
const labels = TextureMaps.definitions;
let folders = [], rows = [], busy = false, chosenSize = "";
let pluginPath, autoCovers, offeredFolders = [];
let sourceLibrary = "";
const repeatPreference = "surfaceBridge.repeat";
const libraryKey = () => EagleOctane.libraryKey(eagle.library?.path);
const current = () => folders.at(-1);
let pickScope = null;
const picker = createMaterialPicker(document,()=>localStorage,t,materialCover,choices=>{
    pickScope.initial = choices;
    return startTrial(choices);
},folder=>{
    pickScope.initial = [folder];
    return openFolder(folder);
},folder=>{ pickScope.initial=[folder];return openFolder(folder,true,false,true); });

// Some Eagle versions omit coverId from the folder objects returned to plugins.
// Read the local folder tree once per run and keep only the ID pairs.
let coverIndex;
async function assignedCover(folder, rows) {
    let id = folder.coverId;
    if (id === undefined && eagle.item.getById) {
        coverIndex ??= libraryFolders().then(roots=>{
            const ids = new Map();
            function visit(f) {
                if (f.coverId) ids.set(f.id,f.coverId);
                for (const child of f.children || []) visit(child);
            }
            roots.forEach(visit);
            return ids;
        }).catch(()=>new Map());
        id = (await coverIndex).get(folder.id);
    }
    if (!id || sourceLibrary !== libraryKey()) return null;
    const item = rows?.find(r=>r.item.id===id)?.item || await eagle.item.getById(id);
    if (!item || item.isDeleted || item.id !== id) return null;
    const original = /^(png|jpe?g|webp|gif|avif|bmp)$/i.test(item.ext) && item.filePath;
    for (const file of [item.thumbnailPath,original]) {
        if (!file || !require("path").isAbsolute(file)) continue;
        try {
            if ((await require("fs").promises.stat(file)).isFile())
                return require("url").pathToFileURL(file).href;
        } catch { /* A custom cover may have lost its thumbnail. */ }
    }
    return null;
}

async function materialCover(folder, rows) {
    const library = sourceLibrary;
    if (library !== libraryKey()) return null;
    const cover = await assignedCover(folder,rows).catch(()=>null);
    if (library !== libraryKey() || library !== sourceLibrary) return null;
    if (cover) return cover;
    rows ??= (await folderRows(folder)).rows;
    if (library !== libraryKey() || library !== sourceLibrary) return null;
    const preview = rows.find(row=>row.preview)?.item;
    return thumbnailUrl(preview,rows.find(row=>row.role === "albedo")?.item);
}

function thumbnailUrl(preview, fallback) {
    const thumb = preview?.thumbnailPath || (/^(png|jpe?g|webp)$/i.test(preview?.ext) && preview.filePath)
        || fallback?.thumbnailPath;
    return thumb && require("path").isAbsolute(thumb) ? require("url").pathToFileURL(thumb).href : null;
}

async function syncTheme(theme) {
    const name = String(theme || await eagle.app.theme).toUpperCase();
    document.documentElement.dataset.theme = name === "AUTO"
        ? (await eagle.app.isDarkColors() ? "DARK" : "LIGHT") : name;
}
let installedVersion;
eagle.onPluginCreate(plugin => {
    pluginPath = plugin.path;
    SurfaceLocale.apply(document, plugin.path);
    if (eagle.item?.get && eagle.item?.getById && !autoCovers) {
        const toggle=el("auto-covers");
        autoCovers=AutoCovers.create({
            storage:localStorage,library:libraryKey,plugin:pluginPath,watch:AutoCovers.watchLibrary,
            preview:(...args)=>PreviewFolders.create(...args,pluginPath),
            getItems:()=>eagle.item.get({ext:"sbsar",fields:["id","ext","name","importedAt","folders","isDeleted"]}),
            paused:()=>installing || el("engine-setup").open || el("covers-dialog").open ||
                (el("studio").open && !el("preview-progress").hidden),
            status:(key,args)=>{el("auto-status").textContent=t(`auto.${key}`,args);}
        });
        toggle.checked=autoCovers.enabled();
        toggle.onchange=()=>autoCovers.setEnabled(toggle.checked);
        window.addEventListener("storage",e=>{
            if(e.key==="surfaceBridge.autoCovers"){
                toggle.checked=autoCovers.enabled();
                autoCovers.reset();
            }
        });
        eagle.onLibraryChanged?.(()=>autoCovers.reset());
        window.addEventListener("beforeunload",()=>autoCovers.stop(),{once:true});
        autoCovers.reset();
    }
    try {
        const manifest = require("path").join(plugin.path,"manifest.json");
        installedVersion = JSON.parse(require("fs").readFileSync(manifest,"utf8")).version;
        el("release-version").textContent = "Surface Bridge " + installedVersion;
    } catch { /* Version lookup must not prevent material imports. */ }
    return syncTheme();
});
eagle.onThemeChanged(syncTheme);
el("close").onclick = () => eagle.window?.hide ? eagle.window.hide() : window.close();

function display(state, status, message = "") {
    document.body.dataset.state = state;
    if (state !== "picking") picker.stop();
    el("picker").hidden = el("pick-actions").hidden = state !== "picking";
    el("pick-open").hidden = ["trying","loading","picking"].includes(state);
    el("try-start").hidden = el("try-list").hidden = el("try-actions").hidden = true;
    el("sizes").hidden = el("notice").hidden = el("repeat").hidden = true;
    el("read-again").hidden = !["home", "error", "ready", "success", "partial", "sizes"].includes(state);
    el("manual").hidden = !["home", "error"].includes(state);
    el("status").textContent = status;
    el("name").textContent = [current()?.name, chosenSize].filter(Boolean).join(" · ");
    el("message").textContent = message;
    el("back").hidden = folders.length < 2 || busy;
    el("use-parent").hidden = true;
    el("submit").hidden = el("mapping").hidden = el("chooser").hidden = el("omitted").hidden = true;
}
function renderFolders() {
    const query = el("filter").value.trim().toLowerCase();
    const matches = offeredFolders.filter(f => f.name.toLowerCase().includes(query));
    const visible = offeredFolders[0]?.displayPath ? matches.slice(0, 100) : matches;
    const buttons = visible.map(folder => {
        const button = document.createElement("button");
        button.className = "folder";
        button.textContent = folder.displayPath || folder.name;
        button.onclick = () => openFolder(folder);
        return button;
    });
    el("folders").replaceChildren(...buttons);
    if (!matches.length) el("folders").textContent = t("plugin.noMatchingSubfolders");
}
el("filter").oninput = renderFolders;
function offerChildren(choices = current().children || []) {
    offeredFolders = choices;
    if (!choices.length) return;
    el("chooser").hidden = false;
    el("filter").value = "";
    renderFolders();
}
function showSkipped(items) {
    const details = el("omitted");
    details.hidden = !items.length;
    details.open = false;
    details.querySelector("summary").textContent = t("plugin.skippedCount", {total:items.length});
    details.querySelector("ul").replaceChildren(...items.map(text => {
        const li = document.createElement("li"); li.textContent = text; return li;
    }));
}
function fileRow(item) {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.className = "file";
    const text = document.createElement("bdi");
    name.title = text.textContent = item.name + "." + item.ext;
    name.append(text); row.append(name);
    return row;
}
let reviewTarget = null;
function targetPlan(target) {
    return TextureMaps.build(rows, (role, op) => EagleOctane.accepts(target.session, role, op));
}
function review() {
    const plan = targetPlan(reviewTarget);
    display("review", t("plugin.reviewTextureMappings"), plan.conflicts.length
        ? t("plugin.keepOneSourceForEachOfTheseChannels") + plan.conflicts.join("、")
        : t("plugin.chooseAChannelOrLeaveTheFileSkipped"));
    el("mapping").hidden = el("submit").hidden = false;
    el("submit").disabled = !!plan.conflicts.length || !Object.keys(plan.maps).length;
    const editable = rows.filter(row => row.role || row.reason === t("plugin.unrecognizedFilename") || row.editable);
    el("rows").replaceChildren(...editable.map(entry => {
        entry.editable = true;
        const row = fileRow(entry.item);
        const select = document.createElement("select");
        select.setAttribute("aria-label", entry.item.name + t("plugin.textureChannel"));
        select.add(new Option(t("plugin.skip"), ""));
        for (const [role,[label]] of Object.entries(labels)) select.add(new Option(label,role));
        select.value = entry.role || "";
        select.onchange = () => {entry.role = select.value; review();};
        row.append(select);
        return row;
    }));
    showSkipped(rows.filter(r=>!r.editable).map(r=>r.item.name+" · "+(r.preview?t("plugin.previewImage"):r.reason)));
    offerChildren();
}
const preferenceKey = "surfaceBridge.defaultApplication";
const applyKey = host => "surfaceBridge.apply." + host;
const displacementKey = "surfaceBridge.c4d.connectDisplacement";
const displacementToggle = el("connect-displacement");
displacementToggle.onchange = () => localStorage.setItem(displacementKey, String(displacementToggle.checked));
function materialOptions(target, maps, options) {
    if (!maps.displacement || typeof target.session.engine !== "number") return options;
    return {...options, connectDisplacement:localStorage.getItem(displacementKey) === "true"};
}
for (const host of ["c4d", "blender"]) {
    const input = el("apply-" + host);
    input.onchange = () => localStorage.setItem(applyKey(host), String(input.checked));
}
function chooseTarget(targets, message) {
    display("choose", t("plugin.chooseADestinationProject"), message);
    const box = el("targets");
    box.hidden = false;
    const select = el("target-project");
    select.replaceChildren(...targets.map(({session}, i) => new Option(EagleOctane.label(session), String(i))));
    const update = () => {
        el("always").disabled = !EagleOctane.application(targets[select.selectedIndex].session);
        el("always").title = el("always").disabled ? t("plugin.updateTheReceiverToRememberThisApplicationVersion") : "";
    };
    select.onchange = update;
    update();
    return new Promise(resolve => {
        function finish(remember) {
            const index = select.selectedIndex;
            if (remember) localStorage.setItem(preferenceKey, EagleOctane.application(targets[index].session));
            box.hidden = true;
            display("loading", t("plugin.creatingMaterial"));
            resolve(index);
        }
        el("once").onclick = () => finish(false);
        el("always").onclick = () => finish(true);
    });
}

function repeatChoice(result, target, source) {
    const {name, token, exact, reason, size} = result.choice;
    const sizes = size && chosenSize && chosenSize !== size ? size + " → " + chosenSize : size;
    display("ready", t("linked.found", {name}), [result.destination, sizes].filter(Boolean).join(" · "));
    el("repeat").hidden = false;
    const message = {multiple:"linked.multiple", changed:"linked.changed", layout:"linked.layout", stale:"linked.stale"};
    el("repeat-info").textContent = t(message[reason] || (exact ? "linked.same" : "linked.replace"));
    if (result.choice.archived && !exact && !reason) el("repeat-info").textContent += " " + t("resources.unlink");
    const use = el("repeat-existing");
    use.hidden = !!reason;
    use.textContent = t(exact ? "linked.reuse" : "linked.update");
    use.onclick = () => { if (!busy && !reason) void send(target, exact ? "reuse" : "update", token, source); };
    el("repeat-copy").onclick = () => { if (!busy) void send(target, "copy"); };
}
let pendingMaterial = false;
async function send(explicitTarget = null, action = "", expected = "", preview = null) {
    if (receiverDialog.open) {
        pendingMaterial = true;
        display("ready", t("plugin.materialReady"));
        el("submit").hidden = false;
        el("submit").disabled = false;
        return;
    }
    pendingMaterial = false;
    busy = true;
    display("loading", t("plugin.creatingMaterial"));
    try {
        const target = await EagleOctane.selectTarget(chooseTarget, localStorage.getItem(preferenceKey) || "", explicitTarget || reviewTarget);
        const {maps,options,conflicts,unused} = targetPlan(target);
        if (conflicts.length) {
            reviewTarget = target;
            busy = false;
            review();
            return;
        }
        reviewTarget = null;
        const host = typeof target.session.engine === "number" ? "c4d" : "blender";
        const apply = localStorage.getItem(applyKey(host)) === "true";
        if (sourceLibrary && sourceLibrary !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
        const source = target.session.tracking === 1 ?
            await EagleOctane.identify(sourceLibrary, current().id, chosenSize, rows, maps) : null;
        if (preview && JSON.stringify(preview) !== JSON.stringify(source)) throw new Error(t("linked.stale"));
        const tracking = {source, action:action || localStorage.getItem(repeatPreference) || "auto", expected};
        const result = await EagleOctane.send(current().name, maps, materialOptions(target, maps, options),
            null, "", target, apply, tracking);
        busy = false;
        if (result.choice) {
            repeatChoice(result, target, source);
            return;
        }
        const skipped = rows.filter(r=>!r.role || unused.has(r)).map(r=>
            r.item.name + " · " + (unused.get(r) || (r.preview?t("plugin.previewImage"):r.reason || t("plugin.skippedManually"))));
        skipped.push(...result.skipped);
        if (result.empty) {
            display("review", t("plugin.allTexturesSkipped"), result.destination);
            showSkipped(skipped);
            return;
        }
        const missing = Object.keys(TextureMaps.build(rows).maps).filter(slot => !result.channels.includes(slot));
        const notices = [];
        if (result.localSkipped) notices.push(t("linked.localSkipped"));
        if (!source) notices.push(t(target.session.tracking === 1 ? "linked.noId" : "linked.old"));
        if (apply && !result.applied) notices.push(t(Object.hasOwn(target.session, "selection") ? "upgrade.noApply" : "upgrade.old"));
        if (missing.length) notices.push(t("upgrade.missing", {roles:missing.map(slot => labels[slot][0]).join(" / ")}));
        if (result.heightAsBump) notices.push(t("upgrade.bump"));
        const verb = {reused:"linked.reused",updated:"linked.updated",copy:"linked.copied"}[result.action];
        const title = verb ? t(verb, {name:result.name}) + (result.applied ? " → " + result.applied : "") :
            result.applied ? t("upgrade.applied", {name:result.name, object:result.applied}) : t("plugin.created") + result.name;
        display(notices.length ? "partial" : "success", title, (result.visibility ? SurfaceLocale.visibility(result.visibility) + " · " : "") + result.destination + " · " + (chosenSize ? chosenSize + " · " : "") + result.channels.length +
            t("plugin.channels") + (result.proxySize ? t("resources.proxy",{n:result.proxySize}) :
                t(result.archived ? "resources.local" : "plugin.usingEagleOriginals")));
        if (notices.length) {
            el("notice").textContent = notices.join(" ");
            el("notice").hidden = false;
        }
        el("mapping").hidden = false;
        el("rows").replaceChildren(...result.channels.map(slot=>{
            const entry = rows.find(r=>r.item.filePath===maps[slot]);
            const row = fileRow(entry.item);
            const info = document.createElement("span");
            info.className = "role";
            const label = slot === "displacement" && result.heightAsBump ? t("matching.bump") : labels[slot][0];
            info.textContent = label + ({invert:t("plugin.inverted"),flipY:t("plugin.flipY"),R:" · R",G:" · G",B:" · B"}[options[slot]] || "");
            row.append(info); return row;
        }));
        showSkipped(skipped);
    } catch (error) {
        busy = false;
        reviewTarget = null;
        display("error", t("plugin.importIncomplete"), error.message || String(error));
        el("submit").hidden = false;
        el("submit").disabled = false;
        if (error.code === "RECEIPT_PENDING") {
            el("submit").hidden = true;
            await openSettings();
        } else if (error.code === "NO_TARGET") {
            pendingMaterial = true;
            await openSettings();
        }
    }
}
el("submit").onclick = () => { if (!busy) void send(); };

function sizeLabel(size) {
    if (!size) return t("upgrade.unknown");
    return size % 1024 ? size + " px" : size / 1024 + "K";
}
function offerSizes(groups) {
    display("sizes", t("upgrade.choose"), t("upgrade.noMix"));
    const sizes = el("sizes");
    sizes.hidden = false;
    sizes.replaceChildren(...groups.map(group => {
        const button = document.createElement("button");
        const title = document.createElement("strong");
        const detail = document.createElement("span");
        title.textContent = sizeLabel(group.size);
        button.disabled = !group.roles.length;
        const roles = group.missing.map(role => labels[role][0]).join(" / ");
        detail.textContent = t("upgrade.count", {n:group.roles.length}) +
            (roles ? " · " + t("upgrade.absent", {roles}) : "") +
            (group.mismatch ? " · " + t("upgrade.pixel") : "");
        button.append(title, detail);
        button.onclick = () => {
            if (busy) return;
            rows = group.rows;
            chosenSize = title.textContent;
            void send();
        };
        return button;
    }));
}

let trial = null, trialGeneration = 0;
const trialButtons = ["try-prev", "try-next", "try-compare", "try-keep", "try-cancel"];
function candidatePlans(entries, session) {
    const groups = TextureMaps.resolutionGroups(entries);
    const plans = groups.map(group => {
        const plan = TextureMaps.build(group.rows, (role, op) => EagleOctane.accepts(session, role, op));
        const count = Object.keys(plan.maps).length;
        const usable = count > 0 && !plan.conflicts.length;
        const missing = group.roles.filter(role => !plan.maps[role]);
        return {...group, ...plan, count, usable, missing};
    });
    // Prefer a complete 2K set. Never assemble a preview from mixed resolutions.
    return plans.sort((a,b) => Number(b.usable)-Number(a.usable) || b.count-a.count ||
        Math.abs(a.size-2048)-Math.abs(b.size-2048));
}

function renderTrial(message = "") {
    const {entries, index, original, target} = trial;
    const entry = entries[index];
    display("trying", original ? t("preview.viewing") :
        (index+1) + " / " + entries.length + "   " + entry.folder.name,
        target.session.selectionName + "  ·  " + EagleOctane.label(target.session));
    el("try-actions").hidden = el("try-list").hidden = false;
    el("manage").disabled = true;
    const warnings = [];
    if (message) warnings.push(message);
    if (typeof target.session.engine === "number") warnings.push(t("preview.beforeSave"));
    if (!original && entry.plan.missing.length)
        warnings.push(t("upgrade.missing", {roles:entry.plan.missing.map(role=>labels[role][0]).join(" / ")}));
    if (!original && entry.plan.maps.displacement && typeof target.session.engine === "string")
        warnings.push(t("upgrade.bump"));
    el("notice").hidden = !warnings.length;
    el("notice").textContent = warnings.join(" ");
    el("try-compare").textContent = t(original ? "preview.resume" : "preview.compare");
    el("try-compare").setAttribute("aria-pressed", String(original));
    for (const id of trialButtons) el(id).disabled = busy || (id === "try-keep" && original);
    let selected;
    const nodes = entries.map((item, i) => {
        const row = document.createElement("div");
        const button = document.createElement("button");
        const {folder, plan} = item;
        row.className = "candidate" + (i === index ? " current" : "");
        if (i === index) selected = row;
        const label = document.createElement("strong");
        label.textContent = label.title = folder.name;
        const hint = document.createElement("small");
        hint.textContent = !plan ? t("preview.invalid") : plan.conflicts.length ? t("preview.conflict") :
            !plan.usable ? t("preview.invalid") :
            [item.plans.length === 1 && plan.size ? sizeLabel(plan.size) : "", t("upgrade.count", {n:plan.count})].filter(Boolean).join(" · ");
        const icon = document.createElement("i");
        icon.textContent = String(i+1).padStart(2,"0");
        const thumb = item.cover;
        if (thumb) {
            const img = document.createElement("img");
            img.alt = "";
            img.onerror = () => img.replaceWith(icon);
            img.src = thumb;
            button.append(img);
        } else button.append(icon);
        button.append(label, hint);
        button.disabled = busy || !plan?.usable;
        button.onclick = () => {
            if (i !== index || original) return moveTrial(i === index ? "resume" : "show", i);
        };
        row.append(button);
        if (item.plans.length > 1) {
            const select = document.createElement("select");
            select.setAttribute("aria-label", folder.name);
            item.plans.forEach((p,j) => {
                const opt = new Option(sizeLabel(p.size),String(j));
                opt.disabled = !p.usable;
                select.add(opt);
            });
            select.selectedIndex = item.plans.indexOf(plan);
            select.disabled = busy || !plan?.usable;
            select.onchange = () => void moveTrial("show", i, item.plans[select.selectedIndex]);
            row.append(select);
        }
        return row;
    });
    el("try-list").replaceChildren(...nodes);
    selected?.scrollIntoView?.({block:"nearest"});
}

function releaseTrial() {
    if (trial) trial.lease.close();
    trial = null;
    busy = false;
    el("manage").disabled = false;
}

async function moveTrial(step, index = trial.index, replacement = null) {
    if (busy || !trial) return;
    busy = true;
    const {entries, lease, target} = trial;
    const entry = entries[index];
    const plan = replacement || entry.plan;
    if (step !== "begin") renderTrial(t("preview.working"));
    try {
        let candidate;
        if (step === "begin" || step === "show") {
            if (sourceLibrary !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
            const source = await EagleOctane.identify(sourceLibrary, entry.folder.id,
                plan.size ? sizeLabel(plan.size) : "", plan.rows, plan.maps);
            candidate = {name:entry.folder.name, maps:plan.maps,
                options:materialOptions(target, plan.maps, plan.options), source};
        }
        const result = await EagleOctane.preview(target, lease.key, step, candidate);
        if (trial?.lease !== lease) return;
        busy = false;
        if (step === "keep" || step === "cancel") {
            releaseTrial();
            display("success", step === "keep" ? t("preview.kept",{name:result.name,object:result.applied}) :
                t("preview.restored"), EagleOctane.label(target.session));
            return;
        }
        entry.plan = plan;
        trial.index = index;
        trial.original = result.original;
        renderTrial();
    } catch (error) {
        if (trial?.lease !== lease) return;
        busy = false;
        if (step === "begin" || step === "cancel" || ["RECEIPT_PENDING","preview.keepFailed","preview.expired","preview.changed","preview.inUse"].includes(error.code)) {
            releaseTrial();
            display("error", t("preview.stopped"), error.message);
            if (error.code === "RECEIPT_PENDING") await openSettings();
        } else renderTrial(error.message);
    }
}

async function startTrial(choices) {
    if (busy || trial) return;
    const generation = ++trialGeneration;
    busy = true;
    el("manage").disabled = true;
    display("loading", t("preview.reading"));
    try {
        const target = await EagleOctane.selectTarget(chooseTarget, localStorage.getItem(preferenceKey) || "");
        const session = target.session;
        if (session.previewVersion !== 1) throw new Error(t("preview.old"));
        if (!session.selection) throw new Error(t("preview.selection"));
        const entries = [];
        for (const folder of choices) {
            el("message").textContent = (entries.length+1) + " / " + choices.length + "  ·  " + folder.name;
            const data = await folderRows(folder);
            if (generation !== trialGeneration) return;
            const plans = candidatePlans(data.rows, session);
            const cover = await materialCover(folder,data.rows);
            if (generation !== trialGeneration) return;
            entries.push({folder, plans, plan:plans[0], cover});
        }
        const index = entries.findIndex(item=>item.plan?.usable);
        if (index === -1) throw new Error(t("preview.none"));
        trial = {target, entries, index, lease:EagleOctane.previewLease(target), original:false};
        busy = false;
        await moveTrial("begin", index);
    } catch (error) {
        releaseTrial();
        display("error", t("preview.stopped"), error.message);
    }
}

function cycleTrial(direction) {
    const {entries, index} = trial;
    for (let offset=1; offset<=entries.length; offset++) {
        const i = (index + direction*offset + entries.length) % entries.length;
        if (entries[i].plan?.usable) return moveTrial("show", i);
    }
}
el("try-prev").onclick = () => cycleTrial(-1);
el("try-next").onclick = () => cycleTrial(1);
el("try-compare").onclick = () => moveTrial(trial.original ? "resume" : "original");
el("try-cancel").onclick = () => moveTrial("cancel");
el("try-keep").onclick = () => moveTrial("keep");
window.addEventListener?.("keydown", event => {
    if (!trial || busy || event.repeat || event.target.tagName === "SELECT" || event.ctrlKey || event.altKey || event.metaKey) return;
    const id = {ArrowLeft:"try-prev",ArrowRight:"try-next",Escape:"try-cancel", " ":"try-compare"}[event.key];
    if (id) { event.preventDefault(); el(id).click(); }
});
function endTrialOnClose() {
    if (el("studio").open) el("studio").close();
    if (el("receivers").open) el("receivers").close();
    picker.stop();
    ++trialGeneration;
    if (trial || el("manage").disabled) releaseTrial();
}
window.addEventListener?.("pagehide", endTrialOnClose);
window.addEventListener?.("beforeunload", endTrialOnClose);
eagle.onPluginBeforeExit?.(endTrialOnClose);
eagle.onPluginHide?.(endTrialOnClose);


async function folderRows(folder) {
        const rows = [];
        if (sourceLibrary !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
        const children = (folder.children || []).filter(child =>
            /^(?:1k|2k|4k|8k|16k|32k|512|1024|2048|4096|8192|16384|32768)$/i.test(child.name.trim()));
        const seen = new Set();
        for (const source of [folder, ...children]) {
            const items = await eagle.item.get({folders:[source.id]});
            const direct = items.filter(i => !Array.isArray(i.folders) || i.folders.includes(source.id));
            for (const row of TextureMaps.analyse(folder, direct)) {
                if (row.item.id && seen.has(row.item.id)) continue;
                seen.add(row.item.id);
                row.folderSize = TextureMaps.resolution(source.name);
                rows.push(row);
            }
        }
        return {rows, children};
}

function openStudio(name,archives,groups=[]) {
    busy=true;
    display("ready",t("studio.preview"),name);
    const checkLibrary=()=>{
        if (sourceLibrary!==libraryKey()) throw new Error(t("linked.wrongLibrary"));
    };
    return MaterialEditor.open({name,archives,groups,plugin:pluginPath,checkLibrary,
        onClose:()=>{busy=false;if (pickScope) showPicker();else display("home",t("ui.sendMaterial"));},
        sendPbr:(group,target)=>{
            folders=[group.sourceFolder];rows=group.rows;chosenSize=group.size?sizeLabel(group.size):"";
            return send(target);
        }});
}
el("open-archive").onclick=async()=>{
    if (busy || trial || installing) return;
    busy=true;
    try {
        const file=await MaterialEditor.choose();
        if (!file) return;
        folders=[];rows=[];pickScope=null;chosenSize="";sourceLibrary=libraryKey();
        const name=require("path").parse(file).name;
        await openStudio(name,[{filePath:file,name}]);
    } catch (e) {display("error",t("studio.invalid"),e.message);}
    finally {if (!el("studio").open) busy=false;}
};
async function openFolder(folder, push = true, implicit = false, previewFirst = false) {
    if (busy || trial) return;
    reviewTarget = null;
    if (push) folders.push(folder);
    busy = true;
    rows = [];
    chosenSize = "";
    display("loading", t("plugin.readingFolder"));
    try {
        const data = await folderRows(folder);
        rows = data.rows;
        const children = data.children;
        const plan = TextureMaps.build(rows);
        const sizes = TextureMaps.resolutionGroups(rows);
        busy = false;
        if (previewFirst || localStorage.getItem("surfaceBridge.viewFirst")==="true" ||
            rows.some(r=>/\.sbsar$/i.test(r.item.filePath))) {
            const {archives,groups}=MaterialPlan.sources(rows);
            if (archives.length || groups.length)
                return await openStudio(folder.name,archives,groups.map(group=>({...group,sourceFolder:folder})));
        }
        if (sizes.some(group => group.roles.length) && (sizes.length > 1 || sizes.some(group => group.mismatch))) {
            offerSizes(sizes);
        } else if (implicit && !children.length && !Object.keys(plan.maps).length) {
            display("home", t("plugin.noMaterialSelected"));
            await openSettings();
        } else if (folder.children?.length && !Object.keys(plan.maps).length) {
            display("choose", t("plugin.chooseAMaterial"), t("plugin.folderCount", {total:folder.children.length}));
            offerChildren();

        } else if (Object.keys(plan.maps).length) {
            if (sizes[0]?.size) chosenSize = sizeLabel(sizes[0].size);
            await send();
        } else {
            display("review", rows.length ? t("plugin.noSupportedTextures") : t("plugin.emptyFolder"));
            showSkipped(rows.map(r=>r.item.name + " · " + (r.preview?t("plugin.previewImage"):plan.unused.get(r) || r.reason || t("plugin.requiredCompanionMapMissing"))));
            offerChildren();
        }
    } catch (e) { busy=false; display("error",t("plugin.couldNotReadFolder"),e.message); }
}
el("back").onclick = () => { if (!busy) {folders.pop(); void openFolder(current(),false);} };
el("use-parent").onclick = () => { if (!busy) void openFolder(current(), false); };

async function readSelection() {
    let timer;
    try {
        return await Promise.race([
            eagle.folder.getSelected(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(t("plugin.eagleDidNotReturnTheSelectedFolder"))), 5000);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

function libraryFolders() {
    return new Promise((resolve, reject) => {
        const request = require("http").get("http://127.0.0.1:41595/api/folder/list", response => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", chunk => { body += chunk; });
            response.on("error", reject);
            response.on("end", () => {
                try {
                    const result = JSON.parse(body);
                    if (result.status !== "success" || !Array.isArray(result.data))
                        throw new Error(t("plugin.couldNotReadLibraryFolders"));
                    resolve(result.data);
                } catch (error) { reject(error); }
            });
        });
        request.setTimeout(6000, () => request.destroy(new Error(t("plugin.libraryFolderRequestTimedOut"))));
        request.on("error", reject);
    });
}

async function folderChoices() {
    const roots = await libraryFolders();
    const choices = [];
    function visit(folder, parentPath) {
        const label = parentPath ? parentPath + " / " + folder.name : folder.name;
        choices.push({ ...folder, displayPath: label });
        for (const child of folder.children || []) visit(child, label);
    }
    for (const root of roots) visit(root, "");
    return choices;
}

async function chooseFolderManually() {
    if (busy) return;
    coverIndex = null;
    chosenSize = "";
    sourceLibrary = libraryKey();
    busy = true;
    display("loading", t("plugin.readingLibraryFolders"));
    try {
        const choices = await folderChoices();
        folders = []; rows = [];
        display("choose", t("plugin.browseLibraryFolders"));
        if (choices.length) {
            pickScope = {choices,initial:[],name:t("picker.library")};
            offerChildren(choices);
        }
        else display("error", t("plugin.noFoldersAvailable"));
    } catch (error) { display("error", t("plugin.couldNotReadFolders"), error.message); }
    finally { busy = false; }
}

function showPicker() {
    folders = [];
    rows = [];
    chosenSize = "";
    pendingMaterial = false;
    reviewTarget = null;
    const {choices,initial,name} = pickScope;
    display("picking", [t("picker.title"), name, choices.length].filter(Boolean).join(" · "),t("picker.hint"));
    picker.show(choices,initial);
}

el("pick-open").onclick = async()=>{
    if (busy || trial || installing) return;
    if (sourceLibrary !== libraryKey()) return runImport(true);
    if (!el("chooser").hidden && offeredFolders.length && current()?.children?.length) {
        pickScope = {choices:offeredFolders,initial:[],name:current().name};
    }
    if (pickScope) return showPicker();
    return runImport(true);
};

async function runImport(forcePicker = false) {
    if (installing || trial || resourceDialog.open || el("studio").open) return;
    if (receiverDialog.open && !busy) receiverDialog.close();
    if (busy) return;
    coverIndex = null;
    chosenSize = "";
    sourceLibrary = libraryKey();
    busy = true;
    try {
        display("loading", t("plugin.readingEagleSelection"));
        pendingMaterial = false;
        reviewTarget = null;
        pickScope = null;
        folders = []; rows = [];
        if (!forcePicker && eagle.item.getSelected) {
            const items=await eagle.item.getSelected().catch(()=>[]);
            const archives=items.filter(MaterialPlan.isArchive);
            if (archives.length && items.every(item=>MaterialPlan.isArchive(item) || /^(png|jpe?g|webp)$/i.test(item.ext))) {
                if (sourceLibrary!==libraryKey()) throw new Error(t("linked.wrongLibrary"));
                return await openStudio(archives[0].name,archives);
            }
        }
        const names = await EagleGrid.read(pluginPath || eagle.plugin?.path);
        let parents = [];
        try { parents = await readSelection(); } catch { /* use unique library paths */ }
        const parent = parents.length === 1 ? parents[0] : null;
        let scope = parent?.children;
        if (!scope?.length && parent?.id && eagle.folder.getById) {
            try { scope = (await eagle.folder.getById(parent.id))?.children; }
            catch { /* The full library picker remains available. */ }
        }
        if (sourceLibrary !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
        const preferPicker = forcePicker === true || picker.preferred();
        if (!names?.length && !scope?.length && !preferPicker) {
            display("home", names === null ? t("plugin.couldNotReadGridSelectionTryAgain") : t("plugin.noFolderCardSelected"));
            await openSettings();
            return;
        }
        const candidates = scope?.length ? scope : await folderChoices();
        if (sourceLibrary !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
        if (!candidates.length) return display("home",t("picker.missing"));
        const selection = EagleGrid.resolve(candidates, names);
        pickScope = {choices:candidates,initial:selection.folder ? [selection.folder] : [],
            name:scope?.length ? parents[0].name : t("picker.library")};
        if (preferPicker || !names?.length) {
            showPicker();
            return;
        }
        if (selection.stale) {
            display("error", t("plugin.gridSelectionChanged"), t("plugin.readTheSelectedCardsAgain"));
        } else if (selection.folder) {
            busy = false;
            await openFolder(selection.folder);
        } else {
            display("choose", t("plugin.confirmSelectedMaterial"));
            offerChildren(selection.choices);
            if (names.length > 1 && names.length === selection.choices.length &&
                new Set(names).size === names.length && new Set(selection.choices.map(f=>f.name)).size === names.length) {
                const button = el("try-start");
                button.hidden = false;
                button.textContent = t("preview.start", {n:names.length});
                button.onclick = () => startTrial(selection.choices);
                el("message").textContent = t("preview.tip");
            }
        }
    } catch (error) {display("error",t("plugin.importIncomplete"),error.message);}
    finally {busy = !!el("studio").open;el("back").hidden=folders.length<2;}
}
el("manual").onclick = chooseFolderManually;
el("read-again").onclick = () => runImport();
el("default-app").onchange = () => localStorage.setItem(preferenceKey, el("default-app").value);
el("repeat-mode").onchange = () => localStorage.setItem(repeatPreference, el("repeat-mode").value);


const receiverDialog = el("receivers");
let receiverTimer, scanId = 0;
function receiverRow(title, detail, ready) {
    const row = document.createElement("article");
    const heading = document.createElement("strong");
    const text = document.createElement("small");
    heading.textContent = title;
    text.textContent = detail;
    text.classList.toggle("status-positive", ready);
    row.append(heading, text);
    return row;
}
let installing = false;
const installEntries = new Map();
function updateInstallButton() {
    const count = [...installEntries.values()].filter(e => e.check.checked).length;
    el("batch").disabled = installing || !count;
    el("batch").textContent = count ? t("plugin.installCount", {total:count}) : t("ui.previewInstall");
}
function installRow(app, online) {
    const path = require("path");
    const key = "surfaceBridge.pluginDir." + app.root;
    const previous = installEntries.get(app.root);
    const row = document.createElement("article");
    row.className = "install-card";
    const label = document.createElement("label");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = previous?.check.checked || false;
    check.onchange = updateInstallButton;
    label.append(check, app.name);
    const state = document.createElement("small");
    const field = document.createElement("input");
    const caption = document.createElement("label");
    caption.textContent = app.profiles ? t("plugin.pluginDirectory") : t("plugin.extensionRepository");
    const detected = app.profiles ? app.locations.map(f=>path.dirname(path.dirname(f)))
        .concat(app.profiles.map(p=>path.join(p,"plugins"))) : [...app.locations.map(location=>location.dir), app.repository];
    const choices = [...new Set(detected)];
    const liveDirs = [...new Set(online.filter(t => EagleOctane.application(t.session) === app.name && t.session.receiverPath)
        .map(t => path.dirname(path.dirname(t.session.receiverPath))))];
    const standard = app.profiles?.filter(p => /_[0-9a-f]{8}$/i.test(p)) || [];
    let suggested = !app.profiles && app.locations.length > 1 ? "" : choices[0] || "";
    if (app.profiles?.length > 1) {
        suggested = standard.length === 1 ? path.join(standard[0], "plugins") : "";
    }
    if (liveDirs.length === 1) suggested = liveDirs[0];
    field.value = previous?.field.value ?? localStorage.getItem(key) ?? suggested;
    field.placeholder = choices.length > 1 ? t("plugin.multipleLocationsFoundSelectADestination") : t("plugin.enterAnAbsoluteDirectoryPath");
    const list = document.createElement("datalist");
    list.id = "locations-" + app.name.replace(/[^a-z0-9]/gi,"");
    choices.forEach(dir => list.append(new Option(dir,dir)));
    field.setAttribute("list",list.id);
    const status = async () => {
        const dir = field.value.trim();
        let result;
        try { result = await SurfaceReceivers.installationStatus(app, dir, pluginPath || eagle.plugin.path); }
        catch { result = "error"; }
        if (dir !== field.value.trim()) return;
        state.classList.toggle("status-positive", result === "current");
        state.textContent = {current:t("plugin.bundledVersionInstalled"),update:app.profiles ? t("receivers.fileDiffers") : t("plugin.updateAvailable"),conflict:t("receivers.conflict"),invalid:t("plugin.enterAnAbsolutePluginDirectory"),missing:t("plugin.receiverNotFoundHere"),newer:t("plugin.newerVersionInstalled"),error:t("plugin.couldNotReadDirectoryOrBundledFiles")}[result];
    };
    field.oninput = () => { localStorage.setItem(key,field.value); void status(); };
    caption.append(field);
    row.append(label,state,caption,list);
    installEntries.set(app.root,{app,check,field});
    void status();
    return row;
}
function planRow(item) {
    const {app,target,status,repo,version,previous} = item;
    const names = {
        missing:t("receivers.add"), update:t("receivers.update"), current:t("plugin.bundledVersionInstalled"),
        newer:t("plugin.newerVersionInstalled"), conflict:t("receivers.conflict"), error:item.error
    };
    const active = status === "missing" || status === "update";
    const label = active ? names[status] : t("receivers.skipped", {reason:names[status]});
    const row = receiverRow(app.name + " · " + label, target, false);
    const notes = [];
    if (version && active) notes.push(previous ? previous + " → " + version : version);
    if (status === "update") notes.push(t(app.profiles ? "receivers.overwriteFile" : "receivers.overwriteFolder"));
    if (item.resources?.length) notes.push(t("receivers.tagFiles",{n:item.resources.length}));
    if (repo) notes.push(t(repo.register ? "receivers.registerAndEnable" : "receivers.enable"));
    if (notes.length) {
        const detail = document.createElement("p");
        detail.textContent = notes.join(" ");
        row.append(detail);
    }
    return row;
}
function confirmPlan(items, counts) {
    const dialog = el("install-plan");
    el("plan-summary").textContent = t("receivers.summary",counts);
    el("plan-items").replaceChildren(...items.map(planRow));
    el("confirm-plan").textContent = t("receivers.confirm",counts);
    dialog.returnValue = "cancel";
    return new Promise(resolve => {
        dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), {once:true});
        dialog.showModal();
    });
}
el("backups").onclick = async () => {
    try { await eagle.shell.openPath(SurfaceReceivers.backupRoot()); }
    catch (error) { el("install-result").textContent = error.message; }
};
el("batch").onclick = async () => {
    if (installing) return;
    const selected = [...installEntries.values()].filter(e => e.check.checked)
        .map(e => ({app:e.app, check:e.check, dir:e.field.value.trim()}));
    if (!selected.length) return;
    const root = pluginPath || eagle.plugin.path;
    installing = true;
    el("installed").inert = true;
    el("refresh").disabled = el("dismiss").disabled = true;
    updateInstallButton();
    const result = el("install-result");
    try {
        result.textContent = t("receivers.checking");
        const items = [];
        for (const {app,dir} of selected) {
            try { items.push(await SurfaceReceivers.planInstall(app,dir,root)); }
            catch (error) { items.push({app,target:dir,status:"error",error:error.message}); }
        }
        const actionable = items.filter(item => ["missing","update"].includes(item.status));
        const path = require("path");
        for (const item of actionable) {
            const dest = (item.tree || item.target).toLowerCase() + path.sep;
            if (actionable.some(other => other !== item && (dest.startsWith((other.tree || other.target).toLowerCase() + path.sep) ||
                ((other.tree || other.target).toLowerCase() + path.sep).startsWith(dest)))) {
                item.status = "error";
                item.error = t("receivers.overlappingTargets");
            }
        }
        const additions = items.filter(item => item.status === "missing").length;
        const updates = items.filter(item => item.status === "update").length;
        if (!additions && !updates) {
            result.replaceChildren(t("receivers.noChanges"), ...items.map(planRow));
            return;
        }
        result.textContent = "";
        if (!await confirmPlan(items, {additions,updates})) return;
        const reports = [];
        for (const [index,item] of items.entries()) {
            if (!["missing","update"].includes(item.status)) {
                reports.push(planRow(item));
                continue;
            }
            result.textContent = t("plugin.installing") + item.app.name;
            let folder;
            let message;
            try {
                folder = await SurfaceReceivers.install(item,root);
                selected[index].check.checked = false;
                message = item.app.name + t("plugin.installed");
            } catch (error) {
                message = item.app.name + " · " + error.message;
                folder = error.backupFolder;
            }
            const row = receiverRow(message, item.target, false);
            if (folder) {
                el("backups").hidden = false;
                const note = document.createElement("small");
                note.textContent = t("receivers.backupSaved",{folder});
                row.append(note);
            }
            reports.push(row);
        }
        result.replaceChildren(...reports);
        await refreshReceivers(true);
    } catch (error) { result.textContent = error.message; }
    finally {
        installing = false;
        el("installed").inert = false;
        el("refresh").disabled = el("dismiss").disabled = false;
        updateInstallButton();
    }
};
async function locate(directory, session) {
    const status = el("locate-result");
    try {
        const source = session.activeSource;
        const fresh = (await EagleOctane.discover()).find(entry => entry.directory === directory)?.session;
        if (!fresh || fresh.doc !== session.doc || fresh.activeSource?.token !== source.token)
            throw new Error(t("linked.stale"));
        if (!source.library || source.library !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
        const folder = await eagle.folder.getById(source.folder);
        if (!folder || folder.id !== source.folder || folder.isDeleted) throw new Error(t("linked.gone"));
        if (source.library !== libraryKey()) throw new Error(t("linked.wrongLibrary"));
        await eagle.folder.open(folder.id);
        status.textContent = "";
        receiverDialog.close();
        if (!busy && !pendingMaterial) {
            folders = []; rows = []; chosenSize = "";
            display("home", t("linked.opened", {name:folder.name}));
        }
    } catch (error) { status.textContent = error.message || t("linked.gone"); }
}

const resourceDialog = el("resource-dialog");
const resourceSummary = el("resource-summary"), resourceList = el("resource-list");
const resourceInfo = el("resource-info"), rescan = el("resource-scan");
const repair = el("resource-repair"), archive = el("resource-archive"), confirmResources = el("resource-confirm");
let resourceTarget, report, operation, checking = false;

function resourceControls() {
    rescan.disabled = el("resource-close").disabled = checking;
    repair.hidden = archive.hidden = !!operation;
    repair.disabled = checking || !report?.rows.some(row=>row.canRepair);
    archive.disabled = checking || !report?.rows.some(row=>row.canArchive);
    confirmResources.hidden = !operation;
    confirmResources.disabled = checking;
}

function resourceEntry(name, status, files, review, problem) {
    const entry = document.createElement("details"), title = document.createElement("summary");
    entry.open = problem || review;
    if (problem) entry.className = "problem";
    title.textContent = name + " · " + status;
    entry.append(title);
    for (const file of files) {
        const line = document.createElement("small");
        const channels = file.roles.map(role=>labels[role]?.[0] || role).join(" / ");
        const paths = [...new Set([file.current,file.from,file.to].filter(Boolean))];
        line.textContent = channels + " · " + paths.join(" → ");
        if (file.error || file.missing) {
            line.className = "problem";
            line.textContent += " · " + (file.error || t("resources.missing"));
        }
        entry.append(line);
    }
    return entry;
}

async function resourceTask(work) {
    if (checking) return;
    checking = true;
    resourceControls();
    try { await work(); }
    catch (error) {
        report = operation = null;
        resourceList.replaceChildren();
        resourceSummary.textContent = error.message;
        resourceInfo.textContent = t("resources.retry");
        if (error.code === "RECEIPT_PENDING") {
            resourceDialog.close();
            await showReceipts();
        }
    } finally {
        checking = false;
        resourceControls();
    }
}

async function scanResources() {
    report = operation = null;
    resourceList.replaceChildren();
    resourceInfo.textContent = "";
    resourceSummary.textContent = t("resources.scanning");
    const snapshot = await EagleOctane.resources(resourceTarget);
    report = await BridgeResources.inspect(snapshot,libraryKey(),async id=>eagle.item.getById(id));
    const rows = report.rows;
    resourceSummary.textContent = rows.length ? t("resources.count", {
        total:rows.length, missing:rows.filter(r=>r.missing).length,
        protected:rows.filter(r=>r.blocked).length, archived:rows.filter(r=>r.ready && !r.missing && r.mat.archive).length
    }) : t("resources.empty");
    resourceInfo.textContent = t("resources.scope") + (snapshot.root ? "" : " " + t("resources.unsaved"));
    const entries = [...rows].sort((a,b)=>Number(b.missing)-Number(a.missing)).map(row=>{
        const state = row.blocked ? "protected" : row.canRepair ? "found" : row.missing ?
            (row.canArchive ? "restore" : "unresolved") : row.mat.archive ? "local" : "original";
        const label = row.mat.proxySize && !row.blocked ?
            t(row.external ? (row.canRepair ? "resources.proxyMoved" : "resources.proxyExternal") : row.missing ? "resources.proxyMissing" : "resources.proxy", {n:row.mat.proxySize}) : t(`resources.${state}`);
        return resourceEntry(row.mat.name,label,row.files,false,row.missing || row.external);
    });
    const trials = (snapshot.savedTrials || []).map(item=>{
        const card = receiverRow(t("preview.residual",{object:item.object}),item.material,false);
        const action = document.createElement("button");
        const note = document.createElement("p");
        note.textContent = t("preview.recoveryHelp");
        action.textContent = t("preview.recover");
        action.onclick = ()=>{
            if (checking || operation || report?.snapshot!==snapshot) return;
            action.textContent = t("preview.confirmRecover");
            action.onclick = ()=>resourceTask(async()=>{
                if (operation || report?.snapshot!==snapshot) throw new Error(t("resources.stale"));
                await EagleOctane.resources(resourceTarget,{root:snapshot.root,recover:item});
                await scanResources();
                resourceInfo.textContent = t("preview.recovered");
            });
        };
        card.append(note,action);
        return card;
    });
    if (trials.length) resourceSummary.textContent = t("preview.savedCount",{n:trials.length}) + " " + resourceSummary.textContent;
    resourceList.replaceChildren(...trials,...entries);
}

const resourceProgress = (done,total) => { resourceSummary.textContent = t("resources.progress",{done,total}); };

async function reviewResources(mode) {
    operation = await BridgeResources.plan(report,mode,resourceProgress);
    const copies = operation.outputs.filter(output=>!output.exists);
    const count = {total:operation.changes.length, skipped:report.rows.length-operation.changes.length,
        files:copies.length, mb:(copies.reduce((n,f)=>n+f.bytes,0)/1048576).toFixed(2)};
    const saving = mode==="archive";
    resourceSummary.textContent = t(saving ? "resources.copyPlan" : "resources.repairPlan",count);
    resourceInfo.textContent = t("resources.review") + (saving ? " " + t("resources.keepFiles") : "");
    confirmResources.textContent = t(saving ? "resources.doArchive" : "resources.doRepair");
    const groups = new Map();
    for (const file of operation.files) {
        if (!groups.has(file.token)) groups.set(file.token,[]);
        groups.get(file.token).push(file);
    }
    resourceList.replaceChildren(...Array.from(groups.values(),files=>
        resourceEntry(files[0].name,t("resources.paths"),files,true,false)));
    resourceList.scrollTop = 0;
}

confirmResources.onclick = () => resourceTask(async()=>{
    resourceSummary.textContent = t("resources.scanning");
    const result = await BridgeResources.execute(operation,libraryKey,async()=>{
        const latest = await EagleOctane.resources(resourceTarget);
        if (JSON.stringify(latest)!==JSON.stringify(report.snapshot)) throw new Error(t("resources.stale"));
    },()=>EagleOctane.resources(resourceTarget,operation),resourceProgress);
    const skipped = report.rows.length - result.changed;
    resourceSummary.textContent = t("resources.success",{...result,skipped});
    resourceInfo.textContent = t(operation.mode==="archive" ? "resources.saveWithTex" : "resources.save");
    const updated = new Set(operation.changes.map(change=>change.token));
    const pending = report.rows.filter(row=>!updated.has(row.mat.token) && (row.missing || row.external || row.blocked));
    resourceList.replaceChildren(...pending.map(row=>resourceEntry(row.mat.name,
        t(row.blocked ? "resources.protected" : "resources.pending"),row.files,false,true)));
    report = operation = null;
});
repair.onclick = () => resourceTask(()=>reviewResources("repair"));
archive.onclick = () => resourceTask(()=>reviewResources("archive"));
rescan.onclick = () => resourceTask(scanResources);
el("resource-close").onclick = () => { if (!checking) resourceDialog.close(); };
resourceDialog.addEventListener("cancel",event=>{ if (checking) event.preventDefault(); });
resourceDialog.addEventListener("close",()=>{ report = operation = resourceTarget = null; resourceList.replaceChildren(); });

function openResources(target) {
    resourceTarget = target;
    el("resource-destination").textContent = EagleOctane.label(target.session);
    resourceDialog.showModal();
    return resourceTask(scanResources);
}

async function refreshReceivers(scanDisk) {
    const id = scanDisk ? ++scanId : scanId;
    const [live, disk] = await Promise.allSettled([
        EagleOctane.discover(), scanDisk ? SurfaceReceivers.installations() : null
    ]);
    if (id !== scanId || !receiverDialog.open) return;
    if (live.status === "fulfilled") {
        const rows = live.value.map(({session, directory}) => {
            const issue = EagleOctane.issue(session);
            let version = session.receiverVersion ? " · Surface Bridge " + session.receiverVersion : "";
            if (session.tagReady === true) version += " · " + t("upgrade.tagReady");
            if (session.tagReady === false) version += " · " + t("upgrade.tagFallback") + " " + (session.tagError || "");
            const row = receiverRow(EagleOctane.label(session), issue || t("plugin.onlineReady") + version, !issue);
            if (!issue && session.resourceVersion === 1) {
                const button = document.createElement("button");
                button.textContent = t(session.savedTrial ? "preview.checkSaved" : "resources.title");
                button.onclick = () => openResources({directory, session});
                row.append(button);
            }
            if (session.tracking === 1 && session.activeSource) {
                const button = document.createElement("button");
                const source = session.activeSource;
                if (source.local || source.edited) {
                    const note = document.createElement("p");
                    note.textContent = [source.local && t("linked.local"),source.edited && t("linked.edited")].filter(Boolean).join(" · ");
                    row.append(note);
                }
                button.textContent = t("linked.locate", {name:source.name});
                button.onclick = () => locate(directory, session);
                row.append(button);
            }
            if (pendingMaterial && !EagleOctane.issue(session)) {
                const button = document.createElement("button");
                button.textContent = t("plugin.sendToThisProject");
                button.onclick = () => { receiverDialog.close(); void send({directory, session}); };
                row.append(button);
            }
            return row;
        });
        el("live").replaceChildren(...(rows.length ? rows : [t("plugin.noReceiversOnline")]));
    } else el("live").textContent = t("plugin.couldNotReadHeartbeat") + live.reason.message;
    if (scanDisk && disk.status === "fulfilled") {
        for (const root of installEntries.keys()) if (!disk.value.some(a=>a.root === root)) installEntries.delete(root);
        const rows = disk.value.map(app => installRow(app, live.value || []));
        updateInstallButton();
        el("installed").replaceChildren(...(rows.length ? rows : [t("plugin.cinema4DAndBlenderNotFoundInStandardLocations")]));
    } else if (scanDisk) {
        installEntries.clear();
        updateInstallButton();
        el("installed").textContent = t("plugin.installationScanFailed") + disk.reason.message;
    }
    if (scanDisk) {
        const preferred = localStorage.getItem(preferenceKey) || "";
        const apps = new Set([preferred, ...(disk.value || []).map(a=>a.name),
            ...(live.value || []).map(t=>EagleOctane.application(t.session))]);
        apps.delete("");
        el("default-app").replaceChildren(new Option(t("plugin.automatic"), ""), ...[...apps].map(a=>new Option(a,a)));
        el("default-app").value = preferred;
    }
    el("checked").textContent = t("plugin.statusUpdatedAt") + new Date().toLocaleTimeString();
}
async function showReceipts() {
    const panel = el("receipt-panel"), list = el("receipt-list");
    try {
        const rows = await EagleOctane.receipts();
        panel.hidden = !rows.length;
        list.replaceChildren(...rows.map(row=>{
            const card = document.createElement("article");
            const title = document.createElement("strong");
            title.textContent = [row.destination,row.name || t(`receipt.${row.kind}`)].join(" · ");
            const status = document.createElement("p");
            status.textContent = [t(`receipt.${row.state}`),row.result?.name,row.result?.applied,
                row.result?.error,new Date(row.time).toLocaleString(),row.id.slice(0,8)].filter(Boolean).join(" · ");
            card.append(title,status);
            if (row.result || (row.state==="unknown" && Date.now()-row.time>=120000)) {
                const ack = document.createElement("button");
                ack.textContent = t(row.result ? "receipt.ack" : "receipt.checked");
                ack.onclick = async()=>{
                    ack.disabled = true;
                    try { await EagleOctane.acknowledge(row); await showReceipts(); }
                    catch(error) { status.textContent = error.message; }
                };
                card.append(ack);
            }
            return card;
        }));
    } catch(e) { panel.hidden=false; list.textContent=e.message; }
}
el("receipt-refresh").onclick = showReceipts;
async function showEngine() {
    if(typeof Substance==="undefined") return;
    const status=el("tools-status");
    const custom=localStorage.getItem("surfaceBridge.engine");
    try {
        const runtime=await Substance.engine(custom,new AbortController().signal);
        status.textContent=runtime.label+" · "+runtime.exe;
    } catch(e) {status.textContent=e.message;}
}
el("sbs-engine").onchange=()=>{
    localStorage.setItem("surfaceBridge.engine",el("sbs-engine").value.trim().replace(/^"|"$/g,""));
    void showEngine();
};
el("tools-download").onclick=async()=>{if(await MaterialEditor.setupEngine("download")) await showEngine();};
el("tools-install").onclick=async()=>{if(await MaterialEditor.setupEngine("offline")) await showEngine();};
el("view-first").onchange=()=>localStorage.setItem("surfaceBridge.viewFirst",String(el("view-first").checked));
let previewGeneration=0;
async function previewSettings() {
    const generation=++previewGeneration;
    const options=el("preview-options"),toggle=el("preview-enabled"),button=el("preview-organize");
    const key=libraryKey(),note=el("preview-note");
    options.hidden=true;
    if(!autoCovers || !key || !eagle.folder?.getSelected)return;
    const discover=el("preview-discover");
    discover.checked=PreviewFolders.discovery(key).enabled;
    discover.onchange=()=>{
        if(key===libraryKey())PreviewFolders.discovery(key,discover.checked);
    };
    const selected=await readSelection();
    if(generation!==previewGeneration || selected.length!==1 || key!==libraryKey() || PreviewFolders.isPreview(selected[0]))return;
    const {id,name}=selected[0],paths=PreviewFolders.files(key,id);
    const cfg=PreviewFolders.read(paths.config,null);
    let pending=null,undoPlan=null;
    const undo=el("preview-undo"),open=el("preview-open");
    const check=()=>{
        if(key!==libraryKey())throw Error(t("linked.wrongLibrary"));
        if(generation!==previewGeneration)throw Error(t("auto.changed"));
    };
    const currentFolder=async()=>{
        const active=await readSelection();
        check();
        if(active.length!==1 || active[0].id!==id)throw Error(t("auto.changed"));
    };
    const reset=()=>{
        pending=undoPlan=null;
        button.textContent=t("auto.organize");
        undo.textContent=t("auto.undo");
        undo.hidden=!PreviewFolders.lastBatch(key,id);
    };
    function disable(value) {
        open.disabled=undo.disabled=toggle.disabled=button.disabled=value;
    }
    options.hidden=false;
    disable(false);
    open.hidden=true;
    el("preview-label").textContent=t("auto.preview",{name});
    toggle.checked=!!cfg?.enabled;
    note.textContent=t("auto.previewHint");
    reset();
    const getChild=()=>PreviewFolders.folder(id,PreviewFolders.read(paths.state,{})?.child);
    open.onclick=async()=>{
        try {
            await currentFolder();
            const child=await getChild();
            if(!child)throw Error(t("auto.changed"));
            check();
            await eagle.folder.open(child);
            receiverDialog.close();
        } catch(e){note.textContent=e.message;}
    };
    undo.onclick=async()=>{
        disable(true);
        try {
            await currentFolder();
            const batch=PreviewFolders.lastBatch(key,id);
            if(!batch)throw Error(t("auto.changed"));
            if(undoPlan!==batch.signature) {
                reset();undoPlan=batch.signature;
                note.textContent=t("auto.undoReview",{n:batch.rows.length,name});
                undo.textContent=t("auto.undoConfirm");
                return;
            }
            note.textContent=t("auto.undoing");
            const grid=EagleGrid.refresh(check,()=>false,{pluginPath});
            const result=await PreviewFolders.undo(key,id,undoPlan,check,grid);
            note.textContent=t("auto.undone",result);
            reset();
        } catch(e){reset();note.textContent=e.message;}
        finally {disable(false);}
    };
    async function configure(organize) {
        disable(true);
        try {
            undoPlan=null;undo.textContent=t("auto.undo");
            await currentFolder();
            if(!autoCovers.enabled() && (organize || toggle.checked))throw Error(t("auto.off"));
            const rows=await eagle.item.get({folders:[id]});
            await currentFolder();
            const next=PreviewFolders.configuration(key,id,rows,organize);
            if(organize) {
                const n=Object.keys(next.existing).length;
                const signature=JSON.stringify(Object.entries(next.existing).sort());
                if(!n || pending!==signature) {
                    pending=signature;
                    note.textContent=t("auto.review",{n,name});
                    button.textContent=t(n?"auto.confirm":"auto.organize");
                    return;
                }
            }
            next.enabled=organize || toggle.checked;
            PreviewFolders.write(paths.config,next);
            pending=null;
            button.textContent=t("auto.organize");
            note.textContent=t(next.enabled?"auto.watching":"auto.stopped",{name});
        } catch(e){note.textContent=e.message;}
        finally {
            disable(false);
            toggle.checked=!!PreviewFolders.read(paths.config,null)?.enabled;
        }
    }
    toggle.onchange=()=>{pending=null;button.textContent=t("auto.organize");void configure(false);};
    button.onclick=()=>configure(true);
    try {
        const child=await getChild();
        if(generation===previewGeneration && key===libraryKey() && child)open.hidden=false;
    } catch {if(generation===previewGeneration)note.textContent=t("auto.invalidPreview");}
}
async function openSettings() {
    if (installing || trial) return;
    el("sbs-engine").value=localStorage.getItem("surfaceBridge.engine") || "";
    void previewSettings().catch(e=>console.warn(e.message));
    void showEngine();
    el("view-first").checked=localStorage.getItem("surfaceBridge.viewFirst")==="true";
    el("repeat-mode").value = localStorage.getItem(repeatPreference) || "auto";
    el("locate-result").textContent = "";
    for (const host of ["c4d", "blender"]) {
        el("apply-" + host).checked = localStorage.getItem(applyKey(host)) === "true";
    }
    displacementToggle.checked = localStorage.getItem(displacementKey) === "true";
    el("backups").hidden = !require("fs").existsSync(SurfaceReceivers.backupRoot());
    if (!receiverDialog.open) receiverDialog.showModal();
    await Promise.all([refreshReceivers(true),showReceipts()]);
    if (receiverDialog.open && !receiverTimer) receiverTimer = setInterval(() => refreshReceivers(false), 3000);
}
// Only contact GitHub on an explicit click. Never execute or open URLs from the response.
const releasesPage = "https://github.com/jeron-lgy/surface-bridge/releases";
const releaseStatus = el("release-status");
el("open-releases").onclick = async () => {
    try { await eagle.shell.openExternal(releasesPage); }
    catch { releaseStatus.textContent = releasesPage; }
};
el("check-release").onclick = async () => {
    const button = el("check-release");
    if (button.disabled) return;
    button.disabled = true;
    releaseStatus.textContent = t("release.checking");
    try {
        const response = await fetch("https://api.github.com/repos/jeron-lgy/surface-bridge/releases/latest", {
            signal:AbortSignal.timeout(10000), credentials:"omit", referrerPolicy:"no-referrer", cache:"no-store"
        });
        if (!response.ok) throw new Error();
        const {tag_name} = await response.json();
        const version = /^v?(\d+\.\d+\.\d+)$/.exec(tag_name)?.[1];
        if (!version || !installedVersion) throw new Error();
        const order = version.localeCompare(installedVersion, "en", {numeric:true});
        releaseStatus.textContent = t(order > 0 ? "release.available" :
            order < 0 ? "release.ahead" : "release.current", {version});
    } catch {
        releaseStatus.textContent = t("release.failed");
    } finally {
        button.disabled = false;
    }
};
el("manage").onclick = openSettings;
el("refresh").onclick = () => refreshReceivers(true);
el("dismiss").onclick = () => receiverDialog.close();
receiverDialog.addEventListener("cancel", event => { if (installing) event.preventDefault(); });
receiverDialog.addEventListener("close", () => {
    clearInterval(receiverTimer);
    receiverTimer = null;
    ++scanId;
});

eagle.onPluginRun(()=>runImport());
})();
