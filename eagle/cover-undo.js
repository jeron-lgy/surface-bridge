const CoverUndo=(()=>{
    const fs=require("fs");
    const {image,archive,single,clean}=
        typeof CoverMatcher==="undefined"?require("./cover-matcher"):CoverMatcher;
    const {hash,files,read,write,current}=
        typeof CoverStore==="undefined"?require("./cover-store"):CoverStore;
    const history=()=>typeof CoverHistory==="undefined"?require("./cover-history"):CoverHistory;
    const folder=(...args)=>(typeof PreviewFolders==="undefined"?require("./preview-folders"):PreviewFolders).folder(...args);
    // Undo has a separate journal so a settings window never overwrites the
    // active watcher's in-memory move/cover records. Old receipts lack identity
    // data and cannot safely be reversed.
    function lastBatch(key,id) {
        const paths=files(key,id),state=read(paths.state,{});
        const list=Object.entries(state.moves || {}).filter(([,m])=>m.done && m.from===id && m.to===state.child);
        const latest=list.sort((a,b)=>b[1].at-a[1].at)[0]?.[1];
        if(!latest?.batch || !latest.token)return null;
        const journal=read(paths.undo,{});
        const rows=list.filter(([pid,m])=>m.batch===latest.batch && journal[pid]!==m.token);
        if(!rows.length)return null;
        return {child:state.child,rows,signature:hash(JSON.stringify(rows.map(([pid,m])=>[pid,m.token])))};
    }
    async function undo(key,id,signature,check,grid) {
        return history().exclusive(key,"undo:"+id,async()=>{
            const paths=files(key,id),batch=lastBatch(key,id),journal=read(paths.undo,{});
            const stale=()=>Error(SurfaceLocale.t("auto.changed"));
            if(!batch || batch.signature!==signature)throw stale();
            const {child,rows}=batch;
            let restored=0,skipped=0,failed=0;
            try {
                for(const [pid,m] of rows) {
                    check();
                    if(await folder(id,child)!==child)throw stale();
                    try {
                        await history().queued(key,m.archive,async()=>{
                            const [p,a]=await Promise.all([pid,m.archive].map(i=>eagle.item.getById(i)));
                            if(!p || !a || !single(p,child) || !single(a,id) || !image(p) || !archive(a) ||
                                !clean(p) || p.name!==m.imageName || a.name!==m.archiveName || p.filePath!==m.file ||
                                p.modifiedAt!==m.revision || history().read(key,a.id).locked ||
                                (await current(a))?.hash!==m.hash) {skipped++;return;}
                            const stat=await fs.promises.stat(p.filePath);
                            if(stat.size+"-"+stat.mtimeMs!==m.stamp ||
                                hash(await fs.promises.readFile(p.filePath))!==m.sourceHash) {skipped++;return;}
                            const latest=read(paths.state,{}).moves?.[pid];
                            if(latest?.token!==m.token || !latest.done) {skipped++;return;}
                            const fresh=await eagle.item.getById(pid);
                            if(!fresh || !single(fresh,child) || !clean(fresh) || fresh.name!==m.imageName ||
                                fresh.modifiedAt!==m.revision || fresh.filePath!==m.file || history().read(key,a.id).locked) {
                                skipped++;return;
                            }
                            check();
                            fresh.folders=[id];
                            await fresh.save();
                            const updated=await eagle.item.getById(pid);
                            if(!updated || !single(updated,id))throw stale();
                            grid?.moved(id,pid,true);
                            grid?.moved(child,pid);
                            journal[pid]=m.token;
                            write(paths.undo,journal);
                            restored++;
                        });
                    } catch(e){check();failed++;}
                }
            } finally {grid?.flush();}
            return {restored,skipped,failed};
        });
    }

    return {lastBatch,undo};
})();
if(typeof module!=="undefined")module.exports=CoverUndo;
