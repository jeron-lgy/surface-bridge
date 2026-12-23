const MaterialEditor=(()=>{
    const el=id=>document.getElementById(id), t=SurfaceLocale.t;
    const create=(tag,text)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;return node;};
    let script;
    function loadViewer() {
        if (!script) script=new Promise((resolve,reject)=>{
            const node=create("script");
            node.src="vendor/three.js";
            node.onload=resolve;
            node.onerror=()=>{script=null;reject(new Error(t("studio.noGL")));};
            document.head.append(node);
        });
        return script;
    }
    async function choose(directory=false) {
        const result=await eagle.dialog.showOpenDialog(directory ? {properties:["openDirectory","createDirectory"]} :
            {properties:["openFile"],filters:[{name:"Substance",extensions:["sbsar"]}]});
        return (Array.isArray(result)?result:result?.filePaths)?.[0];
    }
    function setupEngine(mode="prompt",signal) {
        const dialog=el("engine-setup"), start=el("setup-start"), cancel=el("setup-cancel"),
            offline=el("setup-offline"), status=el("setup-status"), bar=el("setup-progress");
        if (signal?.aborted || dialog.open) return Promise.resolve(false);
        return new Promise(resolve=>{
            let busy=false,done=false;
            const ctl=new AbortController();
            function finish(ok) {
                if (done) return;
                done=true;
                signal?.removeEventListener("abort",abort);
                ctl.abort();
                dialog.close();
                resolve(ok);
            }
            const abort=()=>finish(false);
            function progress(percent,route) {
                if (done) return;
                bar.hidden=false;
                if(percent===null) {
                    cancel.disabled=true;
                    bar.removeAttribute("value");
                    status.textContent=t("studio.toolsBusy");
                } else if (!bar.hasAttribute("value") || bar.value!==percent) {
                    bar.value=percent;
                    const label=route==="system"?t("studio.route_system"):
                        route==="environment"?t("studio.route_environment"):t("studio.route_direct");
                    status.textContent=t("studio.downloading",{route:label,percent});
                }
            }
            async function run(local) {
                if (busy || done) return;
                busy=start.disabled=offline.disabled=true;
                status.dataset.error="false";
                status.textContent="";
                bar.removeAttribute("value");
                try {
                    if (local) {
                        const result=await eagle.dialog.showOpenDialog({properties:["openFile"],
                            filters:[{name:"Adobe Integration Tools",extensions:["zip"]}]});
                        const file=(Array.isArray(result)?result:result?.filePaths)?.[0];
                        if (done) return;
                        if (!file) {if(mode==="offline") abort();return;}
                        progress(null);
                        await IntegrationTools.install(file);
                    } else {
                        status.textContent=t("studio.checkProxy");
                        await IntegrationTools.downloadAndInstall(ctl.signal,progress);
                    }
                    if (done) return;
                    localStorage.removeItem("surfaceBridge.engine");
                    el("sbs-engine").value="";
                    finish(true);
                } catch(e) {
                    if (done) return;
                    status.dataset.error="true";
                    status.textContent=e.message;
                    start.textContent=t("studio.retryInstall");
                } finally {
                    if(!done) {
                        busy=cancel.disabled=start.disabled=offline.disabled=false;
                        bar.hidden=true;
                    }
                }
            }
            signal?.addEventListener("abort",abort,{once:true});
            dialog.oncancel=e=>{e.preventDefault();if(!cancel.disabled)abort();};
            cancel.onclick=abort;
            start.onclick=()=>run(false);
            offline.onclick=()=>run(true);
            start.disabled=offline.disabled=cancel.disabled=false;
            start.textContent=t("studio.getTools");
            bar.hidden=true;
            status.textContent="";
            el("setup-custom").hidden=!localStorage.getItem("surfaceBridge.engine");
            dialog.showModal();
            if(mode!=="prompt") void run(mode==="offline");
        });
    }
    function fieldControl(field,initial,change) {
        const row=create("div"), label=create("label",field.label || (field.id==="$randomseed"?t("studio.seed"):field.id)), controls=create("div");
        row.className="studio-field";
        row.dataset.search=[field.group,label.textContent,field.id].join(" ").toLowerCase();
        label.title=[field.group,field.id].filter(Boolean).join(" / ");
        const undo=create("button","↺");
        undo.title=t("studio.undo"); undo.hidden=true;
        row.append(label,undo,controls);
        const sync=[];
        function add(type) {
            const c=create(type==="select"?"select":"input");
            if (type!=="select") c.type=type;
            c.setAttribute("aria-label",label.textContent);
            controls.append(c);return c;
        }
        function set(value) { for(const fn of sync) fn(value); }
        function update(value) {undo.hidden=false;change(field.id,value);}
        if (field.widget==="combobox" && field.choices.length) {
            const c=add("select");
            for (const [value,name] of field.choices) c.add(new Option(name,value));
            sync.push(v=>c.value=v);
            c.onchange=()=>update(c.value);
        } else if (field.widget==="togglebutton") {
            const c=add("checkbox");
            sync.push(v=>c.checked=Number(v)!==0);
            c.onchange=()=>update(c.checked?"1":"0");
        } else {
            const count=Number(field.type.at(-1)), values=[];
            const color=field.widget==="color" && count>=3 ? add("color") : null;
            const range=field.widget==="slider" && count===1 && field.min!=null && field.max!=null &&
                Number(field.max)>Number(field.min) ? add("range") : null;
            const step=field.type.startsWith("INTEGER") ? "1" : (+field.step>0 ? field.step : "0.001");
            if (range) {
                Object.assign(range,{min:field.min,max:field.max,step});
                range.oninput=()=>{set(range.value);update(range.value);};
            }
            const inputs=Array.from({length:count},(_,i)=>{
                const c=add("number");
                c.step=field.type.startsWith("INTEGER")?"1":"any";
                c.placeholder="—";
                c.oninput=()=>{
                    values[i]=c.value;
                    if (range) range.value=c.value;
                    if (color) syncColor();
                    update(values.join(","));
                };
                return c;
            });
            function syncColor() {
                color.value="#"+values.slice(0,3).map(v=>Math.round(Math.min(1,Math.max(0,+v))*255).toString(16).padStart(2,"0")).join("");
            }
            if (color) color.oninput=()=>{
                const rgb=color.value.slice(1).match(/../g).map(s=>(parseInt(s,16)/255).toFixed(5));
                if (count===4) rgb.push(values[3] || "1");
                set(rgb.join(","));update(values.join(","));
            };
            sync.push(v=>{
                const parts=String(v??"").split(",");
                inputs.forEach((c,i)=>{c.value=values[i]=parts[i]??"";});
                if (range) range.value=values[0];
                if (color) syncColor();
            });
        }
        undo.onclick=()=>{set(initial);undo.hidden=true;change(field.id,null);};
        set(initial);
        return row;
    }
    async function open({name,archives,groups,plugin,checkLibrary,sendPbr,onClose}) {
        const modal=el("studio"), source=el("studio-source"), graphSelect=el("graph"), preset=el("preset"),
            project=el("studio-project"), send=el("studio-send"), save=el("studio-export"), size=el("studio-size"),
            status=el("studio-status"), close=el("studio-close"), channels=el("studio-channels");
        const choices=[...archives.map(item=>({item,label:item.name.replace(/\.sbsar$/i,"")+" · SBSAR"})),
            ...groups.map(group=>({group,label:"PBR · "+(group.size ? group.size+" px" : name)}))];
        if (!choices.length) throw new Error(t("studio.noImages"));
        let viewer,asset,graph,group,values,selection,projects=[],task,timer,gen=0,ready=false,locked=false,submitted=false;
        let dx=false, scan=0, ended=false, sendable=false;
        const current=()=>!ended && modal.open;
        const flat=el("flat-preview"),progress=el("preview-progress");
        const model=el("studio-model"),ref=el("studio-reference"),toggle=el("show-reference"),covers=el("studio-covers");
        model.value=localStorage.getItem("surfaceBridge.previewModel") || "sphere";
        if(!model.value)model.value="sphere";
        let channel=null,reference,canCapture=false;
        function showReference(on) {
            ref.hidden=!on;
            toggle.hidden=!ref.firstChild;
            toggle.disabled=!lastPreview;
            toggle.setAttribute("aria-pressed",String(on));
            toggle.textContent=t(on && lastPreview?"covers.live":"covers.reference");
        }
        toggle.onclick=()=>showReference(ref.hidden);
        model.onchange=()=>{
            try {
                viewer?.setModel(model.value);
                localStorage.setItem("surfaceBridge.previewModel",model.value);
                if(lastPreview)showReference(false);
            } catch(e) {note(e.message,true);}
        };
        covers.onclick=()=>StudioCovers.manage({archives,plugin,model:model.value,checkLibrary,
            key:EagleOctane.libraryKey(eagle.library.path),
            onUpdated:item=>{if(current() && selection.item.id===item.id)loadReference(item);},
            current:selection.item,snapshot:ready && canCapture && !channel?()=>viewer.snapshot(true):null});
        function loadReference(item) {
            ref.replaceChildren();showReference(false);
            reference=item && StudioCovers.find(item,plugin,model.value);
            const request=reference;
            request?.then(found=>{
                if(current() && request===reference && found) {
                    ref.replaceChildren(found.img);showReference(!lastPreview);
                }
            });
        }
        async function cacheDefault(item,request,rev,flatFile) {
            const found=await request;
            if(found || !current() || rev!==gen || (!canCapture && !flatFile))return;
            const kind="default-"+model.value;
            const data=flatFile?StudioCovers.png(await StudioCovers.image(flatFile)):viewer.snapshot();
            if(!current() || rev!==gen)return;
            await StudioCovers.save(item,kind,data);
        }
        function showFlat(img) {
            flat.replaceChildren(...(img?[img]:[]));
            flat.hidden=!img;
            el("surface").hidden=!!img;
            el("view-tools").hidden=!!img;
            model.hidden=!!img || !viewer;
        }
        const note=(msg,error=false)=>{status.textContent=msg;status.dataset.error=String(error);status.title=msg;};
        const actions=()=>{
            covers.disabled=locked;
            send.disabled=locked || !ready || !sendable || !projects[project.selectedIndex];
            save.disabled=locked || !ready || !asset;
        };
        function lock(active) {
            locked=active;
            for (const node of [source,project,size,el("studio-refresh"),...modal.querySelectorAll("aside input,aside button,aside select")])
                node.disabled=active;
            close.textContent=t(active?"ui.cancel":"ui.back");
            actions();
        }
        function stop() { clearTimeout(timer); gen++; task?.abort(); }
        function finish() {
            if (ended) return;
            if(el("covers-dialog").open)el("covers-close").click();
            ref.replaceChildren();reference=null;
            ended=true;stop();asset?.dispose?.();viewer?.dispose();viewer=null;
            window.removeEventListener("beforeunload",finish);
            showFlat(null);progress.hidden=true;
            lastPreview?.dispose();lastPreview=null;
            el("surface").replaceChildren();
            el("fields").replaceChildren();el("channel-list").replaceChildren();
            modal.onclose=null;
            if (modal.open) modal.close();
            onClose();
        }
        window.addEventListener("beforeunload",finish,{once:true});
        modal.oncancel=e=>{e.preventDefault();if (!submitted) finish();};
        // A queued close event may arrive after a different material has opened.
        modal.onclose=()=>{if(!modal.open)finish();};close.onclick=finish;
        async function refresh() {
            const seq=++scan;
            const old=projects[project.selectedIndex];
            const found=(await EagleOctane.discover()).filter(p=>!EagleOctane.issue(p.session));
            if (!current() || seq!==scan || locked) return;
            projects=found;
            project.replaceChildren(...(projects.length ? projects.map((p,i)=>new Option(EagleOctane.label(p.session),i)):
                [new Option(t("studio.offline"),"")]));
            const idx=projects.findIndex(p=>old && old.directory===p.directory && old.session.doc===p.session.doc);
            const preferred=localStorage.getItem("surfaceBridge.defaultApplication");
            project.selectedIndex=idx>=0 ? idx : Math.max(0,projects.findIndex(p=>EagleOctane.application(p.session)===preferred));
            actions();
        }
        function showChannels(plan,files,flatOnly,sphereHint,scaleHint) {
            const list=el("channel-list");
            const entries=Object.entries(plan.maps);
            const rows=flatOnly ? files.map(f=>[f.id,f.path]) : entries;
            const select=id=>{
                showReference(false);
                channel=id;
                const active=Array.from(list.children).find(node=>node.dataset.channel===id);
                for(const node of list.children) node.setAttribute("aria-pressed",String(node===active));
                showFlat(active?.querySelector("img")?.cloneNode());
                if(ready && !locked) note(active?[active.title,flatOnly?t("studio.flat"):t("studio.showSphere"),scaleHint].filter(Boolean).join(" · "):sphereHint);
            };
            list.replaceChildren(...rows.map(([role,file])=>{
                const row=create("button"),img=create("img"),caption=create("span",flatOnly?role:TextureMaps.definitions[role][0]);
                img.src=require("url").pathToFileURL(file).href;img.alt="";
                const meta=files?.find(f=>f.path===file);
                row.title=require("path").basename(file)+(meta?" · "+meta.width+"×"+meta.height:"");
                row.dataset.channel=role;
                row.onclick=()=>select(!flatOnly && channel===role?null:role);
                row.append(img,caption);
                if (!flatOnly && plan.options[role]) row.append(create("small",plan.options[role]));
                return row;
            }));
            if(!flatOnly) {
                const back=create("button",t("studio.showSphere"));
                back.onclick=()=>select(null);
                list.prepend(back);
            }
            select(rows.some(([id])=>id===channel)?channel:flatOnly?rows[0][0]:null);
        }
        let lastPreview;
        async function preview(rev) {
            const valid=()=>rev===gen && current();
            const ctl=task=new AbortController();
            let result;
            try {
                checkLibrary();
                if (!group) result=await Substance.render(asset,graph,preset.value,{...values},512,ctl.signal);
                if (!valid()) return;
                checkLibrary();
                const plan=MaterialPlan.build(group ? group.rows : MaterialPlan.outputs(result.files,dx));
                const roles=Object.keys(plan.maps);
                const flatOnly=!group && (!roles.length || (result.files.length===1 &&
                    !["albedo","normal"].includes(roles[0])));
                const scaled=result?.files.some(f=>f.width!==512 || f.height!==512);
                const sizes=scaled?[...new Set(result.files.map(f=>f.width+"×"+f.height))].join(" / "):"";
                sendable=!!group || (!!roles.length && !plan.conflicts.length);
                if (plan.conflicts.length) {
                    ready=!!asset;
                    note(t("studio.conflict")+plan.conflicts.join(", "),true);
                    return;
                }
                let warning="";
                canCapture=false;
                if(!flatOnly) try {
                    if (!viewer) throw new Error(t("studio.noGL"));
                    const skipped=await viewer.replace(plan,valid,group?1536:512);
                    if(valid())canCapture=true;
                    if (skipped.length) warning=t("studio.skipped")+skipped.map(k=>TextureMaps.definitions[k][0]).join(", ");
                } catch (e) {
                    if(!valid())return;
                    warning=e.message;channels.open=true;viewer?.clear();
                }
                if (!valid()) return;
                const scaleHint=scaled?sizes+" · "+t("studio.mixed"):"";
                const sphereHint=[group?t("studio.hint"):t("studio.copy"),scaleHint,warning].filter(Boolean).join(" · ");
                ready=true;
                showChannels(plan,result?.files,flatOnly,sphereHint,scaleHint);
                if(flatOnly) channels.open=true;
                lastPreview?.dispose();lastPreview=result;result=null;
                showReference(false);
                if(!group && graph===asset.graphs[0] && !preset.value && !Object.keys(values).length)
                    cacheDefault(selection.item,reference,rev,flatOnly?lastPreview.files[0].path:null).catch(()=>{});
            } catch (e) {if(valid())note([e.message,lastPreview?t("studio.previous"):""].filter(Boolean).join(" · "),true);}
            finally {result?.dispose();if(valid()){progress.hidden=true;actions();}}
        }
        function schedule(delay=140) {
            stop();ready=false;actions();
            const rev=gen;
            if(delay && asset?.cache) {
                try {
                    if(asset.cache.has(Substance.previewKey(asset,graph,preset.value,values))) delay=0;
                } catch { /* preview() reports invalid input after editing pauses */ }
            }
            progress.textContent=t("studio.rendering");progress.hidden=!!group;
            note(t("studio.rendering"));
            timer=setTimeout(()=>preview(rev),delay);
        }
        function filterFields() {
            const q=el("param-search").value.trim().toLowerCase();
            for (const row of el("fields").children) row.hidden=!row.dataset.search.includes(q);
        }
        function controls() {
            values=Object.create(null);
            const defaults=graph.defaults?.[preset.value] || {};
            const normal=graph.inputs.find(f=>f.tag==="$normal_map_format") || graph.inputs.find(f=>f.id==="normal_format");
            const initial=f=>Object.hasOwn(defaults,f.id)?defaults[f.id]:f.initial;
            function normalDX() {
                const v=normal && (values[normal.id] ?? initial(normal));
                return /directx/i.test(normal?.choices?.find(([k])=>k===v)?.[1] || "");
            }
            dx=normalDX();
            const fields=graph.inputs.filter(f=>f.id!=="$outputsize" && /^(FLOAT|INTEGER)[1-4]$/.test(f.type));
            const change=(id,value)=>{
                if (value===null) delete values[id]; else values[id]=value;
                dx=normalDX();schedule();
            };
            el("fields").replaceChildren(...fields.map(f=>fieldControl(f,initial(f),change)));
            el("fields").parentElement.scrollTop=0;
            filterFields();schedule(0);
        }
        function switchGraph() {
            graph=asset.graphs[graphSelect.selectedIndex];
            preset.replaceChildren(new Option(t("studio.original"),""),...graph.presets.map(p=>new Option(p,p)));
            preset.hidden=!graph.presets.length;
            controls();
        }
        async function changeSource(event) {
            stop();selection=choices[source.selectedIndex]; group=selection.group;
            const title=selection.item?.name || name;
            el("studio-title").textContent=el("studio-title").title=title;
            canCapture=false;
            covers.hidden=!selection.item?.id;
            const rev=gen;
            asset?.dispose?.();channel=null;showFlat(null);viewer?.clear();progress.hidden=true;
            asset=null; graph=null;ready=false;actions();
            lastPreview?.dispose();lastPreview=null;
            if(event || group || !reference)loadReference(selection.item);
            showReference(!!ref.firstChild);
            el("fields").replaceChildren();el("channel-list").replaceChildren();
            el("param-search").value="";
            el("param-head").hidden=true;
            size.hidden=save.hidden=!!group;
            channels.open=!!group;
            el("view-tag").textContent=group ? selection.label : "SBSAR  /  512 px";
            if (group) return schedule(0);
            note(t("studio.read"));
            try {
                const ctl=task=new AbortController();
                const inspect=()=>Substance.inspect(selection.item.filePath,plugin,localStorage.getItem("surfaceBridge.engine"),ctl.signal,true);
                let info;
                try {info=await inspect();}
                catch(e) {
                    if(e.code!=="SB_ENGINE_MISSING" || !current() || rev!==gen) throw e;
                    const installed=await setupEngine("prompt",ctl.signal);
                    if(!current() || rev!==gen) return;
                    if(!installed) {
                        if(!groups.length) return finish();
                        source.selectedIndex=archives.length;
                        return changeSource();
                    }
                    checkLibrary();
                    info=await inspect();
                }
                if (!current() || rev!==gen) {info.dispose?.();return;}
                asset=info;
                el("view-tag").textContent="512 px  /  "+asset.runtime.label;
                graphSelect.replaceChildren(...info.graphs.map((g,i)=>new Option(g.label||g.url,i)));
                graphSelect.hidden=info.graphs.length<2;
                el("param-head").hidden=false;
                switchGraph();
            } catch(e) {if(current() && rev===gen) note(e.message,true);}
        }
        async function commit(exporting) {
            if (locked || !ready || (!exporting && !sendable)) return;
            const target=projects[project.selectedIndex];
            if (!exporting && !target) return;
            if (group) {
                try {checkLibrary();} catch(e) {note(e.message,true);return;}
                finish();return sendPbr(group,target);
            }
            lock(true);
            const ctl=task=new AbortController();
            try {
                const folder=exporting ? await choose(true) : null;
                if (!current() || (exporting && !folder)) return;
                checkLibrary();
                note(t("studio.baking",{size:size.selectedOptions[0].text}));
                const result=await Substance.render(asset,graph,preset.value,{...values},Number(size.value),ctl.signal);
                if (!current()) return;
                checkLibrary();
                const title=selection.item.name.replace(/\.sbsar$/i,"");
                if (exporting) {
                    const dir=await Substance.exportImages(result,folder,title,ctl.signal);
                    if(current()) note(t("studio.saved",{n:result.files.length,dir}));
                    return;
                }
                const rows=MaterialPlan.outputs(result.files,dx);
                const plan=MaterialPlan.build(rows,(role,op)=>EagleOctane.accepts(target.session,role,op));
                if (plan.conflicts.length || !Object.keys(plan.maps).length) throw new Error(t("studio.noImages"));
                const c4d=typeof target.session.engine==="number";
                if (c4d && plan.maps.displacement) plan.options.connectDisplacement=localStorage.getItem("surfaceBridge.c4d.connectDisplacement")==="true";
                const apply=localStorage.getItem("surfaceBridge.apply."+(c4d?"c4d":"blender"))==="true";
                submitted=true;close.disabled=true;note(t("plugin.creatingMaterial"));
                const response=await EagleOctane.send(title+" · "+result.key.slice(0,6),plan.maps,plan.options,null,"",target,apply);
                if (response.empty) throw new Error(t("studio.noImages"));
                const missed=Object.keys(MaterialPlan.build(rows).maps).filter(k=>!response.channels.includes(k));
                if (current()) note(t("studio.sent",{name:response.destination,n:response.channels.length})+
                    (response.heightAsBump?" · "+t("upgrade.bump"):"")+
                    (missed.length?" · "+t("studio.skipped")+missed.map(k=>TextureMaps.definitions[k][0]).join(", "):"")+
                    (apply && !response.applied?" · "+t("upgrade.noApply"):""));
            } catch(e) {if(current()) note(e.message,true);}
            finally {submitted=false;if(current()){close.disabled=false;lock(false);}}
        }
        source.replaceChildren(...choices.map((s,i)=>new Option(s.label,i)));
        source.hidden=choices.length<2;
        source.onchange=changeSource; graphSelect.onchange=switchGraph; preset.onchange=controls;
        el("param-reset").onclick=()=>{preset.selectedIndex=0;controls();};
        el("param-search").oninput=filterFields;
        el("studio-refresh").onclick=()=>refresh().catch(e=>note(e.message,true));
        project.onchange=actions;
        save.onclick=()=>commit(true);send.onclick=()=>commit(false);
        el("zoom-in").onclick=()=>viewer?.magnify(1.25);
        el("zoom-out").onclick=()=>viewer?.magnify(.8);
        el("reset-view").onclick=()=>viewer?.reset();
        const canvas=create("canvas");canvas.title=t("studio.hint");
        channels.querySelector("summary").title=t("studio.channelHint");
        el("surface").replaceChildren(canvas);
        close.disabled=false;lock(false);modal.showModal();
        note(t("studio.read"));
        el("studio-refresh").click();
        el("studio-title").textContent=name;
        covers.hidden=true;
        source.disabled=true;
        loadReference(choices[0].item);
        try {await loadViewer();if(current())viewer=createMaterialViewer(canvas,plugin,model.value);}
        catch { /* Image export and channel thumbnails are also available without WebGL. */ }
        if (current()) {source.disabled=false;await changeSource();}
    }
    return {open,choose,setupEngine,loadViewer};
})();
