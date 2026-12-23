const PreviewSettings=(()=>{
    let previewGeneration=0;
    async function bind({el,t,libraryKey,autoCovers,pluginPath,readSelection,receiverDialog}) {
        const generation=++previewGeneration;
        const options=el("preview-options"),toggle=el("preview-enabled"),button=el("preview-organize");
        const key=libraryKey(),note=el("preview-note");
        options.hidden=true;
        if(!key)return;
        const grid=el("preview-refresh");
        grid.checked=localStorage.getItem("surfaceBridge.gridRefresh")!=="false";
        grid.onchange=()=>localStorage.setItem("surfaceBridge.gridRefresh",String(grid.checked));
        void BridgeMaintenance.bind(key,()=>{
            if(key!==libraryKey() || generation!==previewGeneration)throw Error(t("linked.wrongLibrary"));
        },el,t);
        const retry=el("covers-retry");
        retry.disabled=!autoCovers?.enabled();
        retry.onclick=()=>{
            if(key!==libraryKey() || generation!==previewGeneration)return;
            try {el("auto-status").textContent=t("auto.retrying",{n:autoCovers.retry()});}
            catch(e){el("auto-status").textContent=e.message;}
        };
        if(!autoCovers || !eagle.folder?.getSelected)return;
        const discover=el("preview-discover");
        try {discover.checked=PreviewFolders.discovery(key).enabled;}
        catch(e) {
            discover.checked=false;
            BridgeMaintenance.record(key,"settings","discovery",e);
            el("auto-status").textContent=t("auto.invalidSettings");
        }
        discover.onchange=()=>{
            if(key===libraryKey())PreviewFolders.discovery(key,discover.checked);
        };
        const selected=await readSelection();
        if(generation!==previewGeneration || selected.length!==1 || key!==libraryKey() || PreviewFolders.isPreview(selected[0]))return;
        const {id,name}=selected[0],paths=PreviewFolders.files(key,id);
        let cfg;
        try {cfg=PreviewFolders.readConfig(key,id);}
        catch(e) {
            BridgeMaintenance.record(key,"settings",id,e);
            el("auto-status").textContent=t("auto.invalidFolder",{name});
            return;
        }
        let pending=null,undoPlan=null;
        const undo=el("preview-undo"),open=el("preview-open");
        const check=()=>{
            if(key!==libraryKey())throw Error(t("linked.wrongLibrary"));
            if(generation!==previewGeneration)throw Error(t("auto.changed"));
        };
        const currentFolder=async()=>{
            const active=await readSelection();
            check();
            if(active.length!==1 || active[0].id!==id)throw Error(t("auto.changed"));
        };
        const reset=()=>{
            pending=undoPlan=null;
            button.textContent=t("auto.organize");
            undo.textContent=t("auto.undo");
            undo.hidden=!PreviewFolders.lastBatch(key,id);
        };
        function disable(value) {
            open.disabled=undo.disabled=toggle.disabled=button.disabled=value;
        }
        options.hidden=false;
        disable(false);
        open.hidden=true;
        el("preview-label").textContent=t("auto.preview",{name});
        toggle.checked=!!cfg?.enabled;
        note.textContent=t("auto.previewHint");
        reset();
        const getChild=()=>PreviewFolders.folder(id,PreviewFolders.read(paths.state,{})?.child);
        open.onclick=async()=>{
            try {
                await currentFolder();
                const child=await getChild();
                if(!child)throw Error(t("auto.changed"));
                check();
                await eagle.folder.open(child);
                receiverDialog.close();
            } catch(e){note.textContent=e.message;}
        };
        undo.onclick=async()=>{
            disable(true);
            try {
                await currentFolder();
                const batch=PreviewFolders.lastBatch(key,id);
                if(!batch)throw Error(t("auto.changed"));
                if(undoPlan!==batch.signature) {
                    reset();undoPlan=batch.signature;
                    note.textContent=t("auto.undoReview",{n:batch.rows.length,name});
                    undo.textContent=t("auto.undoConfirm");
                    return;
                }
                note.textContent=t("auto.undoing");
                const grid=EagleGrid.refresh(check,()=>false,{pluginPath});
                const result=await PreviewFolders.undo(key,id,undoPlan,check,grid);
                note.textContent=t("auto.undone",result);
                reset();
            } catch(e){reset();note.textContent=e.message;}
            finally {disable(false);}
        };
        async function configure(organize) {
            disable(true);
            try {
                undoPlan=null;undo.textContent=t("auto.undo");
                await currentFolder();
                if(!autoCovers.enabled() && (organize || toggle.checked))throw Error(t("auto.off"));
                const rows=await eagle.item.get({folders:[id]});
                await currentFolder();
                const next=PreviewFolders.configuration(key,id,rows,organize);
                if(organize) {
                    const n=Object.keys(next.existing).length;
                    const signature=JSON.stringify(Object.entries(next.existing).sort());
                    if(!n || pending!==signature) {
                        pending=signature;
                        note.textContent=t("auto.review",{n,name});
                        button.textContent=t(n?"auto.confirm":"auto.organize");
                        return;
                    }
                }
                next.enabled=organize || toggle.checked;
                PreviewFolders.write(paths.config,next);
                pending=null;
                button.textContent=t("auto.organize");
                note.textContent=t(next.enabled?"auto.watching":"auto.stopped",{name});
            } catch(e){note.textContent=e.message;}
            finally {
                disable(false);
                toggle.checked=!!PreviewFolders.read(paths.config,null)?.enabled;
            }
        }
        toggle.onchange=()=>{pending=null;button.textContent=t("auto.organize");void configure(false);};
        button.onclick=()=>configure(true);
        try {
            const child=await getChild();
            if(generation===previewGeneration && key===libraryKey() && child)open.hidden=false;
        } catch {if(generation===previewGeneration)note.textContent=t("auto.invalidPreview");}
    }
    return {bind};
})();
if(typeof module!=="undefined")module.exports=PreviewSettings;
