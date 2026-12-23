// Read real PNGs and covers; all writes stay under the temporary Electron profile.
const fs=require("fs"),path=require("path"),assert=require("node:assert/strict");
module.exports=async function({js,work,root}) {
    const rows=JSON.parse(fs.readFileSync(process.env.SB_PREVIEW_FOLDERS,"utf8")).map(i=>{
        const thumbnailPath=path.join(work,i.id+".png");
        if(i.ext==="sbsar")fs.copyFileSync(i.thumbnailPath,thumbnailPath);
        return {...i,thumbnailPath,folders:["parent"]};
    });
    const items=rows.filter(i=>i.ext==="sbsar");
    const result=await js("("+fixture.toString()+")("+JSON.stringify(rows)+","+JSON.stringify(path.join(root,"logo.png"))+")");
    console.log(result);
    assert.equal(result.moved,items.length);
    assert.equal(result.child,1);
    assert.equal(result.changed,true);
    assert.equal(result.protected,true);
    assert.equal(result.saved,items.length);
    assert.equal(result.writes,1);
    assert.equal(result.newSorted,true);
    assert.equal(result.late,true);
    assert.equal(result.redrop,items.length);
    assert.deepEqual(result.undo,{restored:items.length-3,skipped:3,failed:0});
    assert.equal(result.returned,items.length-3);
    assert.equal(result.blocked,true);
    assert.equal(result.settings,true);
};
async function fixture(rows,logo) {
    const fs=require("fs"),p=PreviewFolders,files=p.files("fixture","parent");
    const children=[],parent={id:"parent",name:"Textile",children,createdAt:100};
    let saved=0,writes=0;
    const again={id:"again",name:parent.name,children:[],createdAt:9000};
    eagle.folder={getById:async id=>id===parent.id?parent:again,createSubfolder:async id=>{
        const dest=id===parent.id?parent:again;
        const child={id:dest===parent?"child":"newPreview",name:"Preview"};
        dest.children.push(child);return child;
    }};
    eagle.item.get=async q=>rows.filter(i=>(!q.ext || q.ext===i.ext) && (!q.ids || q.ids.includes(i.id)) &&
        (!q.folders || q.folders.every(id=>i.folders.includes(id))));
    eagle.item.getById=async id=>{
        const item=rows.find(i=>i.id===id);
        return {...item,async save(){saved++;item.folders=this.folders;},
            async setCustomThumbnail(file){
                if(!item.thumbnailPath.startsWith(process.env.LOCALAPPDATA+require("path").sep))throw Error("Not a temporary cover");
                fs.copyFileSync(file,item.thumbnailPath);writes++;return true;
            }};
    };
    p.discovery("fixture",true,99);
    for(const row of rows)row.importedAt=101;
    const service=()=>p.create("fixture",()=>{},()=>false,()=>false);
    const s=service();
    await s.scan(rows.filter(i=>i.ext==="sbsar"));
    const moved=rows.filter(i=>i.folders.includes("child")).length;
    const original=rows.slice();
    const a=rows.find(i=>i.ext==="sbsar");
    const old=fs.readFileSync(a.thumbnailPath);
    rows.push({name:a.name+"_cover",filePath:logo,id:"cover",ext:"png",folders:["child"]});
    await s.scan();
    const changed=fs.readFileSync(a.thumbnailPath).equals(await StudioCovers.encodeFile(logo));
    const cover=rows.pop();
    await service().scan();
    if(!fs.readFileSync(a.thumbnailPath).equals(await StudioCovers.encodeFile(logo)))throw Error("Manual reverted");
    rows.push(cover);
    fs.writeFileSync(a.thumbnailPath,old);
    await service().scan();
    const result={moved,child:children.length,changed,protected:fs.readFileSync(a.thumbnailPath).equals(old),
        writes,saved,error:p.read(files.state,{}).error};
    let now=105,watcher;
    const service2=AutoCovers.create({storage:localStorage,library:()=>"fixture",acquire:async()=>true,
        getItems:async()=>rows.filter(i=>i.ext==="sbsar"),status:()=>{},now:()=>now,
        preview:(...args)=>watcher=p.create(...args)});
    try {
        await service2.tick();await watcher.scan();
        const fresh={...a,id:"new",name:"New",importedAt:106,thumbnailPath:a.thumbnailPath+".new.png"};
        const match={...cover,id:"newpicture",name:fresh.name,importedAt:106,folders:["parent"]};
        rows.push(fresh,match);now+=4000;
        await service2.tick();await watcher.scan();
        now+=3200;
        await service2.tick();await watcher.scan();
        result.newSorted=match.folders.join()==="child" && writes===2 && saved===moved+1;
        if(!result.newSorted)console.warn(JSON.stringify({writes,saved,folders:match.folders,state:p.read(files.state,{}).records.new}));
        const missing={...a,id:"generated",name:"Generated",thumbnailPath:a.thumbnailPath+".sphere.png"};
        rows.push(missing);
        fs.copyFileSync(a.thumbnailPath,missing.thumbnailPath);
        await watcher.written(missing,null,old);
        rows.push({...cover,id:"late",name:missing.name});
        await watcher.scan();
        result.late=writes===3 && p.read(files.state).records.generated.picture==="late" &&
            fs.readFileSync(missing.thumbnailPath).equals(await StudioCovers.encodeFile(logo));
    } finally {service2.stop();}
    // Recreate the service, then drop the whole folder with a new ID and no prior config.
    const restarted=AutoCovers.create({storage:localStorage,library:()=>"fixture",acquire:async()=>true,
        getItems:async()=>rows.filter(i=>i.ext==="sbsar").map(({id,name,ext})=>({id,name,ext})),
        status:()=>{},now:()=>now,preview:(...args)=>watcher=p.create(...args)});
    try {
        await restarted.tick();await watcher.scan();
        const batch=original.map(i=>({...i,id:"again"+i.id,folders:["again"],importedAt:now+1,
            thumbnailPath:i.thumbnailPath+".again.png"}));
        rows.push(...batch);
        for(let i=0;i<Math.ceil(moved/12)+2;i++){
            now+=4000;await restarted.tick();await watcher.scan();
        }
        const sorted=batch.filter(i=>i.ext==="png" && i.folders.join()==="newPreview");
        if(again.children.length!==1 || !batch.filter(i=>i.ext==="sbsar").every(i=>
            i.folders.join()==="again" && fs.existsSync(i.thumbnailPath)))throw Error("Reimport incomplete");
        result.redrop=sorted.length;
        // Simulate unrelated edits after the move. Undo must leave these alone.
        sorted[0].tags=["keep"];
        sorted[1].name+="-edited";
        sorted[2].folders.push("other");
        const receipt=p.lastBatch("fixture","again");
        result.undo=await p.undo("fixture","again",receipt.signature,()=>{});
        await watcher.scan();
        result.returned=sorted.filter(i=>i.folders.join()==="again").length;
        result.blocked=sorted.slice(0,3).every(i=>i.folders.includes("newPreview")) &&
            p.lastBatch("fixture","again").rows.length===3;
        // Click settings in the isolated Electron document. Never query a real grid.
        const key=EagleOctane.libraryKey(eagle.library.path),tmp=p.files(key,"again"),source=p.files("fixture","again");
        p.write(tmp.config,p.read(source.config));
        p.write(tmp.state,p.read(source.state));
        p.write(tmp.undo,p.read(source.undo));
        let selected=again,opened;
        const create=AutoCovers.create,refresh=EagleGrid.refresh;
        AutoCovers.create=()=>({enabled:()=>true,reset(){},stop(){}});
        eagle.folder.getSelected=async()=>[selected];
        eagle.folder.open=async id=>{opened=id;};
        EagleGrid.refresh=()=>({moved(){},flush(){}});
        try {
            window.start({path:require("path").dirname(logo)});
            await byId("manage").onclick();
            const undo=byId("preview-undo"),open=byId("preview-open"),note=byId("preview-note");
            if(undo.hidden || open.hidden)throw Error("Missing settings actions");
            await undo.onclick();
            if(!note.textContent.includes("3"))throw Error("Missing undo preflight");
            selected=parent;
            await undo.onclick();
            if(!note.textContent.includes("更改"))throw Error("Stale settings");
            selected=again;
            sorted[0].tags=[];
            await undo.onclick();await undo.onclick();
            if(!note.textContent.includes("已移回 1 张"))throw Error(note.textContent);
            await open.onclick();
            result.settings=opened==="newPreview" && sorted[0].folders.join()==="again";
        } finally {AutoCovers.create=create;EagleGrid.refresh=refresh;}
    } finally {restarted.stop();}
    return result;
}
