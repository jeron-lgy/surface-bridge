// Selection is local to this panel. Folder IDs preserve both order and identity across searches.
function createMaterialPicker(doc, storage, t, getPicture, onTry, onSend, onView) {
    const el = id => doc.getElementById("pick-"+id);
    const grid = el("grid"), search = el("search"), only = el("only");
    const preference = "surfaceBridge.pickFirst";
    const selected = new Map(), thumbnails = new Map();
    let choices = [], selectedOnly = false, generation = 0, prefix = "";
    let observer, active = 0, queue = new Map();
    const preferred = () => storage().getItem(preference) === "true";
    el("default").onchange = () => storage().setItem(preference,String(el("default").checked));

    function update() {
        only.textContent = selectedOnly ? t("picker.all") : t("picker.selected",{n:selected.size});
        only.setAttribute("aria-pressed",String(selectedOnly));
        only.title = selectedOnly ? t("picker.all") : t("picker.only");
        el("clear").disabled = only.disabled = !selected.size;
        el("send").disabled = selected.size !== 1;
        if (onView) el("view").disabled = selected.size !== 1;
        el("start").disabled = !selected.size;
        el("start").textContent = selected.size ? t("preview.start",{n:selected.size}) : t("picker.start");
        const order = new Map([...selected.keys()].map((id,i)=>[id,i+1]));
        for (const card of grid.children) {
            const number = order.get(card.dataset.id);
            card.setAttribute("aria-pressed",String(!!number));
            card.children[1].textContent = number || "";
        }
    }

    function stop() {
        ++generation;
        observer?.disconnect();
        queue.clear();
    }
    function setImage(box, url) {
        if (!url) return;
        const img = doc.createElement("img");
        img.alt = "";
        img.onerror = () => box.replaceChildren();
        img.src = url;
        box.replaceChildren(img);
    }
    // Bound concurrent Eagle reads. Discard late results from previous folders or filters.
    function pump() {
        while (active < 3 && queue.size) {
            const [card, folder] = queue.entries().next().value;
            queue.delete(card);
            const task = generation;
            active++;
            getPicture(folder).then(url=>{
                if (task !== generation) return;
                thumbnails.set(folder.id,url);
                setImage(card.children[0],url);
            }).catch(()=>{}).finally(()=>{ active--; pump(); });
        }
    }

    function render() {
        stop();
        const normalize = s=>s.toLowerCase().replace(/[._\s-]+/g," ");
        const terms = normalize(search.value).trim().split(" ");
        const source = selectedOnly ? [...selected.values()] : choices;
        const visible = source.filter(folder=>{
            const name = normalize(folder.displayPath || folder.name);
            return terms.every(word=>name.includes(word));
        });
        const cards = visible.map(folder=>{
            const card = doc.createElement("button");
            card.dataset.id = folder.id;
            const picture = doc.createElement("span");
            const badge = doc.createElement("b");
            badge.setAttribute("aria-hidden","true");
            const label = doc.createElement("span");
            // Keep full names for search, tooltips, and the actual material.
            const name = folder.name.startsWith(prefix) ? folder.name.slice(prefix.length) : folder.name;
            label.textContent = (name || folder.name).replace(/_+/g," ");
            card.title = folder.displayPath || folder.name;
            card.setAttribute("aria-label",card.title);
            card.append(picture,badge,label);
            if (folder.displayPath && folder.displayPath !== folder.name) {
                const parent = doc.createElement("small");
                parent.textContent = folder.displayPath.slice(0,-folder.name.length-3);
                card.append(parent);
            }
            card.onclick = ()=>{
                if (selected.has(folder.id)) selected.delete(folder.id);
                else selected.set(folder.id,folder);
                if (!selected.size) selectedOnly = false;
                if (source !== choices) render();
                else update();
            };
            return card;
        });
        grid.replaceChildren(...cards);
        if (!visible.length) grid.textContent = t("picker.none");
        grid.scrollTop = 0;
        update();
        if (typeof IntersectionObserver === "undefined") return;
        const task = generation;
        observer = new IntersectionObserver(entries=>{
            if (task !== generation) return;
            for (const {target,isIntersecting} of entries) {
                if (isIntersecting) {
                    queue.set(target,visible[Number(target.dataset.index)]);
                    observer.unobserve(target);
                }
            }
            pump();
        },{root:grid,rootMargin:"80px"});
        cards.forEach((card,i)=>{
            card.dataset.index = i;
            if (thumbnails.has(visible[i].id)) setImage(card.children[0],thumbnails.get(visible[i].id));
            else observer.observe(card);
        });
    }

    search.oninput = render;
    only.onclick = ()=>{
        selectedOnly = !selectedOnly;
        search.value = "";
        render();
    };
    el("clear").onclick = ()=>{
        selected.clear();
        selectedOnly = false;
        render();
    };
    el("start").onclick = ()=>selected.size && onTry([...selected.values()]);
    el("send").onclick = ()=>selected.size === 1 && onSend(selected.values().next().value);
    if (onView) el("view").onclick = ()=>selected.size === 1 && onView(selected.values().next().value);

    function show(folders, initial) {
        choices = folders;
        search.setAttribute("aria-label",t("ui.searchFolders"));
        prefix = "";
        const counts = new Map();
        for (const folder of folders) {
            const part = folder.name.match(/^[^_]+_[^_]+_(?=.)/)?.[0];
            if (!part || part.length < 9) continue;
            const n = (counts.get(part) || 0) + 1;
            counts.set(part,n);
            if (n >= 4 && n >= folders.length * .7) prefix = part;
        }
        thumbnails.clear();
        selected.clear();
        for (const folder of initial) selected.set(folder.id,folder);
        selectedOnly = false;
        search.value = "";
        el("default").checked = preferred();
        el("default").title = t("picker.firstHelp");
        render();
    }
    return {preferred,show,stop};
}
if (typeof module !== "undefined") module.exports = createMaterialPicker;
