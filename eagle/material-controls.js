const MaterialControls=(()=>{
    const el=id=>document.getElementById(id), t=SurfaceLocale.t;
    const create=(tag,text)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;return node;};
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

    return {choose,setupEngine,fieldControl};
})();
if(typeof module!=="undefined")module.exports=MaterialControls;
