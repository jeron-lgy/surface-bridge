const Substance = (() => {
    const independent=typeof IntegrationTools!=="undefined"?IntegrationTools:require("./integration-tools");
    const fs = require("fs").promises, path = require("path");
    const {execFile} = require("child_process");
    const {createHash,randomUUID} = require("crypto");
    const t = (typeof SurfaceLocale === "undefined" ? require("./locale") : SurfaceLocale).t;
    const hash = bytes => createHash("sha256").update(bytes).digest("hex");
    const validId = id => /^[\w.$-]+$/.test(id) && ![".",".."].includes(id);
    const root = () => path.join(process.env.LOCALAPPDATA,"EagleMaterialBridgeV2","Materials");
    async function run(exe,args,signal,timeout=15000) {
        return new Promise((resolve,reject)=>{
            execFile(exe,args,{windowsHide:true,signal,timeout,maxBuffer:8*1024*1024,encoding:"utf8"},
                (error,stdout,stderr)=>{
                    if (!error) return resolve(stdout);
                    if (signal?.aborted) return reject(signal.reason || error);
                    reject(new Error(error.killed ? t("studio.timeout") :
                        (stderr || stdout || error.message).trim().slice(-420)));
                });
        });
    }
    async function engine(custom,signal) {
        const runtime=await independent.locate(custom);
        if(runtime) return runtime;
        const dir = process.env.ProgramFiles || "C:\\Program Files";
        const paths = custom ? [custom] : [
            path.join(dir,"Adobe","Adobe Substance 3D Designer","sbsrender.exe"),
            path.join(dir,"Adobe","Adobe Substance 3D Automation Toolkit","sbsrender.exe"),
            ...(process.env.PATH || "").split(";").filter(s=>path.isAbsolute(s)).map(s=>path.join(s,"sbsrender.exe"))
        ];
        for (const exe of paths) {
            if (!path.isAbsolute(exe) || path.basename(exe).toLowerCase() !== "sbsrender.exe") continue;
            if (!(await fs.stat(exe).catch(()=>null))?.isFile()) continue;
            const version = (await run(exe,["--version"],signal)).trim();
            if (/\d+\.\d+/.test(version)) return {exe,version,kind:"cli",label:/designer/i.test(exe)?"Designer · sbsrender":"sbsrender"};
        }
        throw new Error(t("studio.missing"));
    }
    function parseInfo(text) {
        const graphs = [];
        let g;
        for (const line of text.split(/\r?\n/).map(l=>l.trim())) {
            const [type,id,extra] = line.split(/\s+/);
            if (type==="GRAPH-URL") {
                g={url:line.slice(10).trim(),inputs:[],outputs:[],presets:[]};
                graphs.push(g);
            } else if (g && type==="INPUT" && validId(id)) {
                g.inputs.push({id,type:extra});
            } else if (g && type==="OUTPUT") {
                if (!validId(id)) throw new Error(t("studio.badOutput"));
                g.outputs.push({id,usage:extra});
            } else if (g && type==="PRESET") g.presets.push(line.slice(7).trim());
        }
        if (!graphs.length) throw new Error(t("studio.invalid"));
        return graphs;
    }
    function enrich(graphs,xml) {
        // Metadata only. Never load a DTD or resolve external references.
        if (/<!ENTITY/i.test(xml)) return;
        const doc = new DOMParser().parseFromString(xml.replace(/<!DOCTYPE[^>]*>/gi,""),"application/xml");
        if (doc.querySelector("parsererror")) return;
        for (const node of doc.querySelectorAll("graph")) {
            const g=graphs.find(g=>g.url===node.getAttribute("pkgurl"));
            if (!g) continue;
            g.label=node.getAttribute("label");
            for (const input of node.querySelectorAll("input")) {
                const field = g.inputs.find(f=>f.id===input.getAttribute("identifier"));
                if (!field) continue;
                const gui=input.querySelector("inputgui"), slider=gui?.querySelector("guislider");
                const attr=k=>gui?.getAttribute(k);
                Object.assign(field,{initial:input.getAttribute("default"),label:attr("label"),group:attr("group"),
                    widget:attr("widget"),min:slider?.getAttribute("min"),max:slider?.getAttribute("max"),
                    step:slider?.getAttribute("step"),tag:input.getAttribute("usertag"),
                    choices:Array.from(input.querySelectorAll("guicomboboxitem"),el=>[el.getAttribute("value"),el.getAttribute("text")])});
            }
            g.defaults=Object.create(null);
            for (const p of node.querySelectorAll("sbspreset")) {
                g.defaults[p.getAttribute("label")]=Object.fromEntries(Array.from(p.querySelectorAll("presetinput"),
                    el=>[el.getAttribute("identifier"),el.getAttribute("value")]));
            }
        }
    }
    async function inspect(file,plugin,custom,signal,interactive=false) {
        if (!path.isAbsolute(file) || !/\.sbsar$/i.test(file)) throw new Error(t("studio.invalid"));
        let runtime;
        try {runtime=await engine(custom,signal);}
        catch(e) {
            signal.throwIfAborted();
            throw Object.assign(new Error(e.message),{code:"SB_ENGINE_MISSING",cause:e});
        }
        signal.throwIfAborted();
        const digest=hash(await fs.readFile(file));
        if (runtime.kind==="integration") {
            if(interactive) {
                const preview=await independent.openPreview(runtime,file,signal);
                const cache=new Map();
                return {file,digest,graphs:preview.graphs,runtime,preview,cache,dispose(){
                    preview.close();
                    for(const entry of cache.values()) entry.dispose();
                    cache.clear();
                }};
            }
            const graphs=await independent.inspect(runtime,file,signal);
            return {file,digest,graphs,runtime};
        }
        const graphs=parseInfo(await run(runtime.exe,["info",file],signal));
        const unpacker=path.join(plugin,"vendor","7zr.exe");
        try {
            const listing=await run(unpacker,["l","-slt","-sccUTF-8",file],signal);
            const entries=listing.split(/\r?\n\r?\n/).filter(l=>/^Path = .*\.xml\r?$/im.test(l));
            for (const entry of entries.slice(0,32)) {
                const name=/^Path = (.+\.xml)\r?$/im.exec(entry)[1];
                if (!/^assemblies[\\/]content[\\/]\d+[\\/][^\\/:\r\n*?]+\.xml$/i.test(name) ||
                    !(Number(/^Size = (\d+)/m.exec(entry)?.[1])<=4*1024*1024)) continue;
                enrich(graphs,await run(unpacker,["x","-so","-scsUTF-8",file,name],signal));
            }
        } catch (e) { if (signal.aborted) throw e; } // Older archives may only expose CLI metadata.
        return {file,digest,graphs,runtime};
    }
    function settings(graph,preset,values,size) {
        if (![512,1024,2048,4096].includes(size) || (preset && !graph.presets.includes(preset)))
            throw new Error(t("studio.invalid"));
        const args=["--input-graph",graph.url];
        if (preset) args.push("--use-preset",preset);
        if (graph.inputs.some(f=>f.id==="$outputsize")) args.push("--set-value","$outputsize@"+[Math.log2(size),Math.log2(size)]);
        for (const id of Object.keys(values).sort()) {
            const type=graph.inputs.find(f=>f.id===id)?.type;
            const parts=String(values[id]).split(",").map(s=>s.trim());
            if (!validId(id) || id==="$outputsize" || !/^(FLOAT|INTEGER)[1-4]$/.test(type) ||
                parts.length!==Number(type.at(-1)) || parts.some(s=>!s || !Number.isFinite(+s) ||
                    (type.startsWith("INTEGER") && !Number.isSafeInteger(+s)))) throw new Error(t("studio.badValue",{id}));
            args.push("--set-value",id+"@"+parts.map(Number).join(","));
        }
        return args;
    }
    function dimensions(data,size) {
        if(data.length<45 || data.toString("hex",0,8)!=="89504e470d0a1a0a" ||
            data.toString("ascii",12,16)!=="IHDR") throw new Error(t("studio.badOutput"));
        const width=data.readUInt32BE(16),height=data.readUInt32BE(20);
        if(!width || !height || width>8192 || height>8192 || width*height>33554432 ||
            (size!==512 && (width!==size || height!==size))) throw new Error(t("studio.wrongSize",{size}));
        return {width,height};
    }
    async function checkFile(dir,file,size,info) {
        const full=path.join(dir,file);
        if (!/^[\w.$-]+\.png$/i.test(file)) throw new Error(t("studio.badOutput"));
        const stat=await fs.lstat(full);
        if (!stat.isFile() || stat.size>160*1024*1024) throw new Error(t("studio.badOutput"));
        const data=await fs.readFile(full);
        const dims=dimensions(data,size);
        if(info) Object.assign(info,dims,{bytes:data.length});
        return hash(data);
    }
    function parseResult(stdout,dir,graph) {
        const json=stdout.match(/^\s*\[\s*\{[\s\S]*\]\s*$/m);
        if (!json) throw new Error(t("studio.badOutput"));
        const result=JSON.parse(json[0]);
        const files=[];
        for (const out of result.flatMap(g=>g.outputs || [])) {
            if (out.type!=="image" || !out.value) continue;
            const id=out.identifier;
            const info=graph.outputs.find(o=>o.id===id);
            if (!info || !validId(id) || path.relative(dir,out.value).toLowerCase()!==id.toLowerCase()+".png")
                throw new Error(t("studio.badOutput"));
            files.push({id,name:path.basename(out.value),usages:out.usages?.length ? out.usages : [info.usage || ""]});
        }
        if (!files.length || new Set(files.map(f=>f.name.toLowerCase())).size!==files.length)
            throw new Error(t("studio.badOutput"));
        return files;
    }
    async function load(dir,key,size) {
        const manifest=JSON.parse(await fs.readFile(path.join(dir,"material.json"),"utf8"));
        if (manifest.key!==key || !manifest.files?.length) throw new Error(t("studio.badOutput"));
        for (const f of manifest.files) {
            if (await checkFile(dir,f.name,size)!==f.digest) throw new Error(t("studio.changed"));
            f.path=path.join(dir,f.name);
        }
        return {dir,files:manifest.files,key};
    }
    function previewKey(asset,graph,preset,values,size=512) {
        const args=settings(graph,preset,values,size);
        return hash(JSON.stringify([1,asset.digest,asset.runtime.version,args,size]));
    }
    function remember(cache,entry,isDefault) {
        const bytes=entry.files.reduce((sum,f)=>sum+f.bytes,0);
        const limit=96*1024*1024;
        if(!cache || bytes>limit) return entry;
        // The cache and the currently displayed preview each own a lease.
        let refs=1;
        const release=()=>{if(--refs===0) return entry.dispose();};
        const item={bytes,isDefault,dispose:release,acquire(){
            refs++;
            let released=false;
            return {...entry,dispose(){if(!released){released=true;return release();}}};
        }};
        cache.get(entry.key)?.dispose();
        cache.set(entry.key,item);
        let total=[...cache.values()].reduce((sum,x)=>sum+x.bytes,0);
        while(cache.size>4 || total>limit) {
            // Keep the untouched material available for Reset, within the same budget.
            const [key,old]=[...cache.entries()].find(([k,x])=>k!==entry.key && !x.isDefault)
                || cache.entries().next().value;
            old.dispose();total-=old.bytes;cache.delete(key);
        }
        return item.acquire();
    }
    async function render(asset,graph,preset,values,size,signal) {
        const key=previewKey(asset,graph,preset,values,size);
        const preview=size===512;
        const parent=preview ? require("os").tmpdir() : root();
        const dest=path.join(parent,key);
        if (hash(await fs.readFile(asset.file))!==asset.digest) throw new Error(t("studio.changed"));
        signal.throwIfAborted();
        const hit=preview && asset.cache?.get(key);
        if(hit) {
            asset.cache.delete(key);asset.cache.set(key,hit);
            return {...hit.acquire(),cached:true};
        }
        if (!preview && await fs.stat(dest).catch(()=>null)) return load(dest,key,size);
        await fs.mkdir(parent,{recursive:true});
        const dir=await fs.mkdtemp(path.join(parent,"sb-render-"));
        let keep=false;
        try {
            let files;
            if(asset.runtime.kind==="integration") {
                files=await independent.render(asset,graph,preset,values,size,dir,signal);
            } else {
                const args=settings(graph,preset,values,size);
                const log=await run(asset.runtime.exe,["render",asset.file,...args,"--output-path",dir,
                    "--output-name","{outputNodeName}","--output-format","png"],signal,preview ? 60000 : 300000);
                files=parseResult(log,dir,graph);
            }
            for (const f of files) {
                signal.throwIfAborted();
                f.digest=await checkFile(dir,f.name,size,preview?f:null);
            }
            signal.throwIfAborted();
            if (asset.digest!==hash(await fs.readFile(asset.file))) throw new Error(t("studio.changed"));
            if (preview) {
                signal.throwIfAborted();
                keep=true;
                return remember(asset.cache,{dir,key,files:files.map(f=>({...f,path:path.join(dir,f.name)})),
                    dispose:()=>fs.rm(dir,{recursive:true,force:true,maxRetries:2}).catch(()=>{})},
                    !preset && !Object.keys(values).length);
            }
            await fs.writeFile(path.join(dir,"material.json"),JSON.stringify({key,source:asset.digest,
                engine:asset.runtime.version,graph:graph.url,preset,values,size,files},null,2),{flag:"wx"});
            signal.throwIfAborted();
            try { await fs.rename(dir,dest); keep=true; }
            catch (e) { if (!["EEXIST","ENOTEMPTY","EPERM"].includes(e.code)) throw e; }
            return load(dest,key,size);
        } finally { if (!keep) await fs.rm(dir,{recursive:true,force:true,maxRetries:2}).catch(()=>{}); }
    }
    async function exportImages(result,folder,name,signal) {
        const label=name.replace(/[^\p{L}\p{N}_ -]/gu,"_").slice(0,58) || "Material";
        if(!result.files.length || !/^[a-f0-9]+$/i.test(result.key) ||
            result.files.some(f=>!/^[-\w.$]+\.png$/i.test(f.name)))throw Error(t("studio.badOutput"));
        signal.throwIfAborted();
        const dir=path.join(folder,label+"_"+result.key.slice(0,8)+"_"+randomUUID().slice(0,12));
        // Stage on the destination volume. Publish only a complete, verified set.
        const temp=await fs.mkdtemp(path.join(folder,".sb-export-"));
        let published=false;
        try {
            for(const f of result.files) {
                signal.throwIfAborted();
                const copy=path.join(temp,f.name);
                const expected=f.digest || hash(await fs.readFile(f.path));
                await fs.copyFile(f.path,copy,require("fs").constants.COPYFILE_EXCL);
                if(hash(await fs.readFile(copy))!==expected)throw Error(t("studio.changed"));
            }
            signal.throwIfAborted();
            await fs.rename(temp,dir);
            published=true;
            return dir;
        } finally {
            if(!published)await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
        }
    }
    return {parseInfo,enrich,engine,inspect,settings,dimensions,previewKey,parseResult,render,exportImages};
})();
if (typeof module!=="undefined") module.exports=Substance;
