// Cover files are independent of the preview engine and the persistent DCC texture cache.
const StudioCovers=(()=>{
    const fs=require("fs").promises,path=require("path"),crypto=require("crypto");
    const url=file=>require("url").pathToFileURL(file).href;
    const t=key=>SurfaceLocale.t(key);
    const matcher=typeof CoverMatcher==="undefined"?require("./cover-matcher"):CoverMatcher;
    const {imageIndex,match}=matcher;
    async function siblings(items) {
        const ids=[...new Set(items.flatMap(i=>i.folders||[]))];
        if(!ids.length || !eagle.item.get) return [];
        const rows=new Map();
        // Combining folder IDs in one request selects members of every listed folder.
        for(let i=0;i<ids.length;i+=4) {
            const groups=await Promise.all(ids.slice(i,i+4).map(id=>eagle.item.get({folders:[id]})));
            for(const item of groups.flat())if(!item.isDeleted && item.folders?.some(id=>ids.includes(id)))
                rows.set(item.id,item);
        }
        return [...rows.values()];
    }
    async function existing(file) {
        if(!file || !path.isAbsolute(file))return false;
        const info=await fs.stat(file).catch(()=>null);
        return !!info?.isFile() && info.size>0;
    }
    async function thumbnail(item) {
        const file=item.thumbnailPath;
        return file && file!==item.filePath && /\.(jpe?g|webp|png)$/i.test(file) && await existing(file)?file:null;
    }
    async function cachePath(item,kind) {
        const {size,mtimeMs}=await fs.stat(item.filePath);
        const key=crypto.createHash("sha256").update(JSON.stringify([item.filePath,size,mtimeMs,kind,1])).digest("hex");
        return path.join(process.env.LOCALAPPDATA,"EagleMaterialBridgeV2","PreviewCovers",key+".png");
    }
    async function storeImage(file,bytes) {
        await fs.mkdir(path.dirname(file),{recursive:true});
        const tmp=file+"."+crypto.randomUUID();
        try {
            await fs.writeFile(tmp,bytes,{flag:"wx"});
            await fs.rename(tmp,file);
        } finally {await fs.unlink(tmp).catch(()=>{});}
        return file;
    }
    async function save(item,kind,data) {
        const file=await cachePath(item,kind);
        return storeImage(file,require("buffer").Buffer.from(data.split(",")[1],"base64"));
    }
    async function embedded(item,plugin) {
        if(!plugin) return null;
        const dest=await cachePath(item,"embedded");
        if(await existing(dest))return dest;
        const exe=path.join(plugin,"vendor","7zr.exe");
        const run=(args,maxBuffer)=>require("util").promisify(require("child_process").execFile)(
            exe,args,{windowsHide:true,timeout:5500,encoding:"buffer",maxBuffer});
        const listing=(await run(["l","-slt","-sccUTF-8",item.filePath],2*1024*1024)).stdout.toString("utf8");
        const names=listing.split(/\r?\n\r?\n/).map(block=>{
            const id=/^Path = (assemblies[\\/]content[\\/]0000[\\/]icon[\w.-]*\.png)\r?$/im.exec(block)?.[1];
            const size=Number(/^Size = (\d+)/m.exec(block)?.[1]);
            return size>0 && size<=8*1024*1024?id:null;
        }).filter(Boolean);
        if(names.length!==1)return null;
        const bytes=(await run(["x","-so",item.filePath,names[0]],8*1024*1024)).stdout;
        if(bytes.length<45 || bytes.toString("hex",0,8)!=="89504e470d0a1a0a" ||
           bytes.readUInt32BE(16)>4096 || bytes.readUInt32BE(20)>4096) return null;
        return storeImage(dest,bytes);
    }
    async function image(file) {
        const img=new Image();
        img.src=url(file)+"?v="+(await fs.stat(file)).mtimeMs;
        await img.decode();
        if(!img.naturalWidth || !img.naturalHeight)throw Error(t("covers.failed"));
        return img;
    }
    async function find(item,plugin,model,others,plans) {
        const candidates=[
            ["existing",()=>thumbnail(item)],
            ["paired",async()=>(plans || matcher.automatic([item],others || await siblings([item]))).get(item.id)?.file],
            ["cached",async()=>cachePath(item,"default-"+model)],
            ["embedded",()=>embedded(item,plugin)]
        ];
        for(const [source,get] of candidates) {
            try {
                const file=await get();
                if(await existing(file))return {file,source,img:await image(file)};
            } catch { /* A missing or unreadable image must not block 3D preview. */ }
        }
        return null;
    }
    function png(img) {
        const canvas=document.createElement("canvas");
        canvas.width=canvas.height=512;
        const width=img.naturalWidth||img.width,height=img.naturalHeight||img.height;
        const ctx=canvas.getContext("2d"),k=512/Math.max(width,height);
        const w=width*k,h=height*k;
        ctx.drawImage(img,(512-w)/2,(512-h)/2,w,h);
        return canvas.toDataURL("image/png");
    }
    async function generate(item,plugin,model,signal) {
        let asset,job,viewer;
        try {
            asset=await Substance.inspect(item.filePath,plugin,localStorage.getItem("surfaceBridge.engine"),signal,true);
            const graph=asset.graphs[0];
            job=await Substance.render(asset,graph,"",{},512,signal);
            const normal=graph.inputs.find(f=>f.tag==="$normal_map_format" || f.id==="normal_format");
            const dx=/directx/i.test(normal?.choices?.find(([k])=>k===normal.initial)?.[1]||"");
            const plan=MaterialPlan.build(MaterialPlan.outputs(job.files,dx)),roles=Object.keys(plan.maps);
            if(plan.conflicts.length)throw Error(t("covers.failed"));
            let data;
            if(!roles.length || (job.files.length===1 && !["albedo","normal"].includes(roles[0]))) {
                data=png(await image(job.files[0].path));
            } else {
                viewer=createMaterialViewer(document.createElement("canvas"),plugin,model);
                await viewer.replace(plan,()=>!signal.aborted,512);
                signal.throwIfAborted();
                data=viewer.snapshot();
            }
            signal.throwIfAborted();
            return save(item,"default-"+model,data);
        } finally {
            viewer?.dispose();
            job?.dispose();
            asset?.dispose?.();
        }
    }
    // Replacements require a fresh fingerprint check in CoverHistory.
    async function encodeFile(file) {
        // Hidden Electron windows can throttle HTMLImageElement.decode() until the next frame.
        const bytes=await fs.readFile(file);
        const bitmap=await createImageBitmap(new Blob([bytes]));
        try {return require("buffer").Buffer.from(png(bitmap).split(",")[1],"base64");}
        finally {bitmap.close();}
    }
    async function apply(item,file,checkLibrary,encoded,guard) {
        if(typeof guard!=="function")throw Error(t("covers.protected"));
        checkLibrary();
        const bytes=encoded || await encodeFile(file);
        checkLibrary();
        const fresh=await eagle.item.getById(item.id);
        if(!fresh || fresh.isDeleted || fresh.filePath!==item.filePath || fresh.name!==item.name ||
            JSON.stringify(fresh.folders)!==JSON.stringify(item.folders) || !MaterialPlan.isArchive(fresh))
            throw Error(t("covers.protected"));
        if(typeof fresh.setCustomThumbnail!=="function")throw Error(t("covers.unavailable"));
        const temp=await fs.mkdtemp(path.join(require("os").tmpdir(),"sb-cover-"));
        try {
            const output=path.join(temp,"cover.png");
            await fs.writeFile(output,bytes);
            await guard(fresh);
            checkLibrary();
            if(!await fresh.setCustomThumbnail(output))throw Error(t("covers.failed"));
            return bytes;
        } finally {await fs.rm(temp,{recursive:true,force:true,maxRetries:2}).catch(()=>{});}
    }
    const manage=options=>CoverPanel.manage(options);
    return {match,imageIndex,find,save,thumbnail,image,png,siblings,generate,apply,url,manage,embedded,encodeFile,cachePath,existing};
})();
if(typeof module!=="undefined")module.exports=StudioCovers;
