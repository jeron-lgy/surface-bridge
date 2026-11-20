const el = id => document.getElementById(id);
const labels = TextureMaps.definitions;
let folders = [], rows = [], busy = false;
const current = () => folders.at(-1);

async function syncTheme(theme) {
    const name = String(theme || await eagle.app.theme).toUpperCase();
    document.documentElement.dataset.theme = name === "AUTO"
        ? (await eagle.app.isDarkColors() ? "DARK" : "LIGHT") : name;
}
eagle.onPluginCreate(() => syncTheme());
eagle.onThemeChanged(syncTheme);
el("close").onclick = () => window.close();

function display(state, status, message = "") {
    document.body.dataset.state = state;
    el("status").textContent = status;
    el("name").textContent = current()?.name || "";
    el("message").textContent = message;
    el("back").hidden = folders.length < 2 || busy;
    el("submit").hidden = el("mapping").hidden = el("chooser").hidden = el("omitted").hidden = true;
}
function renderFolders() {
    const query = el("filter").value.trim().toLowerCase();
    const matches = (current().children || []).filter(f => f.name.toLowerCase().includes(query));
    const buttons = matches.map(folder => {
        const button = document.createElement("button");
        button.className = "folder";
        button.textContent = folder.name;
        button.onclick = () => openFolder(folder);
        return button;
    });
    el("folders").replaceChildren(...buttons);
    if (!matches.length) el("folders").textContent = "没有匹配的子文件夹";
}
el("filter").oninput = renderFolders;
function offerChildren() {
    if (!current().children?.length) return;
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
async function send() {
    const {maps,options,conflicts,unused} = TextureMaps.build(rows);
    if (conflicts.length || !Object.keys(maps).length) {review(); return;}
    busy = true;
    display("loading", "正在创建 Octane 材质…");
    try {
        const result = await EagleOctane.send(current().name, maps, options);
        busy = false;
        display("success", "已创建 Octane 材质", result.project + " · " + result.channels.length +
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
    }
}
el("submit").onclick = () => { if (!busy) void send(); };

async function openFolder(folder, push = true) {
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
        if (folder.children?.length && !Object.keys(plan.maps).length && !rows.some(r=>r.reason==="命名未识别")) {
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
eagle.onPluginRun(async () => {
    if (busy) return;
    busy = true;
    try {
        const selected = await eagle.folder.getSelected();
        folders = []; rows = [];
        if (selected.length !== 1) {display("error","请选择一个材质文件夹","在 Eagle 侧栏选中文件夹，再点击绿色方块。");return;}
        busy = false;
        await openFolder(selected[0]);
    } catch (error) {display("error","导入未完成",error.message);}
    finally {busy = false;el("back").hidden=folders.length<2;}
});
