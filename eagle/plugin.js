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
function review() {
    const plan = TextureMaps.build(rows);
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
    const {maps,options,conflicts,unused} = TextureMaps.build(rows);
    if (conflicts.length || !Object.keys(maps).length) {review(); return;}
    busy = true;
    display("loading", "正在创建材质…");
    try {
        const result = await EagleOctane.send(current().name, maps, options, chooseTarget, localStorage.getItem(preferenceKey) || "", explicitTarget);
        busy = false;
        display("success", "已创建材质", result.destination + " · " + result.channels.length +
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
        showSkipped(rows.filter(r=>!r.role || unused.has(r)).map(r=>
            r.item.name + " · " + (unused.get(r) || (r.preview?"预览图":r.reason || "手动跳过"))));
    } catch (error) {
        busy = false;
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
        if (implicit && !hasResolutions && !Object.keys(plan.maps).length && !rows.some(r=>r.reason==="命名未识别")) {
            display("home", "当前未选择材质");
            await openSettings();
        } else if (folder.children?.length && !Object.keys(plan.maps).length && !rows.some(r=>r.reason==="命名未识别")) {
            display("choose", "选择要导入的材质", "当前文件夹包含 " + folder.children.length + " 个子文件夹。");
            offerChildren();
        } else if (plan.conflicts.length || rows.some(r=>r.reason==="命名未识别")) {
            review();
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
        let failed = false;
        let selected;
        try { selected = await readSelection(); }
        catch { selected = []; failed = true; }
        folders = []; rows = [];
        if (!selected.length) {
            const names = await EagleGrid.read(pluginPath || eagle.plugin?.path);
            if (!failed && (!names || names.length === 0)) {
                display("home", "当前未选择材质");
                await openSettings();
                return;
            }
            if (names?.length) {
                const matches = (await folderChoices()).filter(f => names.includes(f.name));
                if (matches.length > 1) {
                    display("choose", "确认所选材质");
                    offerChildren(matches);
                    return;
                }
                if (names.length === 1 && matches.length === 1) {
                    busy = false;
                    await openFolder(matches[0]);
                    return;
                }
            }
        }
        if (selected.length > 1) {
            display("choose", "选择其中一套材质");
            offerChildren(selected);
            return;
        }
        if (selected.length !== 1) {
            display("error", "未能确定当前材质", "可双击 Eagle 中的材质文件夹后重新读取，或手动浏览目录。");
            return;
        }
        const parent = selected[0];
        let target = parent;
        if (parent.children?.length) {
            display("loading", "正在读取网格选择…");
            const choice = EagleGrid.resolve(parent, await EagleGrid.read(pluginPath || eagle.plugin?.path));
            let active;
            try { active = await readSelection(); }
            catch { display("error", "无法确认当前目录", "请重新读取当前选择。"); return; }
            if (active.length !== 1 || active[0].id !== parent.id) {
                display("error", "当前目录已切换", "请在目标目录中重新点击绿色方块。");
                return;
            }
            if (choice.error) {
                display("error", "请确认目标文件夹", choice.error);
                return;
            }
            if (choice.prompt && !choice.names) {
                display("error", "未能读取网格选择", "可重试，或双击进入材质文件夹后再次运行。");
                return;
            }
            if (choice.prompt) {
                folders = [parent];
                display("choose", "选择要导入的材质", choice.prompt);
                el("use-parent").hidden = !choice.allowParent;
                const choices = choice.names ? parent.children.filter(f => choice.names.includes(f.name)) : parent.children;
                offerChildren(choices);
                return;
            }
            target = choice.folder;
        }
        busy = false;
        await openFolder(target, true, target === parent);
    } catch (error) {display("error","导入未完成",error.message);}
    finally {busy = false;el("back").hidden=folders.length<2;}
}
el("manual").onclick = chooseFolderManually;
el("read-again").onclick = runImport;
el("default-app").onchange = () => localStorage.setItem(preferenceKey, el("default-app").value);
eagle.onPluginRun(runImport);

const receiverDialog = el("receivers");
let receiverTimer, scanId = 0;
function receiverRow(title, detail) {
    const row = document.createElement("article");
    const heading = document.createElement("strong");
    const text = document.createElement("small");
    heading.textContent = title;
    text.textContent = detail;
    row.append(heading, text);
    return row;
}
let installing = false;
function installRow(app) {
    const path = require("path");
    const row = receiverRow(app.name + (app.locations.length ? " · 已找到接收插件" : " · 常用目录未发现接收插件"),
        [app.root, ...app.locations].join("；"));
    const target = document.createElement("select");
    const custom = document.createElement("input");
    if (app.profiles) {
        const locations = new Set([...app.locations, ...app.profiles.map(p => path.join(p, "plugins", "EagleOctane", "EagleOctane.pyp"))]);
        for (const location of locations) target.add(new Option(location, location));
        target.add(new Option("指定 C4D 偏好目录…", ""));
        const sync = () => { custom.hidden = Boolean(target.value); };
        target.onchange = sync;
        custom.placeholder = "C4D 偏好目录的完整路径";
        custom.setAttribute("aria-label", custom.placeholder);
        target.setAttribute("aria-label", app.name + " 安装位置");
        sync();
        row.append(target, custom);
    }
    const button = document.createElement("button");
    button.textContent = app.locations.length ? "更新接收插件" : "安装接收插件";
    button.onclick = async () => {
        if (installing) return;
        installing = true;
        button.disabled = true;
        try {
            let destination = target.value;
            if (app.profiles && !destination) {
                const base = custom.value.trim();
                if (!path.isAbsolute(base) || !(await require("fs").promises.stat(base)).isDirectory())
                    throw new Error("请填写已存在的 C4D 偏好目录");
                destination = path.join(base, "plugins", "EagleOctane", "EagleOctane.pyp");
            }
            el("install-result").textContent = "正在安装到 " + app.name;
            await SurfaceReceivers.install(app, pluginPath || eagle.plugin.path, destination);
            el("install-result").textContent = app.name + " 安装完成。已打开的工程请保存后重启宿主。";
            await refreshReceivers(true);
        } catch (error) { el("install-result").textContent = "安装失败：" + error.message; }
        finally { installing = false; button.disabled = false; }
    };
    row.append(button);
    return row;
}
async function refreshReceivers(scanDisk) {
    const id = ++scanId;
    const [live, disk] = await Promise.allSettled([
        EagleOctane.discover(), scanDisk ? SurfaceReceivers.installations() : null
    ]);
    if (id !== scanId || !receiverDialog.open) return;
    if (live.status === "fulfilled") {
        const rows = live.value.map(({session, directory}) => {
            const row = receiverRow(EagleOctane.label(session), EagleOctane.issue(session) || "在线 · 可发送");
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
        const rows = disk.value.map(app => installRow(app));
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
