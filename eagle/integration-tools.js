// Adapter for Adobe Substance 3D Integration Tools 3.1 on Windows.
// One private engine per open editor. Exports and standalone calls use isolated engines.
const IntegrationTools=(()=>{
    const fs=require("fs").promises, path=require("path"),net=require("net"),http=require("http");
    const {spawn,execFile}=require("child_process"), crypto=require("crypto");
    const t=(typeof SurfaceLocale==="undefined"?require("./locale"):SurfaceLocale).t;
    const host="127.0.0.1", binary="substance_remote_engine.exe";
    const zipHash="fcfb4776a3749ebb9caef13d28a2cbaee0c7b645f3fc40b99020bffdf2e50882";
    // Hash the complete set of binaries in the signed vendor build, including the CPU renderer.
    const components=["FreeImage.dll","Qt5Core.dll","Qt5Gui.dll","Qt5Network.dll",
        "engines/substance_d3d11_blend.dll","engines/substance_ogl3_blend.dll",
        "engines/substance_sse2_blend.dll","engines/substance_vk_blend.dll","jsoncpp.dll",
        "libcrypto-1_1-x64.dll","libssl-1_1-x64.dll","substance_connector.dll","substance_linker.dll",
        binary,"substance_sse2_blend.dll"];
    const runtimeHash="8da949cbbb5a3b1c91480f5b94b47f502bfaadbe292c46d0d773420293b9a8fc";
    const url="https://download.adobe.com/pub/adobe/Substance/AdobeSubstance3DExtensibility/win/3.1.0/IntegrationTools/Substance3DIntegrationTools-3.1.0-Windows.zip";
    const folder=()=>path.join(process.env.LOCALAPPDATA,"EagleMaterialBridgeV2","IntegrationTools","3.1.0");
    const digest=data=>crypto.createHash("sha256").update(data).digest("hex");
    async function intact(dir) {
        const h=crypto.createHash("sha256");
        try {
            for(const name of components) h.update(name).update(await fs.readFile(path.join(dir,name)));
            return h.digest("hex")===runtimeHash;
        } catch {return false;}
    }
    async function locate(custom) {
        const paths=custom ? [custom] : [
            process.env.LOCALAPPDATA && path.join(folder(),binary),
            process.env.APPDATA && path.join(process.env.APPDATA,"Adobe","Substance3DIntegrationTools",binary)
        ].filter(Boolean);
        for(const file of paths) {
            if (!path.isAbsolute(file) || path.basename(file).toLowerCase()!==binary || !(await fs.stat(file).catch(()=>null))?.isFile()) continue;
            if (!await intact(path.dirname(file))) {if(custom) throw new Error(t("studio.wrongTools"));continue;}
            return {exe:file,kind:"integration",version:"Integration Tools 3.1.0 CPU",label:"Adobe Integration Tools 3.1"};
        }
        return null;
    }
    const zipSize=12993832;
    async function install(zipFile) {
        if (!zipFile || (await fs.stat(zipFile)).size!==zipSize) throw new Error(t("studio.wrongTools"));
        return installBytes(await fs.readFile(zipFile));
    }
    function proxyFromEnv(env) {
        const target=new URL(url);
        const skip=env.no_proxy || env.NO_PROXY || "";
        for(const entry of skip.toLowerCase().split(/[,\s]+/)) {
            const domain=entry.replace(/^\*?\./,"").replace(/:443$/,"");
            if(domain==="*" || target.hostname===domain || target.hostname.endsWith("."+domain)) return "";
        }
        return env.https_proxy || env.HTTPS_PROXY || env.all_proxy || env.ALL_PROXY ||
            env.http_proxy || env.HTTP_PROXY || undefined;
    }
    async function detectProxy(signal,env=process.env) {
        signal.throwIfAborted();
        let value=proxyFromEnv(env);
        const system=value===undefined;
        if (system) {
            // Ask Windows about this specific destination, including bypass rules and PAC.
            // No proxy settings, credentials or material paths enter the command line.
            const shell=path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
            const cmd="$ErrorActionPreference='Stop'; $uri=[Uri]'"+url+"'; "+
                "$route=[Net.WebRequest]::GetSystemWebProxy().GetProxy($uri); "+
                "if($route -and $route -ne $uri){[Console]::Write($route.AbsoluteUri)}";
            const result=await require("util").promisify(execFile)(shell,
                ["-NoProfile","-NonInteractive","-Command",cmd],{windowsHide:true,timeout:20000,signal});
            value=result.stdout.trim();
        }
        if(!value) return {route:"direct"};
        let proxy;
        try {proxy=new URL(value.includes("://")?value:"http://"+value);}
        catch {throw new Error(t("studio.badProxy"));}
        if(!["http:","https:","socks4:","socks4a:","socks5:","socks5h:"].includes(proxy.protocol) ||
            !proxy.hostname || proxy.search || proxy.hash || !["","/"].includes(proxy.pathname))
            throw new Error(t("studio.badProxy"));
        return {route:system?"system":"environment",proxy:proxy.href};
    }
    async function* proxyDownload(proxy,signal) {
        const curl=path.join(process.env.SystemRoot,"System32","curl.exe");
        const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(https?|all|no)_proxy$/i.test(k)));
        env.https_proxy=proxy;
        // curl reads the proxy from the child environment. Disable curlrc and redirects.
        const job=spawn(curl,["--disable","--silent","--fail","--proto","=https",
            "--connect-timeout","30","--speed-limit","1","--speed-time","60",
            "--max-filesize",String(zipSize),url],{env,signal,windowsHide:true,stdio:["ignore","pipe","ignore"]});
        const status=new Promise(resolve=>{
            job.once("error",e=>resolve(e.code || "curl"));
            job.once("close",code=>resolve(code===0?null:"curl "+code));
        });
        try {
            yield* job.stdout;
            const error=await status;
            if(error) throw new Error(error);
        } finally {
            if(job.pid && job.exitCode===null && !job.killed) job.kill();
        }
    }
    async function directDownload(ctl) {
        const response=await new Promise((resolve,reject)=>{
            const req=require("https").get(url,{signal:ctl.signal},resolve);
            req.once("error",reject);
            req.setTimeout(60000,()=>ctl.abort());
        });
        const length=response.headers["content-length"];
        if (response.statusCode!==200 || (length!=null && Number(length)!==zipSize)) {
            response.destroy();
            throw new Error(response.statusCode!==200?"HTTP "+response.statusCode:"Content-Length "+length);
        }
        return response;
    }
    async function downloadAndInstall(signal,progress) {
        signal.throwIfAborted();
        const ctl=new AbortController();
        const cancel=()=>ctl.abort();
        signal.addEventListener("abort",cancel,{once:true});
        const timeout=setTimeout(cancel,600000);
        let bytes;
        try {
            // Only contact the fixed Adobe HTTPS endpoint. Never follow redirects or
            // extract a response whose size and SHA-256 do not match this release.
            const {proxy,route}=await detectProxy(ctl.signal);
            ctl.signal.throwIfAborted();
            progress(0,route);
            const response=proxy ? proxyDownload(proxy,ctl.signal) : await directDownload(ctl);
            bytes=require("buffer").Buffer.alloc(zipSize);
            let offset=0;
            for await (const chunk of response) {
                if(offset+chunk.length>zipSize) throw new Error(t("studio.wrongTools"));
                bytes.set(chunk,offset);
                offset+=chunk.length;
                progress(Math.floor(offset*100/zipSize),route);
            }
            if(offset!==zipSize) throw new Error(offset+" / "+zipSize);
        } catch(e) {
            signal.throwIfAborted();
            throw new Error(t("studio.downloadFailed")+" ("+(e.code || e.message)+")");
        } finally {
            clearTimeout(timeout);
            signal.removeEventListener("abort",cancel);
        }
        signal.throwIfAborted();
        progress(null);
        return installBytes(bytes);
    }
    async function installBytes(bytes) {
        if (bytes.length!==zipSize || digest(bytes)!==zipHash) throw new Error(t("studio.wrongTools"));
        const dest=folder(), parent=path.dirname(dest);
        if (await intact(dest)) return;
        await fs.mkdir(parent,{recursive:true});
        const stage=await fs.mkdtemp(path.join(parent,"install-"));
        try {
            const file=path.join(stage,"adobe.zip"), unpack=path.join(stage,"runtime");
            await fs.mkdir(unpack);
            await fs.writeFile(file,bytes,{flag:"wx"});
            const tar=path.join(process.env.SystemRoot,"System32","tar.exe");
            await require("util").promisify(execFile)(tar,["-xf",file,"-C",unpack],{windowsHide:true,timeout:30000});
            if (!await locate(path.join(unpack,binary))) throw new Error(t("studio.wrongTools"));
            // Keep the previous directory if repairing a partial installation.
            const backup=dest+".backup-"+crypto.randomUUID();
            const previous=await fs.lstat(dest).catch(e=>{if(e.code!=="ENOENT") throw e;});
            if (previous) await fs.rename(dest,backup);
            try {await fs.rename(unpack,dest);}
            catch(e) {if(previous) await fs.rename(backup,dest);throw e;}
        } finally {await fs.rm(stage,{recursive:true,force:true,maxRetries:2}).catch(()=>{});}
    }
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
