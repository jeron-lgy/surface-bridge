const BridgeMaintenance=(()=>{
    const fs=require("fs"),path=require("path"),io=fs.promises;
    const store=()=>typeof CoverStore==="undefined"?require("./cover-store"):CoverStore;
    const history=()=>typeof CoverHistory==="undefined"?require("./cover-history"):CoverHistory;
    const day=86400000;
    const base=()=>path.join(process.env.LOCALAPPDATA,"EagleMaterialBridgeV2");
    const logfile=key=>path.join(store().root(key),"events.log");
    function events(key) {
        const log=store().read(logfile(key),[]);
        return Array.isArray(log)?log.slice(-80):[];
    }
    function record(key,stage,id,error) {
        // Bounded, local diagnostics. Never persist names, paths, command lines or proxy values.
        try {
            const rows=events(key),at=Date.now();
            const code=String(error.code || error.name || "Error").replace(/[^\w-]/g,"").slice(0,40);
            const entry={at,stage,id:store().valid(id)?id:"-",code};
            const last=rows.at(-1);
            if(last && last.stage===stage && last.id===entry.id && last.code===code && at-last.at<60000)return;
            rows.push(entry);
            store().write(logfile(key),rows.slice(-80));
        } catch {console.warn("Surface Bridge diagnostic unavailable");}
    }
    async function directory(...parts) {
        let p=base();
        for(const part of ["",...parts]) {
            p=path.join(p,part);
            const stat=await io.lstat(p).catch(e=>{if(e.code!=="ENOENT")throw e;});
            if(!stat)return null;
            if(!stat.isDirectory() || stat.isSymbolicLink())throw Error("Unsafe cache directory");
        }
        return p;
    }
    async function inventory(dir,withHistory=false) {
        const all=[],keep=new Set();
        if(dir)for(const entry of await io.readdir(dir,{withFileTypes:true})) {
            const name=entry.name,file=path.join(dir,name);
            if(withHistory && name.endsWith(".json")) {
                if(!entry.isFile())throw Error("Unreadable history index");
                const row=history().validate(JSON.parse(await io.readFile(file,"utf8")));
                for(const digest of [row.original,row.previous,row.managed])if(digest) {
                    keep.add(digest+".png");
                }
            }
            if(!entry.isFile() || !/^[a-f0-9]{64}\.png$/.test(name))continue;
            const stat=await io.lstat(file).catch(e=>{if(e.code!=="ENOENT")throw e;});
            if(stat?.isFile())all.push({file,name,size:stat.size,mtime:stat.mtimeMs});
        }
        return {all,keep};
    }
    async function prune(dir,age,limit,check,withHistory=false) {
        const {all,keep}=await inventory(dir,withHistory);
        let total=all.reduce((n,f)=>n+f.size,0),removed=0;
        for(const entry of all.sort((a,b)=>a.mtime-b.mtime)) {
            if(total<=limit || Date.now()-entry.mtime<age)break;
            if(keep.has(entry.name))continue;
            const stat=await io.lstat(entry.file).catch(e=>{if(e.code!=="ENOENT")throw e;});
            if(!stat?.isFile() || stat.size!==entry.size || stat.mtimeMs!==entry.mtime)continue;
            check();
            await io.unlink(entry.file);
            removed+=entry.size; total-=entry.size;
        }
        return {total,removed};
    }
    async function trim(check,limit=512*1024*1024) {
        return prune(await directory("PreviewCovers"),day,limit,check);
    }
    async function inspect(key,check,clean=false) {
        store().root(key);
        const preview=await trim(check,clean?0:Infinity);
        const scan=async()=>prune(await directory("PreviewFolders",key,"history"),30*day,clean?0:Infinity,check,true);
        const backups=clean?await history().exclusive(key,"history:maintenance",scan):await scan();
        check();
        return {preview:preview.total,history:backups.total,removed:preview.removed+backups.removed,events:events(key)};
    }
    function bind(key,check,el,t) {
        const note=el("cache-summary"),button=el("cache-clean"),log=el("cache-log");
        let confirmed=false;
        const mb=bytes=>(bytes/1048576).toFixed(1);
        async function update(clean=false) {
            button.disabled=true;
            try {
                check();
                const result=await inspect(key,check,clean);
                note.textContent=t("auto.cache",{preview:mb(result.preview),history:mb(result.history)})+
                    (clean?" · "+t("auto.freed",{mb:mb(result.removed)}):"");
                log.textContent=result.events.slice(-12).reverse().map(e=>
                    [new Date(e.at).toLocaleString(),e.stage,e.id,e.code].join(" · ")).join("\n") || t("auto.noErrors");
            } catch(e){note.textContent=e.message;}
            finally {confirmed=false;button.disabled=false;button.textContent=t("auto.clean");}
        }
        button.onclick=()=>{
            if(confirmed)return update(true);
            confirmed=true;button.textContent=t("auto.confirmClean");note.textContent=t("auto.cleanHint");
        };
        return update();
    }
    return {trim,inspect,events,record,bind};
})();
if(typeof module!=="undefined")module.exports=BridgeMaintenance;
