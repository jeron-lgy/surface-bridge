// Cover files are independent of the preview engine and the persistent DCC texture cache.
const StudioCovers=(()=>{
    const fs=require("fs").promises,path=require("path"),crypto=require("crypto");
    const url=file=>require("url").pathToFileURL(file).href;
    const el=id=>document.getElementById(id);
    const t=key=>SurfaceLocale.t(key);
    const normalize=s=>s.normalize("NFKC").toLowerCase().replace(/[\s_.-]/g,"");
    const name=item=>normalize(item.name.replace(/\.(sbsar|png|jpe?g|webp)$/i,""));
    function imageIndex(items) {
        const index=new Map();
        for(const other of items) {
            if(other.isDeleted || !/^(png|jpg|jpeg|webp)$/i.test(other.ext))continue;
            const key=name(other);
            if(!index.has(key))index.set(key,[]);
            index.get(key).push(other);
        }
        return index;
    }
    function match(item,others,unfiled=false) {
        const key=name(item);
        if(!key) return null;
        const index=Array.isArray(others)?imageIndex(others):others;
        for(const names of [[key],["preview","render","sphere"].map(s=>key+s)]) {
            const found=names.flatMap(k=>index.get(k)||[]).filter(x=>
                x.folders?.some(id=>item.folders?.includes(id)) ||
                (unfiled && item.folders?.length===0 && x.folders?.length===0));
            if(found.length) return found.length===1?found[0]:null;
        }
        return null;
    }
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
    async function find(item,plugin,model,others) {
        const candidates=[
            ["existing",()=>thumbnail(item)],
            ["paired",async()=>match(item,others || await siblings([item]))?.filePath],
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
        checkLibrary();
        const bytes=encoded || await encodeFile(file);
        checkLibrary();
        const fresh=await eagle.item.getById(item.id);
        if(!fresh || fresh.isDeleted || fresh.filePath!==item.filePath || fresh.name!==item.name ||
            JSON.stringify(fresh.folders)!==JSON.stringify(item.folders) || !MaterialPlan.isArchive(fresh) ||
            (!guard && await thumbnail(fresh))) throw Error(t("covers.protected"));
        if(typeof fresh.setCustomThumbnail!=="function")throw Error(t("covers.unavailable"));
        const temp=await fs.mkdtemp(path.join(require("os").tmpdir(),"sb-cover-"));
        try {
            const output=path.join(temp,"cover.png");
            await fs.writeFile(output,bytes);
            if(guard)await guard(fresh);
            else if(await thumbnail(fresh))throw Error(t("covers.protected"));
            checkLibrary();
            if(!await fresh.setCustomThumbnail(output))throw Error(t("covers.failed"));
            return bytes;
        } finally {await fs.rm(temp,{recursive:true,force:true,maxRetries:2}).catch(()=>{});}
    }
    function manage({archives,plugin,model,checkLibrary,current,snapshot,key,onUpdated}) {
        const dialog=el("covers-dialog"),list=el("covers-rows"),note=el("covers-note");
        const prepare=el("covers-prepare"),write=el("covers-apply"),uniform=el("covers-uniform");
        const controller=new AbortController(),{signal}=controller;
        const pause=el("covers-pause"),cancel=el("covers-stop");
        let stop=false,resume,paused;
        pause.hidden=cancel.hidden=true;
        pause.onclick=()=>{
            if(resume){resume();return;}
            pause.textContent=t("covers.resume");
            let wake;
            paused=new Promise(resolve=>{wake=resolve;});
            resume=()=>{resume=paused=null;pause.textContent=t("covers.pause");wake();};
        };
        cancel.onclick=()=>{stop=true;resume?.();cancel.disabled=pause.disabled=true;};
        const rows=[],folders=new Map();
        const check=()=>{signal.throwIfAborted();checkLibrary();};
        let committing=false;
        const node=tag=>document.createElement(tag);
        function close() {
            if(committing)return;
            stop=true;resume?.();
            controller.abort();
            list.replaceChildren();
            if(dialog.open)dialog.close();
            dialog.oncancel=prepare.onclick=write.onclick=uniform.onclick=pause.onclick=cancel.onclick=el("covers-close").onclick=null;
        }
        el("covers-close").onclick=close;
        dialog.oncancel=e=>{e.preventDefault();close();};
        dialog.showModal();
        list.replaceChildren();
        let busy=true;
        function refresh() {
            if(signal.aborted)return;
            const selected=rows.filter(r=>r.check.checked && !r.protected);
            const pending=selected.filter(r=>!r.select.value);
            uniform.disabled=busy || !selected.length;
            prepare.disabled=busy || !pending.length;
            write.disabled=busy || !selected.length || !!pending.length;
            el("covers-close").disabled=committing;
            for(const r of rows) {
                r.check.disabled=busy || r.protected;
                r.select.disabled=r.pick.disabled=busy || r.locked;
                r.lock.disabled=busy;
                r.lock.textContent=t(r.locked?"covers.unlock":"covers.lock");
            }
            if(!busy)note.textContent=t("covers.selected")+" "+selected.length+" · "+t("covers.missing")+" "+pending.length+
                " · "+t("covers.done")+" "+rows.filter(r=>r.done).length;
        }
        async function addRow(item,found,old,custom) {
            const label=node("article"),checkBox=node("input"),img=node("img"),info=node("div"),
                title=node("strong"),select=node("select"),status=node("small"),actions=node("div"),
                pick=node("button"),lock=node("button"),original=node("img");
            const policy=CoverHistory.read(key,item.id);
            const pair=node("div");
            pair.className="cover-compare";
            pair.append(original,img);
            const row={item,check:checkBox,select,status,pick,lock,locked:!!policy.locked,expected:old?.hash,
                protected:!!old,render:found?.source==="cached"?found.file:"",old:old?.file,original,img};
            rows.push(row);
            checkBox.type="checkbox";checkBox.checked=!old && !row.locked;
            title.textContent=title.title=item.name;
            checkBox.setAttribute("aria-label",item.name);
            select.setAttribute("aria-label",item.name);
            pick.textContent=t("covers.pick");
            actions.className="cover-actions";actions.append(pick,lock);
            const option=(key,file,meta={})=>{
                const entry=new Option(t(`covers.${key}`),file);
                Object.assign(entry.dataset,meta);
                select.add(entry);
                return entry;
            };
            if(old)option("existing",old.file,{existing:"1"});
            else if(found)option(found.source,found.file);
            select.add(new Option(t("covers.missing")+" · "+t(`covers.${model}`),""));
            if(custom)option("current",custom,{manual:"1"});
            let candidates=[];
            try {candidates=await PreviewFolders.candidates(key,item,folders);}
            catch {row.warning=t("auto.invalidPreview");}
            for(const c of candidates) {
                if(c.file===found?.file)continue;
                const entry=option(c.source,c.file,{manual:"1",source:c.id});
                entry.text+=" · "+path.basename(c.file);
                if(candidates.some(other=>other!==c && other.source===c.source)) {
                    entry.text+=" · "+c.id;
                    row.warning=t("covers.conflict");
                }
            }
            for(const which of ["previous","original"]) {
                const digest=policy[which];
                if(!digest || digest===old?.hash || (which==="original" && digest===policy.previous))continue;
                option(which,CoverHistory.paths(key,item.id).backup(digest),{backup:digest,manual:"1"});
            }
            check();
            function changed(user=false) {
                row.protected=row.locked || !!row.old && select.value===row.old;
                if(row.protected)checkBox.checked=false;
                else if(user)checkBox.checked=true;
                if(select.value)img.src=url(select.value)+"?v="+Date.now();else img.removeAttribute("src");
                original.hidden=!row.old || row.old===select.value;
                if(!original.hidden)original.src=url(row.old)+"?v="+row.expected;
                original.title=t("covers.existing");
                status.textContent=row.locked?t("covers.locked"):row.warning || "";
                row.stamp=null;
                if(select.value && !row.protected) {
                    try {
                        const stat=require("fs").statSync(select.value);
                        row.stamp=[stat.size,stat.mtimeMs].join("-");
                    } catch {status.textContent=t("covers.damaged");}
                }
                refresh();
            }
            pick.onclick=async()=>{
                try {
                    const result=await eagle.dialog.showOpenDialog({properties:["openFile"],
                        filters:[{name:t("covers.pick"),extensions:["png","jpg","jpeg","webp"]}]});
                    const file=(Array.isArray(result)?result:result?.filePaths)?.[0];
                    if(!file || row.locked || busy)return;
                    check();
                    await image(file);
                    check();
                    const entry=option("pick",file,{manual:"1"});
                    entry.text+=" · "+path.basename(file);
                    entry.selected=true;changed(true);
                } catch(e){status.textContent=e.message;}
            };
            lock.onclick=async()=>{
                if(busy)return;
                busy=true;refresh();
                try {
                    await CoverHistory.lock(key,item,!row.locked,check);
                    row.locked=!row.locked;
                    if(row.old)select.value=row.old;
                    changed();
                } catch(e){status.textContent=e.message;}
                finally {busy=false;refresh();}
            };
            checkBox.onchange=refresh;
            select.onchange=()=>changed(true);
            info.append(title,select,actions,status);label.append(checkBox,pair,info);list.append(label);
            changed();
        }
        async function load() {
            note.textContent=t("covers.loading");refresh();
            checkLibrary();
            const others=await siblings(archives).catch(()=>[]);
            for(const item of archives) {
                signal.throwIfAborted();
                const old=await PreviewFolders.current(item);
                const found=old?null:await find(item,plugin,model,others);
                let custom=null;
                if(snapshot && current.id===item.id && !signal.aborted) {
                    try {custom=await save(item,"current",snapshot());} catch { /* No WebGL frame yet. */ }
                }
                signal.throwIfAborted();
                await addRow(item,found,old,custom);
            }
            busy=false;refresh();
        }
        async function processRows(writing) {
            if(busy)return;
            committing=writing;busy=true;refresh();
            const selected=rows.filter(r=>r.check.checked && !r.protected && (writing || !r.select.value));
            stop=false;
            pause.hidden=cancel.hidden=selected.length<2;
            pause.disabled=cancel.disabled=false;
            pause.textContent=t("covers.pause");
            for(const [i,r] of selected.entries()) {
                if(paused)await paused;
                if(stop)break;
                if(signal.aborted)return;
                note.textContent=t("covers.working")+" "+(i+1)+" / "+selected.length+" · "+r.item.name;
                try {
                    check();
                    if(writing) {
                        const opt=r.select.selectedOptions[0],file=opt.value;
                        const {backup,source,manual}=opt.dataset;
                        const stat=await fs.stat(file);
                        if(r.stamp!==[stat.size,stat.mtimeMs].join("-"))throw Error(t("covers.protected"));
                        const original=backup && (await CoverHistory.backup(key,r.item.id,backup)).bytes;
                        const bytes=original && original.toString("hex",0,8)==="89504e470d0a1a0a"?
                            original:await encodeFile(file);
                        const validate=async()=>{
                            if(source && !(await PreviewFolders.candidates(key,r.item)).some(c=>c.id===source && c.file===file))
                                throw Error(t("covers.protected"));
                            if(!backup && !(await encodeFile(file)).equals(bytes))throw Error(t("covers.protected"));
                        };
                        const result=await CoverHistory.commit({key,item:r.item,bytes,check,expected:r.expected,
                            manual:!!manual || !!r.old,validate});
                        r.locked=!!manual || !!r.old;
                        r.old=result.file;r.expected=result.hash;
                        r.protected=r.done=true;r.check.checked=false;
                        const retained=Array.from(r.select.options).filter(o=>!o.dataset.backup && !o.dataset.existing);
                        const active=new Option(t("covers.existing"),result.file,true,true);
                        active.dataset.existing="1";
                        r.select.replaceChildren(active,...retained);
                        r.select.selectedIndex=0;
                        const versions=CoverHistory.read(key,r.item.id);
                        for(const which of ["previous","original"]) {
                            const digest=versions[which];
                            if(!digest || digest===result.hash || (which==="original" && digest===versions.previous))continue;
                            const entry=new Option(t(`covers.${which}`),CoverHistory.paths(key,r.item.id).backup(digest));
                            entry.dataset.backup=digest;r.select.add(entry);
                        }
                        r.original.hidden=true;r.img.src=url(result.file)+"?v="+result.hash;
                        r.status.textContent=t("covers.done");
                        onUpdated?.(r.item);
                    } else {
                        const cached=await cachePath(r.item,"default-"+model);
                        const file=await existing(cached) && await image(cached).catch(()=>null)?
                            cached:await generate(r.item,plugin,model,signal);
                        check();
                        await image(file);
                        r.render=file;
                        r.select.add(new Option(t("covers.rendered")+" · "+t(`covers.${model}`),file,true,true));
                        r.select.onchange();
                    }
                } catch(e) {r.status.textContent=e.message;}
            }
            if(signal.aborted)return;
            resume?.();
            pause.hidden=cancel.hidden=true;
            committing=false;busy=false;refresh();
        }
        uniform.textContent=t("covers.uniform")+" · "+t(`covers.${model}`);
        uniform.onclick=()=>{
            for(const r of rows)if(r.check.checked && !r.protected) {
                r.select.value=r.render;r.select.onchange();
            }
        };
        prepare.onclick=()=>processRows(false);
        write.onclick=()=>processRows(true);
        load().catch(e=>{if(!signal.aborted)note.textContent=e.message;});
    }
    return {match,imageIndex,find,save,thumbnail,image,png,siblings,generate,apply,url,manage,embedded,encodeFile};
})();
if(typeof module!=="undefined")module.exports=StudioCovers;
