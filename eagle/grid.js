const EagleGrid = (() => {
    const fs = require("fs").promises;
    const path = require("path");
    const { createHash, randomUUID } = require("crypto");
    const run = require("util").promisify(require("child_process").execFile);

    async function getReader(pluginPath) {
        const source = path.join(pluginPath, "windows", "GridSelection.cs");
        const digest = createHash("sha256").update(await fs.readFile(source)).digest("hex").slice(0, 20);
        const cache = path.join(process.env.LOCALAPPDATA, "EagleOctaneBridge", "tools");
        const reader = path.join(cache, "grid-" + digest + ".exe");
        try { await fs.access(reader); return reader; }
        catch (e) { if (e.code !== "ENOENT") throw e; }
        await fs.mkdir(cache, { recursive: true });
        const framework = process.arch === "ia32" ? "Framework" : "Framework64";
        const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", framework, "v4.0.30319", "csc.exe");
        const temporary = path.join(cache, randomUUID() + ".exe");
        try {
            await run(compiler, ["/nologo", "/r:Accessibility.dll", "/out:" + temporary, source],
                { windowsHide: true, timeout: 15000 });
            try { await fs.link(temporary, reader); }
            catch (e) { if (e.code !== "EEXIST") throw e; }
        } finally {
            await fs.rm(temporary, { force: true });
        }
        return reader;
    }

    async function read(pluginPath) {
        try {
            const reader = await getReader(pluginPath);
            const { stdout } = await run(reader, [], { windowsHide: true, timeout: 8000 });
            return stdout.trim().split(/\s+/).filter(Boolean).map(s => Buffer.from(s, "base64").toString("utf8"));
        } catch (e) {
            console.warn("Eagle folder grid unavailable", e.message);
            return null;
        }
    }

    function parseView(stdout) {
        const [first,...rows]=stdout.trim().split(/\r?\n/);
        const match=/^ready (\d+-\d+-\d+-\d+) (-?\d+) (\d+) (\d+)(?: (\d+))?$/.exec(first);
        // An unknown host layout, active filter or text search must never trigger open().
        if(!match || !Number(match[3]))return null;
        const cards=new Map();
        for(const row of rows) {
            const card=/^([a-z0-9_-]+) (-?\d+)$/i.exec(row);
            if(!card || cards.has(card[1]))return null;
            cards.set(card[1],Number(card[2]));
        }
        const start=Number(match[5]||0);
        if(start+cards.size>Number(match[4]))return null;
        return {layout:match[1],top:Number(match[2]),height:Number(match[3]),count:Number(match[4]),cards,
            ...(start?{start}:{})};
    }
    async function view(pluginPath) {
        const reader=await getReader(pluginPath);
        const {stdout}=await run(reader,["--view"],{windowsHide:true,timeout:2500});
        return parseView(stdout);
    }
    async function restore(pluginPath,position) {
        const reader=await getReader(pluginPath);
        const {layout,top,id,y,start=0}=position;
        const {stdout}=await run(reader,["--restore",layout,String(top),id,String(y),String(start)],
            {windowsHide:true,timeout:2500});
        return stdout.trim()==="restored";
    }

    // Prefer a visible selected material. If rows have reflowed, keep the first
    // surviving visible card at its old vertical offset instead of a percentage.
    function planView(snapshot,changes,keep) {
        if(!snapshot)return null;
        const {layout,top,height,count,cards}=snapshot;
        if(count===cards.size && [...changes].every(([id,added])=>cards.has(id)===added))return null;
        if(top>=0)return {};
        const visible=[...cards].filter(([id,y])=>changes.get(id)!==false && y>=0 && y<height)
            .sort((a,b)=>a[1]-b[1]);
        const selected=new Set(keep);
        const anchor=visible.find(([id])=>selected.has(id)) || visible[0];
        if(!anchor)return null;
        const position={layout,top,id:anchor[0],y:anchor[1]};
        if(count>cards.size) {
            // No safe anchor when a large batch may shift the row beyond our search range.
            if(changes.size>120)return null;
            const index=(snapshot.start||0)+[...cards.keys()].indexOf(position.id);
            position.start=Math.max(0,index-128);
        }
        return {position};
    }

    // item.save() updates the sidebar but can leave old cards in the grid.
    // Debounce by batch and never navigate back after the user has changed views.
    function refresh(check,paused,{pluginPath,clock=require("timers"),
            capture=()=>pluginPath?view(pluginPath):null,reposition=p=>restore(pluginPath,p)}={}) {
        const pending=new Map();
        let timer,version=0,working=false;
        function moved(id,picture,added=false) {
            version++;
            clock.clearTimeout(timer);
            timer=null;
            if(!pending.has(id))pending.set(id,new Map());
            pending.get(id).set(picture,added);
        }
        async function active() {
            const selected=await eagle.folder.getSelected();
            return selected.length===1 ? selected[0].id : null;
        }
        async function update(ticket) {
            const valid=()=>{check();return ticket===version && !paused();};
            if(!valid() || !eagle.folder?.getSelected || !eagle.folder?.open)return;
            if(eagle.app?.version && !/^4(?:\.|$)/.test(String(eagle.app.version)))return;
            if(typeof localStorage!=="undefined" && localStorage.getItem("surfaceBridge.gridRefresh")==="false")return;
            const id=await active(),changes=pending.get(id);
            if(!changes || !valid())return;
            const snapshot=await capture();
            if(!snapshot || !valid())return;
            const selected=await eagle.item.getSelected();
            const keep=selected.filter(i=>!i.isDeleted && i.folders?.includes(id) &&
                changes.get(i.id)!==false).map(i=>i.id);
            if(keep.length && !eagle.item.select)return;
            const plan=planView(snapshot,changes,keep);
            if(!plan || await active()!==id || !valid())return;
            await eagle.folder.open(id);
            if(!keep.length && !plan.position)return;
            // Eagle clears its selection asynchronously. Yield if the user has
            // since selected something, switched folders or opened the editor.
            await new Promise(resolve=>clock.setTimeout(resolve,250));
            if(!valid() || await active()!==id || (await eagle.item.getSelected()).length ||
                await active()!==id || !valid())return;
            if(keep.length)await eagle.item.select(keep);
            if(plan.position && await active()===id && valid())await reposition(plan.position);
        }
        function flush() {
            if(!pending.size || timer || working)return;
            const ticket=version;
            timer=clock.setTimeout(async()=>{
                timer=null;
                working=true;
                try {await update(ticket);}
                catch(e) {
                    if(e.name!=="AbortError")console.warn("Preview refresh",e.message);
                } finally {
                    working=false;
                    if(ticket===version)pending.clear();
                    else flush();
                }
            },500);
            timer?.unref?.();
        }
        return {moved,flush};
    }
    function resolve(candidates, names) {
        if (!names?.length) return { settings:true };
        const matches = candidates.filter(folder => names.includes(folder.name));
        if (names.some(name => !matches.some(folder => folder.name === name))) return {stale:true};
        if (names.length === 1 && matches.length === 1) return {folder:matches[0]};
        return {choices:matches};
    }
    return { read, resolve, view, refresh, parseView, planView };
})();
if (typeof module !== "undefined") module.exports = EagleGrid;
