// Adapter for Adobe Substance 3D Integration Tools 3.1 on Windows.
// One private engine per open editor. Exports and standalone calls use isolated engines.
const IntegrationTools=(()=>{
    const fs=require("fs").promises,path=require("path"),net=require("net"),http=require("http");
    const {spawn}=require("child_process"),host="127.0.0.1";
    const t=(typeof SurfaceLocale==="undefined"?require("./locale"):SurfaceLocale).t;
    const {locate,install,detectProxy,downloadAndInstall,binary,url}=
        typeof EngineInstaller==="undefined"?require("./engine-installer"):EngineInstaller;
    function listen(server) {
        return new Promise((ok,fail)=>{
            server.once("error",fail);
            server.listen(0,host,()=>ok(server.address().port));
        });
    }
    function request(port,app,operation,data,signal) {
        const endpoint=operation===10?"Lwnd-CHcT-uJlw-YSw3":operation===30?"S4Aa-CHHa-IHib-bpY3":"m7ef-7gYN-zTGu-4D3w";
        const msg={endpoint,operation,type:operation===25?2:1,timer:Date.now()/1000,data:{app,...data}};
        return new Promise((ok,fail)=>{
            signal.throwIfAborted();
            const socket=net.createConnection({host,port,signal});
            let buf="";
            socket.setEncoding("utf8");
            socket.setTimeout(30000,()=>socket.destroy(new Error(t("studio.timeout"))));
            socket.once("error",fail);
            socket.once("connect",()=>socket.write(JSON.stringify(msg)));
            socket.once("close",()=>fail(new Error(t("studio.badOutput"))));
            socket.on("data",part=>{
                buf+=part;
                if (buf.length>16*1024*1024) return socket.destroy(new Error(t("studio.badOutput")));
                if (!buf.trimEnd().endsWith("}")) return;
                let res;
                try {res=JSON.parse(buf);} catch {return;}
                if (res.code!==0) fail(new Error(res.message || t("studio.badOutput")));
                else ok(res.data);
                socket.destroy();
            });
        });
    }
    async function connect(runtime,file,size,signal) {
        const ctl=new AbortController();
        const cancel=()=>ctl.abort(signal.reason);
        signal.throwIfAborted();
        signal.addEventListener("abort",cancel,{once:true});
        let child,callback,failed,timeout;
        const arm=()=>{
            clearTimeout(timeout);
            timeout=setTimeout(()=>ctl.abort(new Error(t("studio.timeout"))),size===512?120000:300000);
        };
        arm();
        const listener=http.createServer((req,res)=>{
            const len=Number(req.headers["content-length"]);
            if (req.method!=="POST" || !(len>0 && len<2e6)) {res.writeHead(400).end();return;}
            let body="";
            req.on("error",()=>res.destroy());
            req.setEncoding("utf8");
            req.on("data",part=>{body+=part;});
            req.on("end",()=>{
                res.writeHead(200,{"Connection":"close"}).end();
                try {callback?.(JSON.parse(body));} catch { /* unrelated local message */ }
            });
        });
        const reserve=net.createServer(socket=>socket.destroy());
        function cleanup() {
            clearTimeout(timeout);
            signal.removeEventListener("abort",cancel);
            listener.close();listener.closeAllConnections?.();
            if(reserve.listening) reserve.close();
            if(child?.pid && child.exitCode===null && !child.killed) child.kill();
        }
        const close=()=>ctl.abort();
        ctl.signal.addEventListener("abort",cleanup,{once:true});
        try {
            const app={pid:process.pid,key:"SBR",name:"Surface Bridge",host,port:await listen(listener)};
            ctl.signal.throwIfAborted();
            const port=await listen(reserve);
            if(ctl.signal.aborted) {reserve.close();ctl.signal.throwIfAborted();}
            await new Promise(resolve=>reserve.close(resolve));
            ctl.signal.throwIfAborted();
            child=spawn(runtime.exe,["-p="+port,"-e=CPU","-c=8","-mb=2048"],
                {cwd:path.dirname(runtime.exe),windowsHide:true,stdio:"ignore"});
            child.on("error",e=>{failed=e;ctl.abort(e);});
            child.on("exit",()=>ctl.abort(failed || new Error(t("studio.engineExit"))));
            const send=(op,data)=>request(port,app,op,data,ctl.signal);
            for(let attempt=0;;attempt++) {
                ctl.signal.throwIfAborted();
                try {await send(10,{}); break;}
                catch(e) {
                    if (!["ECONNREFUSED","ECONNRESET"].includes(e.code) || attempt>100) throw e;
                    await new Promise(resolve=>require("timers").setTimeout(resolve,60));
                }
            }
            const level=Math.log2(size);
            const loaded=await send(20,{substance:{name:"SB",file,"$outputsize":[level,level],normal_format:0}});
            if (!loaded?.uuid || !loaded.graphs?.length) throw new Error(t("studio.invalid"));
            async function bake(graph,dir,outputs) {
                const substance={uuid:loaded.uuid,graph_idx:graph.index};
                let abort;
                const done=new Promise((resolve,reject)=>{
                    abort=()=>reject(ctl.signal.reason);
                    callback=msg=>{
                        const data=msg.data;
                        if (msg.endpoint==="UNW4-UkJs-cxug-R2fK" && data?.substance?.uuid===loaded.uuid &&
                            data.substance.graph?.index===graph.index) {
                            const first=data.outputs?.find(o=>o.enabled && o.type==="image");
                            if(first?.path && path.relative(dir,path.dirname(first.path))!=="") return;
                            resolve(data.outputs);
                        }
                    };
                });
                try {
                    await send(25,{substance,render:{path:dir,outputs}});
                    ctl.signal.throwIfAborted();
                    ctl.signal.addEventListener("abort",abort,{once:true});
                    return await done;
                } finally {
                    callback=null;
                    ctl.signal.removeEventListener("abort",abort);
                }
            }
            const idle=()=>{
                clearTimeout(timeout);
                if(!ctl.signal.aborted) timeout=setTimeout(close,90000);
            };
            idle();
            return {loaded,close,signal:ctl.signal,async run(work) {
                ctl.signal.throwIfAborted();
                arm();
                try {return await work(loaded,send,bake);}
                catch(e) {
                    const reason=ctl.signal.aborted?ctl.signal.reason:e;
                    close();
                    throw reason;
                } finally {idle();}
            }};
        } catch(e) {
            const reason=ctl.signal.aborted?ctl.signal.reason:e;
            close();
            clearTimeout(timeout);
            throw reason;
        }
    }
    async function session(runtime,file,size,signal,work) {
        const engine=await connect(runtime,file,size,signal);
        try {return await engine.run(work);}
        finally {engine.close();}
    }
    const clean=v=>Number.isFinite(v)?Number(v.toPrecision(7)):v;
    const vector=v=>Array.isArray(v)?v.map(clean).join(","):String(clean(v));
    function describe(raw) {
        const graphs=raw.graphs.map(g=>{
            const inputs=g.inputs.map(f=>{
                const type=/^(integer|float)([1-4]?)$/i.exec(f.type);
                return {id:f.identifier,type:type?type[1].toUpperCase()+(type[2]||1):f.type,
                    label:f.identifier==="$randomseed"?"":f.label,initial:vector(f.value),tag:f.userTag,
                    widget:f.guiWidget?.toLowerCase(),min:clean(f.minValue),max:clean(f.maxValue),
                    group:f.guiGroup,step:clean(f.sliderStep),choices:(f.enumValues||[]).map(e=>[String(e.first),e.second])};
            });
            const outputs=g.outputs.filter(o=>o.type==="image").map(o=>({id:o.identifier,usage:o.defaultChannelUse}));
            const defaults=Object.create(null);
            for(const preset of g.presets || []) {
                if (!preset.embedded || preset.index===0) continue;
                const pairs=Object.create(null);
                for(const tag of preset.value.match(/<presetinput\b[^>]*>/gi)||[]) {
                    const id=/\bidentifier="([^"]+)"/.exec(tag)?.[1],value=/\bvalue="([^"]+)"/.exec(tag)?.[1];
                    if (id && value!=null) pairs[id]=value;
                }
                defaults[preset.label]=pairs;
            }
            return {url:g.packageUrl,label:g.label,inputs,outputs,defaults,presets:Object.keys(defaults)};
        });
        return graphs;
    }
    const inspect=(runtime,file,signal)=>session(runtime,file,512,signal,describe);
    async function openPreview(runtime,file,signal) {
        const lifetime=new AbortController();
        const close=()=>lifetime.abort();
        signal.throwIfAborted();
        signal.addEventListener("abort",close,{once:true});
        const open=()=>connect(runtime,file,512,lifetime.signal);
        let engine,graphs;
        try {
            engine=await open();
            graphs=describe(engine.loaded);
        } catch(e) {close();throw e;}
        finally {signal.removeEventListener("abort",close);}
        let tail=Promise.resolve(),state;
        // The engine mutates a graph in place. Never start another bake until the
        // previous callback has been consumed. Superseded waiting jobs do no work.
        function run(graph,preset,values,job,work) {
            const next=tail.then(async()=>{
                job.throwIfAborted();
                lifetime.signal.throwIfAborted();
                const reset=state && (graph.url!==state.url || preset!==state.preset ||
                    Object.keys(state.values).some(id=>!Object.hasOwn(values,id)));
                if(reset || engine.signal.aborted) {
                    engine.close();
                    state=null;
                    engine=await open();
                }
                job.throwIfAborted();
                const files=await engine.run((...args)=>work(...args,state));
                state={url:graph.url,preset,values:{...values}};
                job.throwIfAborted();
                return files;
            });
            tail=next.catch(()=>{});
            return next;
        }
        return {graphs,run,close};
    }
    async function render(asset,graph,preset,values,size,dir,signal) {
        const work=async (archive,send,bake,previous)=>{
            const g=archive.graphs.find(item=>item.packageUrl===graph.url);
            if(!g) throw new Error(t("studio.invalid"));
            const substance={uuid:archive.uuid,graph_idx:g.index};
            if (preset && !previous) {
                const selected=g.presets.find(p=>p.embedded && p.label===preset);
                if (!selected) throw new Error(t("studio.invalid"));
                await send(30,{substance,preset:{value:selected.value}});
            }
            const params={...values};
            if (!previous && g.inputs.some(f=>f.identifier==="$outputsize")) params.$outputsize=[Math.log2(size),Math.log2(size)];
            for (const identifier of Object.keys(params).sort()) {
                if(previous && previous.values[identifier]===params[identifier]) continue;
                const input=g.inputs.find(f=>f.identifier===identifier);
                if(!input) throw new Error(t("studio.invalid"));
                const numbers=String(params[identifier]).split(",").map(Number);
                const value=numbers.length===1?numbers[0]:numbers;
                await send(24,{substance,input:{id:input.id,type:input.type,identifier,value}});
            }
            const outputs=graph.outputs.map(o=>({identifier:o.id,enabled:true,format:"PNG",bitdepth:"8"}));
            if(!outputs.length || outputs.some(o=>!/^[\w.$-]+$/.test(o.identifier))) throw new Error(t("studio.badOutput"));
            const response=await bake(g,dir,outputs);
            const files=[], seen=new Set();
            for(const out of response || []) {
                if(!out.enabled || out.type!=="image") continue;
                const id=out.identifier,info=graph.outputs.find(o=>o.id===id);
                const source=path.resolve(out.path);
                if (!info || seen.has(id.toLowerCase()) || path.relative(dir,path.dirname(source))!=="" ||
                    !/\.png$/i.test(source) || !(await fs.lstat(source)).isFile())
                    throw new Error(t("studio.badOutput"));
                seen.add(id.toLowerCase());
                const name=id+".png";
                await fs.rename(source,path.join(dir,name));
                files.push({id,name,usages:[out.usage || info.usage]});
            }
            if(!files.length) throw new Error(t("studio.badOutput"));
            return files;
        };
        if(size===512 && asset.preview) return asset.preview.run(graph,preset,values,signal,work);
        return session(asset.runtime,asset.file,size,signal,work);
    }
    return {locate,install,detectProxy,downloadAndInstall,inspect,openPreview,describe,render,binary,url};
})();
if (typeof module!=="undefined") module.exports=IntegrationTools;
