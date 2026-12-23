// Directory events only wake the service. Eagle's Item API owns selection and all writes.
const AutoCovers=(()=>{
    const interval=3000, settle=3500, batchSize=12, workers=3;
    function watchLibrary(signal,wake) {
        const root=eagle.library?.path;
        if(!root || !require("path").isAbsolute(root))return;
        // Non-recursive. Never traverse .info directories, even on a network drive.
        try {
            const dir=require("path").join(root,"images");
            const watcher=require("fs").watch(dir,{persistent:false},(event,file)=>{
                if(event==="rename" && (!file || /\.info$/i.test(file)))wake(file?.replace(/\.info$/i,""));
            });
            watcher.on("error",()=>watcher.close());
            signal.addEventListener("abort",()=>watcher.close(),{once:true});
        } catch { /* A network share may only support the periodic API query. */ }
    }
    // Eagle can load more than one renderer for the same plugin. The OS releases
    // the local pipe even after a crash. No data is accepted over it.
    async function claim(key,signal) {
        const net=require("net");
        const hash=require("crypto").createHash("sha256").update(key).digest("hex");
        const address=process.platform==="win32"?"\\\\.\\pipe\\SurfaceBridge-Covers-"+hash:
            require("path").join(require("os").tmpdir(),"sb-covers-"+hash.slice(0,24));
        return new Promise((resolve,reject)=>{
            const server=net.createServer(socket=>socket.destroy());
            server.once("error",e=>e.code==="EADDRINUSE"?resolve(false):reject(e));
            server.listen(address,()=>{
                if(signal.aborted){server.close();resolve(false);return;}
                signal.addEventListener("abort",()=>server.close(),{once:true});
                server.unref();
                resolve(true);
            });
        });
    }
    function discover(state,items,now) {
        const known=new Set(state.ids),next=[],jobs=new Map(state.jobs.map(j=>[j.id,j]));
        for(const item of items) {
            if(!item.id || item.isDeleted || (item.ext && item.ext.toLowerCase()!=="sbsar"))continue;
            next.push(item.id);
            if(known.has(item.id) || jobs.has(item.id))continue;
            // First inventory is a baseline, including when Eagle is still opening the library.
            const imported=Number(item.importedAt);
            if(imported>0 ? imported<state.since : !state.ready)continue;
            jobs.set(item.id,{id:item.id,due:now,renderAfter:now+settle,attempts:0});
        }
        state.ready=true;
        state.ids=next;
        state.jobs=[...jobs.values()];
    }
    async function prepare(ids,check,preview) {
        // Hydrate only the new items. Reuse a single normalized name index per folder batch.
        const items=[];
        for(let i=0;i<ids.length;i+=200) {
            check();
            items.push(...await eagle.item.get({ids:ids.slice(i,i+200)}));
        }
        check();
        const rows=await StudioCovers.siblings(items);
        if(items.some(item=>item.folders?.length===0))rows.push(...await eagle.item.get({isUnfiled:true}));
        check();
        const matcher=typeof CoverMatcher==="undefined"?require("./cover-matcher"):CoverMatcher;
        const plans=matcher.automatic(items,rows);
        await preview?.prefer(plans,rows);
        return plans;
    }
    async function encode(file) {
        if(!file)return null;
        try {return await StudioCovers.encodeFile(file);} catch {return null;}
    }
    async function make(id,plugin,signal,check,plan,preview,key) {
        check();
        const item=plan?.item || await eagle.item.getById(id);
        if(!item)throw Error(SurfaceLocale.t("covers.unavailableItem"));
        if(!MaterialPlan.isArchive(item) || preview?.locked?.(id) || await StudioCovers.thumbnail(item))return;
        const fs=require("fs").promises;
        const history=typeof CoverHistory==="undefined"?require("./cover-history"):CoverHistory;
        async function publish(candidate,bytes,kind) {
            const source=candidate?.source;
            const validate=async()=>{
                if(!source)return;
                const fresh=await eagle.item.getById(source.id);
                if(!fresh || fresh.isDeleted || fresh.filePath!==source.filePath || fresh.name!==source.name ||
                    fresh.modifiedAt!==source.modifiedAt || JSON.stringify(fresh.folders)!==JSON.stringify(source.folders))
                    throw Error(SurfaceLocale.t("covers.protected"));
            };
            const result=await history.commit({key,item,bytes,check,validate,kind,sourceId:source?.id});
            await preview?.written(item,candidate?.file || null,bytes,result,kind);
        }
        if(plan?.file) {
            const bytes=await encode(plan.file);
            if(!bytes)return "render";
            return publish(plan,bytes,"paired");
        }
        const stamp=async()=>{const stat=await fs.stat(item.filePath);return [stat.size,stat.mtimeMs].join("-");};
        const before=await stamp();
        let file,error;
        try {
            await MaterialEditor.loadViewer();
            check();
            file=await StudioCovers.generate(item,plugin,"sphere",signal);
        } catch(e) {
            check();
            error=e;
            file=await StudioCovers.embedded(item,plugin).catch(()=>null);
        }
        // Prefer a PNG that arrived during rendering, including when the engine failed.
        check();
        const late=(await prepare([id],check,preview)).get(id);
        const bytes=await encode(late?.file);
        if(!bytes && !file)throw error;
        if(before!==await stamp())throw Error(SurfaceLocale.t("covers.protected"));
        check();
        await publish(bytes?late:null,bytes || await StudioCovers.encodeFile(file),bytes?"paired":"generated");
    }
    function create({storage,library,plugin,getItems,work=make,lookup=prepare,watch,status,preview,
                     paused=()=>false,now=Date.now,acquire=claim}) {
        const {setTimeout,clearTimeout}=require("timers");
        const enabledKey="surfaceBridge.autoCovers";
        let timer,session,running=false,closed=false;
        function enabled(){return storage.getItem(enabledKey)!=="false";}
        function cancel() {
            clearTimeout(timer);
            session?.controller.abort();session=null;
        }
        function schedule(delay) {
            clearTimeout(timer);
            if(!closed && enabled())timer=setTimeout(tick,delay);
        }
        function reset() {
            cancel();
            if(!enabled()) {status("off");return;}
            schedule(0);
        }
        function setEnabled(on) {
            storage.setItem(enabledKey,String(on));
            storage.setItem(enabledKey+".start",String(now()));
            reset();
        }
        function connect(key,controller) {
            const name=enabledKey+"."+key;
            const start=Number(storage.getItem(enabledKey+".start"))||0;
            let state;
            try {state=JSON.parse(storage.getItem(name));} catch { /* rebuild inventory */ }
            if(!state || !Array.isArray(state.ids) || !Array.isArray(state.jobs) || !(state.since>=start))
                state={since:now(),ids:[],jobs:[],ready:false};
            function check(){
                controller.signal.throwIfAborted();
                if(key!==library() || !enabled())throw Error("Library changed");
            }
            function save() {
                check();
                const data=JSON.stringify(state);
                if(storage.getItem(name)!==data)storage.setItem(name,data);
            }
            const s={state,controller,save,check,key,nextScan:0,names:new Map(),
                plans:new Map(),active:null,burstUntil:0,probeAt:0};
            s.preview=preview?.(key,check,id=>s.state.jobs.some(j=>j.id===id),paused);
            s.preview?.observeConfig?.(controller.signal);
            watch?.(controller.signal,id=>{
                s.preview?.notify?.(id);
                s.idle=0;
                if(controller.signal.aborted)return;
                const time=now();
                // Coalesce a burst without continually postponing the first lookup.
                const first=time>=s.burstUntil;
                s.burstUntil=time+4000;
                if(first) {
                    s.nextScan=Math.min(s.nextScan,time+180);
                    if(!running)schedule(180);
                }
            });
            if(typeof BridgeMaintenance!=="undefined")
                BridgeMaintenance.trim(check).catch(e=>BridgeMaintenance.record(key,"cache","startup",e));
            return s;
        }
        function waiting(s) {
            const jobs=s.state.jobs;
            if(!jobs.length && s.failure)return status("failed",{message:s.failure});
            if(s.active)return status("working",{name:s.names.get(s.active.id)||s.active.id,n:jobs.length});
            status(jobs.some(j=>j.missing)?"missing":jobs.length?"waiting":"idle",
                {n:jobs.length,count:s.state.ids.length});
        }
        async function processJob(s,job,plan) {
            const {state,check}=s;
            try {
                const result=await work(job.id,plugin,s.controller.signal,check,plan,s.preview,s.key);
                check();
                if(result==="render") {
                    job.render=true;
                    job.due=Math.max(now(),job.renderAfter||0);
                    job.badImage=true;
                } else {
                    state.jobs=state.jobs.filter(j=>j!==job);
                    if(state.failed?.includes(job.id))state.failed=state.failed.filter(id=>id!==job.id);
                }
            } catch(e) {
                check();
                job.missing=e.code==="SB_ENGINE_MISSING";
                job.attempts++;
                if(!job.missing && job.attempts>=4) {
                    state.jobs=state.jobs.filter(j=>j!==job);
                    if(typeof BridgeMaintenance!=="undefined")BridgeMaintenance.record(s.key,"cover",job.id,e);
                    state.failed=[...new Set([...(state.failed||[]),job.id])].slice(-500);
                    s.failure=(s.names.get(job.id)||job.id)+" · "+e.message;
                } else job.due=now()+(job.missing?60000:5000*2**job.attempts);
            } finally {s.plans.delete(job.id);}
        }
        function render(s,job) {
            s.active=job;
            waiting(s);
            // A slow 4K bake must not hold the import detector or block later PNG batches.
            processJob(s,job).then(()=>s.save()).catch(e=>{
                if(session===s)status("failed",{message:e.message});
            }).finally(()=>{
                s.active=null;
                if(session===s) {
                    waiting(s);
                    if(!running)schedule(0);
                }
            });
        }
        async function batch(s) {
            const {state,check,save}=s;
            const time=now();
            const pending=state.jobs.filter(j=>j!==s.active && j.due<=time);
            const refresh=time>=s.probeAt;
            const unchecked=pending.filter(j=>!j.badImage && !s.plans.has(j.id) &&
                (!j.render || j.recheck || refresh));
            if(unchecked.length) {
                const plans=await lookup(unchecked.map(j=>j.id),check,s.preview);
                check();
                for(const job of unchecked) {
                    const plan=plans.get(job.id);
                    if(plan?.file)s.plans.set(job.id,plan);
                    else {
                        job.recheck=job.renderAfter>time;
                        job.render=true;
                        job.due=Math.max(job.due,job.renderAfter||0);
                    }
                }
                // Refresh once after the companion grace period and during long render queues.
                s.probeAt=time+15000;
                save();
            }
            const fast=pending.filter(j=>s.plans.has(j.id)).slice(0,batchSize);
            if(fast.length) {
                const count=fast.length;
                await Promise.all(Array.from({length:Math.min(workers,count)},async()=>{
                    while(fast.length && !paused()) {
                        check();
                        const job=fast.shift();
                        await processJob(s,job,s.plans.get(job.id));
                    }
                }));
                check();
                save();
                return;
            }
            if(!s.active && !paused()) {
                const job=pending.find(j=>j.render && j.due<=now());
                if(job)render(s,job);
            }
        }
        async function tick() {
            if(closed || running)return;
            if(!enabled()){cancel();status("off");return;}
            running=true;
            let delay=interval;
            try {
                const key=library();
                if(!key)return;
                if(session?.key!==key) {
                    cancel();
                    const controller=new AbortController();
                    if(!await acquire(key,controller.signal)) {
                        status("standby");delay=interval;return;
                    }
                    if(closed || !enabled() || key!==library()){controller.abort();return;}
                    try {session=connect(key,controller);}
                    catch(e) {controller.abort();throw e;}
                }
                const s=session,{state,check,save}=s;
                if(now()>=s.nextScan) {
                    const items=await getItems();
                    check();
                    discover(state,items,now());
                    s.names=new Map(items.map(i=>[i.id,i.name]));
                    if(!paused())s.preview?.scan(items,true);
                    const active=state.jobs.length || s.preview?.hasWork?.() || now()<s.burstUntil;
                    s.idle=active?0:(s.idle||0)+1;
                    s.nextScan=now()+(now()<s.burstUntil?750:watch && s.idle>4?10000:interval);
                    save();
                }
                if(state.jobs.length && !paused())await batch(s);
                check();
                waiting(s);
                delay=Math.max(20,s.nextScan-now());
                for(const job of state.jobs) {
                    if(job===s.active)continue;
                    if(job.due>now())delay=Math.min(delay,job.due-now());
                    else if(paused())delay=Math.min(delay,750);
                    else if(!job.render || !s.active || s.plans.has(job.id))delay=20;
                }
            } catch(e) {
                if(e.name!=="AbortError")status("failed",{message:e.message});
            } finally {
                running=false;
                schedule(delay);
            }
        }
        function retry() {
            const s=session;
            if(!s)return 0;
            s.check();
            const known=new Set(s.state.ids),queued=new Set(s.state.jobs.map(j=>j.id));
            const ids=(s.state.failed||[]).filter(id=>known.has(id) && !queued.has(id));
            for(const id of ids)s.state.jobs.push({id,attempts:0,due:now(),renderAfter:now()});
            s.state.failed=[];s.failure=null;
            for(const job of s.state.jobs)if(job.missing)job.due=now();
            s.preview?.retry?.();s.nextScan=0;s.save();schedule(0);
            return ids.length;
        }
        return {enabled,setEnabled,reset,tick,retry,stop(){closed=true;cancel();}};
    }
    return {create,claim,discover,watchLibrary};
})();
if(typeof module!=="undefined")module.exports=AutoCovers;
