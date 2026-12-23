// Discover newly imported material folders. Only Eagle writes to the asset library.
const PreviewFolders=(()=>{
    const fs=require("fs"),path=require("path"),crypto=require("crypto");
    const history=()=>typeof CoverHistory==="undefined"?require("./cover-history"):CoverHistory;
    const {image,archive,name,isPreview,direct,single,clean,configuration,index}=
        typeof CoverMatcher==="undefined"?require("./cover-matcher"):CoverMatcher;
    const {hash,valid,root,files,read,write,current,equivalent}=
        typeof CoverStore==="undefined"?require("./cover-store"):CoverStore;
    const {lastBatch,undo}=typeof CoverUndo==="undefined"?require("./cover-undo"):CoverUndo;
    // Keep a per-library import boundary across restarts. Never adopt a folder by name.
    function discovery(key,enabled,since=Date.now()) {
        const file=path.join(root(key),"auto.settings.json");
        if(enabled===undefined) {
            const saved=read(file,undefined);
            if(saved!==undefined) {
                if(typeof saved?.enabled!=="boolean" || !Number.isFinite(saved.since))throw Error("Invalid discovery configuration");
                return saved;
            }
        }
        const next={enabled:enabled!==false,since};
        write(file,next);
        return next;
    }
    function readConfig(key,id) {
        const cfg=read(files(key,id).config,undefined);
        if(cfg===undefined || cfg?.enabled===false)return;
        if(cfg?.enabled!==true || cfg.id!==id || !valid(cfg.action) ||
            !Array.isArray(cfg.prior) || !cfg.prior.every(valid) ||
            !cfg.existing || typeof cfg.existing!=="object" || Array.isArray(cfg.existing) ||
            Object.entries(cfg.existing).some(([a,p])=>!valid(a) || !valid(p)) ||
            ("autoSince" in cfg && !Number.isFinite(cfg.autoSince)))throw Error("Invalid Preview configuration");
        return cfg;
    }
    async function folder(id,bound) {
        const parent=await eagle.folder.getById(id);
        if(!parent || parent.isDeleted || isPreview(parent) || !Array.isArray(parent.children))throw Error("Invalid Preview parent");
        const list=parent.children.filter(f=>!f.isDeleted && isPreview(f));
        if(list.length>1 || (bound && list[0]?.id!==bound))throw Error("Preview moved or ambiguous");
        return list[0]?.id;
    }
    // Eagle 4 treats multiple folder IDs as an intersection. Read each level separately.
    async function entries(id,child) {
        const groups=await Promise.all([id,child].filter(Boolean).map(folder=>eagle.item.get({folders:[folder]})));
        return [...new Map(groups.flat().map(i=>[i.id,i])).values()];
    }
    async function newEntry(item,since) {
        if(Number(item.importedAt)>=since)return true;
        // Some imports preserve dates from the source disk. Only accept a newly created
        // Eagle item directory, never the source image's modification time.
        const dir=path.dirname(item.filePath);
        if(path.basename(dir)!==item.id+".info")return false;
        return (await fs.promises.stat(dir).catch(()=>null))?.birthtimeMs>=since;
    }
    async function candidates(key,item,cache=new Map()) {
        const id=item.folders?.[0];
        if(!id || !single(item,id) || !eagle.folder?.getById)return [];
        if(!cache.has(id))cache.set(id,(async()=>{
            const bound=read(files(key,id).state,{})?.child;
            const child=await folder(id,bound);
            return {child,rows:await entries(id,child)};
        })());
        const {child,rows}=await cache.get(id),base=name(item);
        return rows.filter(i=>image(i) && (direct(i,id) && name(i)===base ||
            child && direct(i,child) && [base,base+"_cover"].includes(name(i))))
            .map(i=>({file:i.filePath,source:direct(i,id)?"paired":name(i)===base?"base":"variant",id:i.id}));
    }
    function create(key,check,busy,paused,pluginPath,now=Date.now) {
        const scheduler=(typeof PreviewScheduler==="undefined"?require("./preview-scheduler"):PreviewScheduler).create(now);
        const sessions=new Map(),examined=new Set();
        const grid=(typeof EagleGrid!=="undefined"?EagleGrid:require("./grid")).refresh(check,paused,{pluginPath});
        function optionsForLibrary() {
            try {return discovery(key);}
            catch(e){report("discovery",e);return {enabled:false};}
        }
        optionsForLibrary();
        let running=null,inventory="",catalog,nextCatalog=0;
        // Configuration files change much less often than the import queue.
        // Invalidate on a settings save, with a periodic reload for missed events.
        let configWatcher;
        function invalidate(){nextCatalog=0;}
        function observeConfig(signal) {
            if(!signal || signal.aborted || configWatcher)return;
            try {
                configWatcher=fs.watch(root(key),{persistent:false},(_,file)=>{
                    if(!file || /^[\w-]+\.json$/i.test(file))invalidate();
                });
                const close=()=>{configWatcher?.close();configWatcher=null;invalidate();};
                configWatcher.on("error",close);
                signal.addEventListener("abort",close,{once:true});
            } catch {invalidate();}
        }
        async function enroll(id,options) {
            if(!options.enabled || !valid(id) || examined.has(id) || !eagle.folder?.getById)return;
            const {config}=files(key,id);
            if(fs.existsSync(config)){examined.add(id);return;} // Includes explicit opt-outs.
            const parent=await eagle.folder.getById(id);
            check();
            if(!parent || parent.isDeleted || !Number(parent.createdAt))return;
            if(parent.createdAt>=options.since && !isPreview(parent)) {
                const latest=discovery(key);
                if(!latest.enabled || latest.since!==options.since || fs.existsSync(config))return;
                write(config,{...configuration(key,id,[],false),autoSince:latest.since});
                invalidate();
            }
            examined.add(id);
        }
        function load(id) {
            const paths=files(key,id),cfg=readConfig(key,id);
            if(!cfg)return;
            if(!sessions.has(id)) {
                const state=read(paths.state,{records:{},moves:{}});
                if(!state?.records || !state.moves || [state.records,state.moves].some(v=>
                    typeof v!=="object" || Array.isArray(v)))throw Error("Invalid Preview state");
                sessions.set(id,{paths,state,seen:new Map(),save:()=>{check();write(paths.state,state);}});
            }
            return {...sessions.get(id),cfg};
        }
        async function prefer(plans,rows) {
            const options=optionsForLibrary();
            const ids=new Set([...plans.values()].filter(p=>p.item.folders?.length===1).map(p=>p.item.folders[0]));
            for(const id of ids) {
                try {
                    await enroll(id,options);
                    const s=load(id);
                    if(!s)continue;
                    const child=await folder(id,s.state.child);
                    if(!child)continue;
                    const pics=await eagle.item.get({folders:[child]});
                    check();
                    const local=index([...new Map([...rows,...pics].map(i=>[i.id,i])).values()],id,child);
                    for(const [aid,plan] of plans) {
                        if(!single(plan.item,id))continue;
                        const match=local.get(aid);
                        const source=match?.pic || (match?.pair && single(match.pair,id)?match.pair:null);
                        plan.source=source;
                        plan.file=source?.filePath;
                    }
                } catch(e) {check();console.warn("Preview lookup",e.message);}
            }
        }
        async function written(item,file,bytes,result,kind=file?"paired":"generated") {
            const id=item.folders?.[0];
            if(!valid(id) || !single(item,id))return;
            check();
            const s=load(id);
            if(!s)return;
            scheduler.mark(id);
            const old=result || await current(await eagle.item.getById(item.id));
            if(!await equivalent(old,hash(bytes)))return;
            s.state.records[item.id]={hash:old.hash,file,kind};
            s.save();
        }
        async function scanOne(id,s) {
            const {cfg,state,paths,save,seen}=s;
            const guard=()=>{
                check();
                const latest=readConfig(key,id);
                if(paused() || latest?.action!==cfg.action)throw Error("Preview paused");
            };
            let child=await folder(id,state.child);
            if(child && !state.child){state.child=child;save();}
            scheduler.bind(id,child);
            const rows=await entries(id,child);
            const prior=new Set(cfg.prior);
            const plans=index(rows,id,child);
            // A save may have succeeded before the renderer exited. Recover
            // only a receipt for the original source and an unchanged cover.
            if(child)for(const p of rows) {
                const m=state.moves[p.id];
                if(!m?.token || m.done || m.to!==child || !single(p,child) || !clean(p) ||
                    m.file!==p.filePath || m.imageName!==p.name)continue;
                const plan=plans.get(m.archive);
                if(plan?.pic?.id!==p.id || plan.item.name!==m.archiveName ||
                    (await current(plan.item))?.hash!==m.hash ||
                    hash(await fs.promises.readFile(p.filePath))!==m.sourceHash)continue;
                guard();
                m.done=true;
                m.revision=p.modifiedAt;
                if(state.error?.aid===m.archive)delete state.error;
                save();
                grid.moved(id,p.id);
                grid.moved(child,p.id,true);
            }
            const verify=async(item,pic,where)=>{
                guard();
                await folder(id,child);
                const [a,p]=await Promise.all([item,pic].map(i=>eagle.item.getById(i.id)));
                guard();
                if(!a || !p || !single(a,id) || !single(p,where) || busy(a.id) ||
                    a.name!==item.name || p.name!==pic.name || p.filePath!==pic.filePath || p.modifiedAt!==pic.modifiedAt ||
                    a.filePath!==item.filePath || !archive(a) || !image(p))throw Error("Preview selection changed");
                return {a,p};
            };
            for(const [aid,{item,pair,pic,manual,original}] of plans) {
                check();
                if(paused())break;
                if(busy(aid)){scheduler.mark(id);continue;}
                const record=state.records[aid];
                const explicit=pair && cfg.existing?.[aid]===pair.id;
                // An interrupted import may already have a thumbnail but no write receipt.
                // Only consider new items in newly created folders, and verify pixels below.
                const recent=pair && !record && cfg.autoSince>0 &&
                    await newEntry(item,cfg.autoSince) && await newEntry(pair,cfg.autoSince);
                const moved=pair && state.moves[pair.id];
                const late=pair && !prior.has(pair.id) && record?.file===null &&
                    (!record.kind || record.kind==="generated") && !moved;
                const move=pair && !pic && single(pair,id) && clean(pair) &&
                    (!moved?.done || (explicit && moved.action!==cfg.action)) &&
                    (explicit || recent || late || (!prior.has(pair.id) && record?.file===pair.filePath));
                const source=pic || (move?pair:null);
                if(!source) {seen.delete(aid);continue;}
                // Removing a hand-made variant should not roll back to the untouched base image.
                if(!manual && record?.base===source.id && record.baseRevision===source.modifiedAt)continue;
                const signature=JSON.stringify([source.id,source.name,source.modifiedAt,source.size,source.filePath,
                    item.name,item.modifiedAt,child,move,explicit,cfg.action]);
                const last=seen.get(aid);
                if(signature===last?.signature && Date.now()<last.next)continue;
                try {
                    const stat=await fs.promises.stat(source.filePath);
                    const stamp=stat.size+"-"+stat.mtimeMs;
                    const remember=()=>seen.set(aid,{signature,stamp,next:Date.now()+30000});
                    if(signature===last?.signature && last.stamp===stamp){remember();continue;}
                    if(pic && record?.picture===pic.id && record.file===pic.filePath &&
                        record.stamp===stamp && record.revision===pic.modifiedAt && record.base=== (manual?original?.id:undefined)){
                        remember();continue;
                    }
                    const policy=history().read(key,aid);
                    if(policy.locked){seen.delete(aid);continue;}
                    let old=await current(item);
                    const owned=old && old.hash===(policy.managed || record?.hash);
                    if(record && old && !owned){remember();continue;}
                    if(!old && move)continue;
                    const bytes=await StudioCovers.encodeFile(source.filePath);
                    const digest=hash(bytes);
                    const same=await equivalent(old,digest);
                    if(old && !same && (!owned || (move && !late))){remember();continue;}
                    if(late && move && !same) {
                        if(!owned || policy.managed && policy.kind!=="generated"){remember();continue;}
                        const validate=async()=>{
                            const {p}=await verify(item,source,id);
                            const stat=await fs.promises.stat(p.filePath);
                            if(!clean(p) || stat.size+"-"+stat.mtimeMs!==stamp)throw Error("Source changed");
                        };
                        old=await history().commit({key,item,bytes,expected:old.hash,check:guard,validate,
                            kind:"paired",sourceId:source.id});
                        state.records[aid]={hash:old.hash,file:source.filePath,kind:"paired"};
                        save();
                    }
                    if(move) {
                        // Historical matches require explicit selection and identical normalized pixels.
                        if(!child) {
                            guard();
                            child=await folder(id,state.child);
                            if(!child) {
                                guard();
                                child=(await eagle.folder.createSubfolder(id,{name:"Preview"})).id;
                            }
                            if(!valid(child))throw Error("Missing Preview ID");
                            state.child=child;scheduler.bind(id,child);save();
                        }
                        await history().queued(key,aid,async()=>{
                            const sourceHash=hash(await fs.promises.readFile(source.filePath));
                            const {a,p}=await verify(item,source,id);
                            if(!clean(p) || (await current(a))?.hash!==old.hash)return;
                            const latest=await fs.promises.stat(p.filePath);
                            if(latest.size+"-"+latest.mtimeMs!==stamp || history().read(key,aid).locked)return;
                            const at=Date.now();
                            if(!state.batch || state.batch.action!==cfg.action || at-state.batch.at>30000 ||
                                !!explicit!==state.batch.explicit)
                                state.batch={id:crypto.randomUUID(),action:cfg.action};
                            state.batch.explicit=!!explicit;
                            state.batch.at=at;
                            const moveInfo={from:id,to:child,archive:aid,hash:old.hash,at,action:cfg.action,
                                batch:state.batch.id,token:crypto.randomUUID(),imageName:p.name,archiveName:a.name,
                                file:p.filePath,stamp,sourceHash};
                            state.moves[p.id]=moveInfo;
                            state.records[aid]={hash:old.hash,file:p.filePath,picture:p.id,stamp};
                            save();
                            // A single Eagle save replaces membership atomically; never delete an item.
                            guard();
                            p.folders=[child];
                            await p.save();
                            const moved=await eagle.item.getById(p.id);
                            if(!moved || !single(moved,child))throw Error("Preview move not confirmed");
                            moveInfo.revision=moved.modifiedAt;
                            moveInfo.done=true;
                            if(state.error?.aid===aid)delete state.error;
                            grid.moved(id,p.id);
                            grid.moved(child,p.id,true);
                            state.records[aid].revision=moved.modifiedAt;
                            save();
                        });
                    } else {
                        let result=old;
                        if(!same) {
                            const validate=async()=>{
                                const {a}=await verify(item,source,child);
                                const fresh=await current(a);
                                if(fresh?.hash!==old?.hash)throw Error("Cover changed");
                                const now=await fs.promises.stat(source.filePath);
                                if(now.size+"-"+now.mtimeMs!==stamp)throw Error("Source changed");
                                guard();
                            };
                            result=await history().commit({key,item,bytes,expected:old?.hash,check:guard,validate,kind:"preview",sourceId:source.id});
                        }
                        if(state.error?.aid===aid)delete state.error;
                        state.records[aid]={hash:result.hash,file:source.filePath,picture:source.id,stamp,revision:source.modifiedAt,
                            base:manual?original?.id:undefined,baseRevision:manual?original?.modifiedAt:undefined};
                        save();
                        remember();
                    }
                } catch(e) {
                    check();
                    if(paused())break;
                    report(aid,e);
                    state.error={aid,message:e.message};save();
                }
            }
            for(const aid of seen.keys())if(!plans.has(aid))seen.delete(aid);
        }
        async function run(items,incremental) {
            scheduler.observe(items);
            const options=optionsForLibrary();
            if(options.enabled && items.length) {
                const ids=new Set(items.filter(i=>!i.isDeleted && i.folders?.length===1).map(i=>i.folders[0]));
                const snapshot=items.map(i=>i.id).join(",");
                if(!ids.size && inventory!==snapshot && eagle.item?.get) {
                    const full=await eagle.item.get({ext:"sbsar"});
                    for(const i of full)if(!i.isDeleted && i.folders?.length===1)ids.add(i.folders[0]);
                    check();
                }
                for(const id of ids) {
                    try {await enroll(id,options);}
                    catch(e){check();console.warn("Preview folder",id,e.message);}
                }
                if(ids.size)inventory=snapshot;
            }
            if(!incremental || !configWatcher || !catalog || now()>=nextCatalog) {
                catalog=[];
                for(const file of fs.readdirSync(root(key))) {
                    if(!/^[a-z0-9_-]+\.json$/i.test(file))continue;
                    const id=file.slice(0,-5);
                    try {
                        const cfg=readConfig(key,id);
                        if(cfg)catalog.push({id,action:cfg.action});
                        else sessions.delete(id);
                    } catch(e){report(id,e);}
                }
                nextCatalog=now()+60000;
            }
            for(const id of scheduler.select(catalog,!incremental)) {
                check();
                if(paused())break;
                scheduler.begin(id);
                try {
                    const s=load(id);
                    if(!s)continue;
                    await scanOne(id,s);
                    if(paused())scheduler.mark(id);
                    scheduler.finish(id);
                } catch(e) {
                    check();
                    if(paused()){scheduler.mark(id);break;}
                    scheduler.finish(id,true);
                    report(id,e);
                    const s=sessions.get(id);
                    if(s && s.state.error?.message!==e.message) {
                        s.state.error={message:e.message};
                        try {s.save();} catch(error){check();report(id,error);}
                    }
                }
            }
        }
        function report(id,error) {
            if(typeof BridgeMaintenance!=="undefined")BridgeMaintenance.record(key,"folder",id,error);
            else console.warn("Preview",id,error.message);
        }
        const arrivals=new Set();
        function notify(id) {if(valid(id))arrivals.add(id);}
        async function changes() {
            if(!arrivals.size || !eagle.item?.get)return;
            const ids=[...arrivals].slice(0,200);
            for(const id of ids)arrivals.delete(id);
            const changed=await eagle.item.get({ids,fields:["id","folders","ext","isDeleted"]});
            check();
            const touched=new Set(changed.filter(i=>!i.isDeleted).flatMap(i=>i.folders||[]));
            for(const id of touched) {
                scheduler.mark(id);
                if(scheduler.known(id) || !eagle.folder?.getById)continue;
                const candidate=await eagle.folder.getById(id);
                check();
                if(candidate && isPreview(candidate) && valid(candidate.parent))scheduler.mark(candidate.parent);
            }
        }
        let requested;
        function scan(items=[],incremental=false) {
            requested={items,incremental:incremental && requested?.incremental!==false};
            if(!running)running=(async()=>{
                while(requested) {
                    const next=requested;requested=null;
                    try {await changes();}catch(e){check();report("events",e);}
                    await run(next.items,next.incremental);
                }
            })().catch(e=>{if(e.name!=="AbortError")report("scan",e);})
                .finally(()=>{running=null;grid.flush();});
            return running;
        }
        function retry() {
            invalidate();
            for(const cfg of catalog || [])scheduler.mark(cfg.id);
            for(const [id,s] of sessions){s.seen.clear();scheduler.mark(id);}
        }
        return {scan,notify,retry,observeConfig,hasWork:()=>scheduler.hasWork() || !!arrivals.size,prefer,written,locked:id=>!!history().read(key,id).locked};
    }
    return {create,configuration,discovery,files,read,readConfig,write,index,isPreview,root,current,equivalent,folder,candidates,lastBatch,undo};
})();
if(typeof module!=="undefined")module.exports=PreviewFolders;
