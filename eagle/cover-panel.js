const CoverPanel=(()=>{
    const fs=require("fs").promises,path=require("path");
    const el=id=>document.getElementById(id),t=key=>SurfaceLocale.t(key);
    function manage({archives,plugin,model,checkLibrary,current,snapshot,key,onUpdated}) {
        const {url,image,siblings,find,save,encodeFile,cachePath,existing,generate}=StudioCovers;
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
        async function addRow(item,found,old,custom,suggestion) {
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
            if(suggestion && suggestion.filePath!==found?.file && !candidates.some(c=>c.id===suggestion.id)) {
                const entry=option("suggestion",suggestion.filePath,{manual:"1",suggestion:suggestion.id});
                entry.text+=" · "+path.basename(suggestion.filePath);
            }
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
            const plans=CoverMatcher.automatic(archives,others);
            const suggestions=CoverMatcher.imageIndex(others);
            for(const item of archives) {
                signal.throwIfAborted();
                const old=await PreviewFolders.current(item);
                const found=old?null:await find(item,plugin,model,others,plans);
                let custom=null;
                if(snapshot && current.id===item.id && !signal.aborted) {
                    try {custom=await save(item,"current",snapshot());} catch { /* No WebGL frame yet. */ }
                }
                signal.throwIfAborted();
                await addRow(item,found,old,custom,CoverMatcher.match(item,suggestions));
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
                        const {backup,source,manual,suggestion}=opt.dataset;
                        const stat=await fs.stat(file);
                        if(r.stamp!==[stat.size,stat.mtimeMs].join("-"))throw Error(t("covers.protected"));
                        const original=backup && (await CoverHistory.backup(key,r.item.id,backup)).bytes;
                        const bytes=original && original.toString("hex",0,8)==="89504e470d0a1a0a"?
                            original:await encodeFile(file);
                        const validate=async()=>{
                            if(suggestion) {
                                const current=await eagle.item.getById(suggestion);
                                if(!current || current.filePath!==file || !CoverMatcher.match(r.item,[current]))
                                    throw Error(t("covers.protected"));
                            }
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

    return {manage};
})();
if(typeof module!=="undefined")module.exports=CoverPanel;
