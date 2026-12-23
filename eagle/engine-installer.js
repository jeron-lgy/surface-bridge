const EngineInstaller=(()=>{
    const fs=require("fs").promises, path=require("path");
    const {spawn,execFile}=require("child_process"), crypto=require("crypto");
    const t=(typeof SurfaceLocale==="undefined"?require("./locale"):SurfaceLocale).t;
    const binary="substance_remote_engine.exe";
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

    return {locate,install,detectProxy,downloadAndInstall,binary,url};
})();
if(typeof module!=="undefined")module.exports=EngineInstaller;
