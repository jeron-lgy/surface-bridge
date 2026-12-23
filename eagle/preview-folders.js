// Discover newly imported material folders. Only Eagle writes to the asset library.
const PreviewFolders=(()=>{
    const fs=require("fs"),path=require("path"),crypto=require("crypto");
    const history=()=>typeof CoverHistory==="undefined"?require("./cover-history"):CoverHistory;
    const hash=data=>crypto.createHash("sha256").update(data).digest("hex");
    const image=i=>/^(png|jpe?g|webp)$/i.test(i.ext);
    const archive=i=>/^sbsar$/i.test(i.ext);
    const name=i=>i.name.replace(new RegExp("\\."+i.ext+"$","i"),"").toLowerCase();
    const isPreview=f=>f.name.trim().toLowerCase()==="preview";
    const direct=(i,id)=>!i.isDeleted && i.folders?.includes(id);
    const single=(i,id)=>direct(i,id) && i.folders.length===1;
    const clean=i=>!i.tags?.length && !i.comments?.length && !i.annotation && !i.star && !i.rating;
    const valid=id=>typeof id==="string" && /^[a-z0-9_-]+$/i.test(id);
    function root(key) {
        if(!valid(key))throw Error("Invalid library");
        return path.join(process.env.LOCALAPPDATA,"EagleMaterialBridgeV2","PreviewFolders",key);
    }
    function files(key,id) {
        if(!valid(id))throw Error("Invalid folder");
        const base=path.join(root(key),id);
        return {config:base+".json",state:base+".state.json",undo:base+".undo.json"};
    }
    function read(file,fallback) {
        try {return JSON.parse(fs.readFileSync(file,"utf8"));}
        catch(e) {if(e.code==="ENOENT")return fallback;throw e;}
    }
    function write(file,data) {
        fs.mkdirSync(path.dirname(file),{recursive:true});
        const tmp=file+"."+crypto.randomUUID();
        try {
            fs.writeFileSync(tmp,JSON.stringify(data),{flag:"wx"});
            fs.renameSync(tmp,file);
        } finally {if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    }
    // Keep a per-library import boundary across restarts. Never adopt a folder by name.
    function discovery(key,enabled,since=Date.now()) {
        const file=path.join(root(key),"auto.settings.json");
        if(enabled===undefined) {
            const saved=read(file,null);
            if(saved)return saved;
        }
        const next={enabled:enabled!==false,since};
        write(file,next);
        return next;
    }
    function configuration(key,id,rows,organize) {
        const local=rows.filter(i=>direct(i,id));
        const cfg={id,enabled:true,action:crypto.randomUUID(),prior:local.filter(image).map(i=>i.id),existing:{}};
        if(organize)for(const {item,pair} of index(local,id).values()) {
            if(pair && single(pair,id) && clean(pair))cfg.existing[item.id]=pair.id;
        }
        return cfg;
    }
    function index(rows,id,child) {
        const groups=new Map(),result=new Map();
        for(const i of rows) {
            if(!direct(i,id) && !(child && direct(i,child)))continue;
            if(!image(i) && !archive(i))continue;
            const key=name(i);
            if(!key)continue;
            if(!groups.has(key))groups.set(key,{materials:[],local:[],pics:[]});
            const g=groups.get(key);
            if(archive(i)) {if(direct(i,id))g.materials.push(i);}
            else if(child && direct(i,child))g.pics.push(i);
            else g.local.push(i);
        }
        for(const [key,g] of groups) {
            if(g.materials.length!==1 || !single(g.materials[0],id))continue;
            const manual=groups.get(key+"_cover"),item=g.materials[0];
            if(manual?.pics.length && manual.materials.length)continue;
            if(key.endsWith("_cover") && groups.get(key.slice(0,-6))?.materials.length)continue;
            const pics=manual?.pics.length?manual.pics:g.pics;
            if(pics.length>1 || (pics.length && !single(pics[0],child)))continue;
            const pair=g.local.length===1 && !g.pics.length?g.local[0]:null;
            result.set(item.id,{item,pair,pic:pics[0],manual:!!manual?.pics.length,original:g.pics[0]});
        }
        return result;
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
    async function current(item) {
        const file=await StudioCovers.thumbnail(item);
        if(!file)return null;
        const bytes=await fs.promises.readFile(file);
        return {file,bytes,hash:hash(bytes)};
    }
    // Eagle and Chromium may encode the same pixels into different PNG streams.
    async function equivalent(old,digest) {
        return !!old && (old.hash===digest || hash(await StudioCovers.encodeFile(old.file))===digest);
    }
    async function newEntry(item,since) {
        if(Number(item.importedAt)>=since)return true;
        // Some imports preserve dates from the source disk. Only accept a newly created
        // Eagle item directory, never the source image's modification time.
        const dir=path.dirname(item.filePath);
        if(path.basename(dir)!==item.id+".info")return false;
        return (await fs.promises.stat(dir).catch(()=>null))?.birthtimeMs>=since;
    }
    // Undo has a separate journal so a settings window never overwrites the
    // active watcher's in-memory move/cover records. Old receipts lack identity
    // data and cannot safely be reversed.
    function lastBatch(key,id) {
        const paths=files(key,id),state=read(paths.state,{});
        const list=Object.entries(state.moves || {}).filter(([,m])=>m.done && m.from===id && m.to===state.child);
        const latest=list.sort((a,b)=>b[1].at-a[1].at)[0]?.[1];
        if(!latest?.batch || !latest.token)return null;
        const journal=read(paths.undo,{});
        const rows=list.filter(([pid,m])=>m.batch===latest.batch && journal[pid]!==m.token);
        if(!rows.length)return null;
        return {child:state.child,rows,signature:hash(JSON.stringify(rows.map(([pid,m])=>[pid,m.token])))};
    }
    async function undo(key,id,signature,check,grid) {
        return history().exclusive(key,"undo:"+id,async()=>{
            const paths=files(key,id),batch=lastBatch(key,id),journal=read(paths.undo,{});
            const stale=()=>Error(SurfaceLocale.t("auto.changed"));
            if(!batch || batch.signature!==signature)throw stale();
            const {child,rows}=batch;
            let restored=0,skipped=0,failed=0;
            try {
                for(const [pid,m] of rows) {
                    check();
                    if(await folder(id,child)!==child)throw stale();
                    try {
                        const [p,a]=await Promise.all([pid,m.archive].map(i=>eagle.item.getById(i)));
                        if(!p || !a || !single(p,child) || !single(a,id) || !image(p) || !archive(a) ||
                            !clean(p) || p.name!==m.imageName || a.name!==m.archiveName || p.filePath!==m.file ||
                            p.modifiedAt!==m.revision || history().read(key,a.id).locked ||
                            (await current(a))?.hash!==m.hash) {skipped++;continue;}
                        const stat=await fs.promises.stat(p.filePath);
                        if(stat.size+"-"+stat.mtimeMs!==m.stamp ||
                            hash(await fs.promises.readFile(p.filePath))!==m.sourceHash) {skipped++;continue;}
                        const latest=read(paths.state,{}).moves?.[pid];
                        if(latest?.token!==m.token || !latest.done) {skipped++;continue;}
                        const fresh=await eagle.item.getById(pid);
                        if(!fresh || !single(fresh,child) || !clean(fresh) || fresh.name!==m.imageName ||
                            fresh.modifiedAt!==m.revision || fresh.filePath!==m.file || history().read(key,a.id).locked) {
                            skipped++;continue;
                        }
                        check();
                        fresh.folders=[id];
                        await fresh.save();
                        const updated=await eagle.item.getById(pid);
                        if(!updated || !single(updated,id))throw stale();
                        grid?.moved(id,pid,true);
                        grid?.moved(child,pid);
                        journal[pid]=m.token;
                        write(paths.undo,journal);
                        restored++;
                    } catch(e){check();failed++;}
                }
            } finally {grid?.flush();}
            return {restored,skipped,failed};
        });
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
    function create(key,check,busy,paused,pluginPath) {
        const sessions=new Map(),examined=new Set();
        const grid=(typeof EagleGrid!=="undefined"?EagleGrid:require("./grid")).refresh(check,paused,{pluginPath});
        discovery(key);
        let running=null,inventory="";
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
            }
            examined.add(id);
        }
        function load(id) {
            const paths=files(key,id),cfg=read(paths.config,null);
            if(!cfg?.enabled || cfg.id!==id)return;
            if(!sessions.has(id)) {
                const state=read(paths.state,{records:{},moves:{}});
                sessions.set(id,{paths,state,seen:new Map(),save:()=>{check();write(paths.state,state);}});
            }
            return {...sessions.get(id),cfg};
        }
        async function prefer(plans,rows) {
            const options=discovery(key);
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
                    for(const [aid,{pic}] of index([...new Map([...rows,...pics].map(i=>[i.id,i])).values()],id,child)) {
                        if(pic && plans.has(aid))plans.get(aid).file=pic.filePath;
                    }
                } catch(e) {check();console.warn("Preview lookup",e.message);}
            }
        }
        async function written(item,file,bytes) {
            const id=item.folders?.[0];
            if(!valid(id) || !single(item,id))return;
            check();
            const s=load(id);
            if(!s)return;
            const old=await current(await eagle.item.getById(item.id));
            if(!await equivalent(old,hash(bytes)))return;
            s.state.records[item.id]={hash:old.hash,file};
            s.save();
        }
        async function scanOne(id,s) {
            const {cfg,state,paths,save,seen}=s;
            const guard=()=>{
                check();
                const latest=read(paths.config,null);
                if(paused() || !latest?.enabled || latest.action!==cfg.action)throw Error("Preview paused");
            };
            let child=await folder(id,state.child);
            if(child && !state.child){state.child=child;save();}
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
                    a.name!==item.name || p.name!==pic.name || p.filePath!==pic.filePath ||
                    a.filePath!==item.filePath || !archive(a) || !image(p))throw Error("Preview selection changed");
                return {a,p};
            };
            for(const [aid,{item,pair,pic,manual,original}] of plans) {
                check();
                if(paused())break;
                if(busy(aid))continue;
                const record=state.records[aid];
                const explicit=pair && cfg.existing?.[aid]===pair.id;
                // An interrupted import may already have a thumbnail but no write receipt.
                // Only consider new items in newly created folders, and verify pixels below.
                const recent=pair && !record && cfg.autoSince>0 &&
                    await newEntry(item,cfg.autoSince) && await newEntry(pair,cfg.autoSince);
                const moved=pair && state.moves[pair.id];
                const move=pair && !pic && single(pair,id) && clean(pair) &&
                    (!moved?.done || (explicit && moved.action!==cfg.action)) &&
                    (explicit || recent || (!prior.has(pair.id) && record?.file===pair.filePath));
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
                    const old=await current(item);
                    const owned=old && old.hash===(policy.managed || record?.hash);
                    if(record && old && !owned){remember();continue;}
                    if(!old && move)continue;
                    const bytes=await StudioCovers.encodeFile(source.filePath);
                    const digest=hash(bytes);
                    const same=await equivalent(old,digest);
                    if(old && !same && (!owned || move)){remember();continue;}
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
                            state.child=child;save();
                        }
                        const {a,p}=await verify(item,source,id);
                        if(!clean(p) || (await current(a))?.hash!==old.hash)continue;
                        const latest=await fs.promises.stat(p.filePath);
                        if(latest.size+"-"+latest.mtimeMs!==stamp || history().read(key,aid).locked)continue;
                        const sourceHash=hash(await fs.promises.readFile(p.filePath));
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
                            result=await history().commit({key,item,bytes,expected:old?.hash,check:guard,validate});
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
                    console.warn("Preview",aid,e.message);
                    state.error={aid,message:e.message};save();
                }
            }
            for(const aid of seen.keys())if(!plans.has(aid))seen.delete(aid);
        }
        async function run(items) {
            const options=discovery(key);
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
            for(const file of fs.readdirSync(root(key))) {
                if(!/^[a-z0-9_-]+\.json$/i.test(file))continue;
                check();
                const id=file.slice(0,-5);
                const s=load(id);
                if(!s)continue;
                try {await scanOne(id,s);}
                catch(e){check();if(!paused() && s.state.error?.message!==e.message){
                    s.state.error={message:e.message};s.save();
                }}
            }
        }
        function scan(items=[]) {
            if(!running)running=run(items).catch(e=>{if(e.name!=="AbortError")console.warn("Preview",e.message);})
                .finally(()=>{running=null;grid.flush();});
            return running;
        }
        return {scan,prefer,written,locked:id=>!!history().read(key,id).locked};
    }
    return {create,configuration,discovery,files,read,write,index,isPreview,root,current,equivalent,folder,candidates,lastBatch,undo};
})();
if(typeof module!=="undefined")module.exports=PreviewFolders;
