(() => {
const t = SurfaceLocale.t;
const el = id => document.getElementById(id);
const labels = TextureMaps.definitions;
let folders = [], rows = [], busy = false;
let pluginPath, offeredFolders = [];
const current = () => folders.at(-1);

async function syncTheme(theme) {
    const name = String(theme || await eagle.app.theme).toUpperCase();
    document.documentElement.dataset.theme = name === "AUTO"
        ? (await eagle.app.isDarkColors() ? "DARK" : "LIGHT") : name;
}
eagle.onPluginCreate(plugin => { pluginPath = plugin.path; SurfaceLocale.apply(document, plugin.path); return syncTheme(); });
eagle.onThemeChanged(syncTheme);
el("close").onclick = () => window.close();

function display(state, status, message = "") {
    document.body.dataset.state = state;
    el("read-again").hidden = !["home", "error", "ready", "success"].includes(state);
    el("manual").hidden = !["home", "error"].includes(state);
    el("status").textContent = status;
    el("name").textContent = current()?.name || "";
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

let pendingMaterial = false;
async function send(explicitTarget = null) {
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
        const result = await EagleOctane.send(current().name, maps, options, null, "", target);
        busy = false;
        const skipped = rows.filter(r=>!r.role || unused.has(r)).map(r=>
            r.item.name + " · " + (unused.get(r) || (r.preview?t("plugin.previewImage"):r.reason || t("plugin.skippedManually"))));
        skipped.push(...result.skipped);
        if (result.empty) {
            display("review", t("plugin.allTexturesSkipped"), result.destination);
            showSkipped(skipped);
            return;
        }
        display("success", t("plugin.created") + result.name, (result.visibility ? SurfaceLocale.visibility(result.visibility) + " · " : "") + result.destination + " · " + result.channels.length +
            t("plugin.channels") + (result.copied ? t("plugin.texturesCopiedToProject") : t("plugin.usingEagleOriginals")));
        el("mapping").hidden = false;
        el("rows").replaceChildren(...result.channels.map(slot=>{
            const entry = rows.find(r=>r.item.filePath===maps[slot]);
            const row = fileRow(entry.item);
            const info = document.createElement("span");
            info.className = "role";
            info.textContent = labels[slot][0] + ({invert:t("plugin.inverted"),flipY:t("plugin.flipY"),R:" · R",G:" · G",B:" · B"}[options[slot]] || "");
            row.append(info); return row;
        }));
        showSkipped(skipped);
    } catch (error) {
        busy = false;
        reviewTarget = null;
        display("error", t("plugin.importIncomplete"), error.message || String(error));
        el("submit").hidden = false;
        el("submit").disabled = false;
        if (error.code === "NO_TARGET") {
            pendingMaterial = true;
            await openSettings();
        }
    }
}
el("submit").onclick = () => { if (!busy) void send(); };

async function openFolder(folder, push = true, implicit = false) {
    if (busy) return;
    reviewTarget = null;
    if (push) folders.push(folder);
    busy = true;
    rows = [];
    display("loading", t("plugin.readingFolder"));
    try {
        const items = await eagle.item.get({ folders:[folder.id] });
        rows = TextureMaps.analyse(folder, items.filter(i=>!Array.isArray(i.folders) || i.folders.includes(folder.id)));
        const plan = TextureMaps.build(rows);
        busy = false;
        const hasResolutions = folder.children?.some(child => /^(?:[124816]+k|1024|2048|4096|8192)$/i.test(child.name.trim()));
        if (implicit && !hasResolutions && !Object.keys(plan.maps).length) {
            display("home", t("plugin.noMaterialSelected"));
            await openSettings();
        } else if (folder.children?.length && !Object.keys(plan.maps).length) {
            display("choose", t("plugin.chooseAMaterial"), t("plugin.folderCount", {total:folder.children.length}));
            offerChildren();

        } else if (Object.keys(plan.maps).length) {
            await send();
        } else {
            display("review", items.length ? t("plugin.noSupportedTextures") : t("plugin.emptyFolder"));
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
    busy = true;
    display("loading", t("plugin.readingLibraryFolders"));
    try {
        const choices = await folderChoices();
        folders = []; rows = [];
        display("choose", t("plugin.browseLibraryFolders"));
        if (choices.length) offerChildren(choices);
        else display("error", t("plugin.noFoldersAvailable"));
    } catch (error) { display("error", t("plugin.couldNotReadFolders"), error.message); }
    finally { busy = false; }
}

async function runImport() {
    if (receiverDialog.open && !busy) receiverDialog.close();
    if (busy) return;
    busy = true;
    try {
        display("loading", t("plugin.readingEagleSelection"));
        pendingMaterial = false;
        reviewTarget = null;
        folders = []; rows = [];
        const names = await EagleGrid.read(pluginPath || eagle.plugin?.path);
        if (!names?.length) {
            display("home", names === null ? t("plugin.couldNotReadGridSelectionTryAgain") : t("plugin.noFolderCardSelected"));
            await openSettings();
            return;
        }
        // The sidebar only scopes the lookup of an explicitly selected card.
        let parents = [];
        try { parents = await readSelection(); } catch { /* use unique library paths */ }
        const scope = parents.length === 1 ? parents[0].children : null;
        const candidates = scope?.length ? scope : await folderChoices();
        const selection = EagleGrid.resolve(candidates, names);
        if (selection.stale) {
            display("error", t("plugin.gridSelectionChanged"), t("plugin.readTheSelectedCardsAgain"));
        } else if (selection.folder) {
            busy = false;
            await openFolder(selection.folder);
        } else {
            display("choose", t("plugin.confirmSelectedMaterial"));
            offerChildren(selection.choices);
        }
    } catch (error) {display("error",t("plugin.importIncomplete"),error.message);}
    finally {busy = false;el("back").hidden=folders.length<2;}
}
el("manual").onclick = chooseFolderManually;
el("read-again").onclick = runImport;
el("default-app").onchange = () => localStorage.setItem(preferenceKey, el("default-app").value);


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
    el("batch").textContent = count ? t("plugin.installCount", {total:count}) : t("plugin.installSelectedVersions");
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
        state.textContent = {current:t("plugin.bundledVersionInstalled"),update:t("plugin.updateAvailable"),missing:t("plugin.receiverNotFoundHere"),newer:t("plugin.newerVersionInstalled"),error:t("plugin.couldNotReadDirectoryOrBundledFiles")}[result];
    };
    field.oninput = () => { localStorage.setItem(key,field.value); void status(); };
    caption.append(field);
    row.append(label,state,caption,list);
    installEntries.set(app.root,{app,check,field});
    void status();
    return row;
}
el("batch").onclick = async () => {
    if (installing) return;
    const selected = [...installEntries.values()].filter(e=>e.check.checked)
        .map(e=>({...e, dir:e.field.value.trim()}));
    if (!selected.length) return;
    installing = true;
    el("installed").inert = true;
    el("refresh").disabled = true;
    updateInstallButton();
    const report = [];
    try {
        for (const {app,check,dir} of selected) {
            el("install-result").textContent = t("plugin.installing") + app.name;
            try {
                const path = require("path");
                if (!path.isAbsolute(dir)) throw new Error(t("plugin.enterAnAbsolutePluginDirectory"));
                const dest = app.profiles ? path.join(dir,"EagleOctane","EagleOctane.pyp") : dir;
                await SurfaceReceivers.install(app,pluginPath || eagle.plugin.path,dest);
                if (await SurfaceReceivers.installationStatus(app,dir,pluginPath || eagle.plugin.path) !== "current") throw new Error(t("plugin.receiverMissingFromDestination"));
                check.checked = false;
                report.push(app.name + t("plugin.installed"));
            } catch (error) { report.push(app.name + "：" + error.message); }
        }
        el("install-result").textContent = report.join("；");
        await refreshReceivers(true);
    } finally {
        installing = false;
        el("installed").inert = false;
        el("refresh").disabled = false;
        updateInstallButton();
    }
};
async function refreshReceivers(scanDisk) {
    const id = scanDisk ? ++scanId : scanId;
    const [live, disk] = await Promise.allSettled([
        EagleOctane.discover(), scanDisk ? SurfaceReceivers.installations() : null
    ]);
    if (id !== scanId || !receiverDialog.open) return;
    if (live.status === "fulfilled") {
        const rows = live.value.map(({session, directory}) => {
            const issue = EagleOctane.issue(session);
            const row = receiverRow(EagleOctane.label(session), issue || t("plugin.onlineReady"), !issue);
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
    } else if (scanDisk) el("installed").textContent = t("plugin.installationScanFailed") + disk.reason.message;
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
async function openSettings() {
    if (!receiverDialog.open) receiverDialog.showModal();
    await refreshReceivers(true);
    if (receiverDialog.open && !receiverTimer) receiverTimer = setInterval(() => refreshReceivers(false), 3000);
}
el("manage").onclick = openSettings;
el("refresh").onclick = () => refreshReceivers(true);
el("dismiss").onclick = () => receiverDialog.close();
receiverDialog.addEventListener("close", () => {
    clearInterval(receiverTimer);
    receiverTimer = null;
    ++scanId;
});

eagle.onPluginRun(runImport);
})();
