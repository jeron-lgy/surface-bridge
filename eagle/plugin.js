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
eagle.onPluginCreate(plugin => { pluginPath = plugin.path; return syncTheme(); });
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
    if (!matches.length) el("folders").textContent = "没有匹配的子文件夹";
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
    details.querySelector("summary").textContent = "已跳过 " + items.length + " 个文件";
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
    display("review", "确认贴图映射", plan.conflicts.length
        ? "以下通道有多个候选，请各保留一张：" + plan.conflicts.join("、")
        : "请选择待识别文件的用途，或保留「跳过」。");
    el("mapping").hidden = el("submit").hidden = false;
    el("submit").disabled = !!plan.conflicts.length || !Object.keys(plan.maps).length;
    const editable = rows.filter(row => row.role || row.reason === "命名未识别" || row.editable);
    el("rows").replaceChildren(...editable.map(entry => {
        entry.editable = true;
        const row = fileRow(entry.item);
        const select = document.createElement("select");
        select.setAttribute("aria-label", entry.item.name + " 的贴图通道");
        select.add(new Option("跳过", ""));
        for (const [role,[label]] of Object.entries(labels)) select.add(new Option(label,role));
        select.value = entry.role || "";
        select.onchange = () => {entry.role = select.value; review();};
        row.append(select);
        return row;
    }));
    showSkipped(rows.filter(r=>!r.editable).map(r=>r.item.name+" · "+(r.preview?"预览图":r.reason)));
    offerChildren();
}
const preferenceKey = "surfaceBridge.defaultApplication";
function chooseTarget(targets, message) {
    display("choose", "选择接收工程", message);
    const box = el("targets");
    box.hidden = false;
    const select = el("target-project");
    select.replaceChildren(...targets.map(({session}, i) => new Option(EagleOctane.label(session), String(i))));
    const update = () => {
        el("always").disabled = !EagleOctane.application(targets[select.selectedIndex].session);
        el("always").title = el("always").disabled ? "更新接收端后可记住应用版本" : "";
    };
    select.onchange = update;
    update();
    return new Promise(resolve => {
        function finish(remember) {
            const index = select.selectedIndex;
            if (remember) localStorage.setItem(preferenceKey, EagleOctane.application(targets[index].session));
            box.hidden = true;
            display("loading", "正在创建材质…");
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
        display("ready", "材质已就绪");
        el("submit").hidden = false;
        el("submit").disabled = false;
        return;
    }
    pendingMaterial = false;
    busy = true;
    display("loading", "正在创建材质…");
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
            r.item.name + " · " + (unused.get(r) || (r.preview?"预览图":r.reason || "手动跳过")));
        skipped.push(...result.skipped);
        if (result.empty) {
            display("review", "已跳过全部贴图", result.destination);
            showSkipped(skipped);
            return;
        }
        display("success", "已创建 " + result.name, (result.visibility ? result.visibility + " · " : "") + result.destination + " · " + result.channels.length +
            " 个通道 · " + (result.copied ? "贴图已归档到工程" : "引用 Eagle 原图"));
        el("mapping").hidden = false;
        el("rows").replaceChildren(...result.channels.map(slot=>{
            const entry = rows.find(r=>r.item.filePath===maps[slot]);
            const row = fileRow(entry.item);
            const info = document.createElement("span");
            info.className = "role";
            info.textContent = labels[slot][0] + ({invert:" · 反相",flipY:" · 翻转 Y",R:" · R",G:" · G",B:" · B"}[options[slot]] || "");
            row.append(info); return row;
        }));
        showSkipped(skipped);
    } catch (error) {
        busy = false;
        reviewTarget = null;
        display("error", "导入未完成", error.message || String(error));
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
    display("loading", "正在读取文件夹…");
    try {
        const items = await eagle.item.get({ folders:[folder.id] });
        rows = TextureMaps.analyse(folder, items.filter(i=>!Array.isArray(i.folders) || i.folders.includes(folder.id)));
        const plan = TextureMaps.build(rows);
        busy = false;
        const hasResolutions = folder.children?.some(child => /^(?:[124816]+k|1024|2048|4096|8192)$/i.test(child.name.trim()));
        if (implicit && !hasResolutions && !Object.keys(plan.maps).length) {
            display("home", "当前未选择材质");
            await openSettings();
        } else if (folder.children?.length && !Object.keys(plan.maps).length) {
            display("choose", "选择要导入的材质", "当前文件夹包含 " + folder.children.length + " 个子文件夹。");
            offerChildren();

        } else if (Object.keys(plan.maps).length) {
            await send();
        } else {
            display("review", items.length ? "没有可直接连接的贴图" : "文件夹为空");
            showSkipped(rows.map(r=>r.item.name + " · " + (r.preview?"预览图":plan.unused.get(r) || r.reason || "缺少配套贴图")));
            offerChildren();
        }
    } catch (e) { busy=false; display("error","读取文件夹失败",e.message); }
}
el("back").onclick = () => { if (!busy) {folders.pop(); void openFolder(current(),false);} };
el("use-parent").onclick = () => { if (!busy) void openFolder(current(), false); };

async function readSelection() {
    let timer;
    try {
        return await Promise.race([
            eagle.folder.getSelected(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("Eagle 未返回选中目录")), 5000);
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
                        throw new Error("无法读取 Eagle 素材库目录");
                    resolve(result.data);
                } catch (error) { reject(error); }
            });
        });
        request.setTimeout(6000, () => request.destroy(new Error("读取素材库目录超时")));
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
    display("loading", "正在读取素材库目录…");
    try {
        const choices = await folderChoices();
        folders = []; rows = [];
        display("choose", "浏览素材目录");
        if (choices.length) offerChildren(choices);
        else display("error", "素材库中没有可选文件夹");
    } catch (error) { display("error", "读取目录失败", error.message); }
    finally { busy = false; }
}

async function runImport() {
    if (receiverDialog.open && !busy) receiverDialog.close();
    if (busy) return;
    busy = true;
    try {
        display("loading", "正在读取 Eagle 选择…");
        pendingMaterial = false;
        reviewTarget = null;
        folders = []; rows = [];
        const names = await EagleGrid.read(pluginPath || eagle.plugin?.path);
        if (!names?.length) {
            display("home", names === null ? "未能读取右侧网格，可重新读取" : "右侧未选中材质");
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
            display("error", "网格选择已变化", "请重新读取右侧选中的卡片。");
        } else if (selection.folder) {
            busy = false;
            await openFolder(selection.folder);
        } else {
            display("choose", "确认所选材质");
            offerChildren(selection.choices);
        }
    } catch (error) {display("error","导入未完成",error.message);}
    finally {busy = false;el("back").hidden=folders.length<2;}
}
el("manual").onclick = chooseFolderManually;
el("read-again").onclick = runImport;
el("default-app").onchange = () => localStorage.setItem(preferenceKey, el("default-app").value);
eagle.onPluginRun(runImport);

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
    el("batch").textContent = count ? "安装所选版本（" + count + "）" : "安装所选版本";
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
    caption.textContent = app.profiles ? "插件目录" : "扩展仓库目录";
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
    field.placeholder = choices.length > 1 ? "检测到多个目录，请选择目标位置" : "输入完整目录路径";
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
        state.textContent = {current:"已安装随包版本",update:"可更新",missing:"此目录未检测到插件",newer:"已安装更高版本",error:"目录或随包文件读取失败"}[result];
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
            el("install-result").textContent = "正在安装 " + app.name;
            try {
                const path = require("path");
                if (!path.isAbsolute(dir)) throw new Error("请填写完整插件目录");
                const dest = app.profiles ? path.join(dir,"EagleOctane","EagleOctane.pyp") : dir;
                await SurfaceReceivers.install(app,pluginPath || eagle.plugin.path,dest);
                if (await SurfaceReceivers.installationStatus(app,dir,pluginPath || eagle.plugin.path) !== "current") throw new Error("未在目标目录找到接收插件");
                check.checked = false;
                report.push(app.name + "：已安装");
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
            const row = receiverRow(EagleOctane.label(session), issue || "在线 · 可发送", !issue);
            if (pendingMaterial && !EagleOctane.issue(session)) {
                const button = document.createElement("button");
                button.textContent = "发送到此工程";
                button.onclick = () => { receiverDialog.close(); void send({directory, session}); };
                row.append(button);
            }
            return row;
        });
        el("live").replaceChildren(...(rows.length ? rows : ["暂无在线接收端"]));
    } else el("live").textContent = "读取心跳失败：" + live.reason.message;
    if (scanDisk && disk.status === "fulfilled") {
        for (const root of installEntries.keys()) if (!disk.value.some(a=>a.root === root)) installEntries.delete(root);
        const rows = disk.value.map(app => installRow(app, live.value || []));
        updateInstallButton();
        el("installed").replaceChildren(...(rows.length ? rows : ["常用目录未发现 Cinema 4D 或 Blender"]));
    } else if (scanDisk) el("installed").textContent = "检测安装失败：" + disk.reason.message;
    if (scanDisk) {
        const preferred = localStorage.getItem(preferenceKey) || "";
        const apps = new Set([preferred, ...(disk.value || []).map(a=>a.name),
            ...(live.value || []).map(t=>EagleOctane.application(t.session))]);
        apps.delete("");
        el("default-app").replaceChildren(new Option("自动选择", ""), ...[...apps].map(a=>new Option(a,a)));
        el("default-app").value = preferred;
    }
    el("checked").textContent = "在线状态更新于 " + new Date().toLocaleTimeString();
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
