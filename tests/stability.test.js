const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const P=require("../eagle/preview-folders"),H=require("../eagle/cover-history");
const A=require("../eagle/auto-covers"),M=require("../eagle/cover-matcher");
const maintenance=require("../eagle/maintenance"),S=require("../eagle/sbsar"),grid=require("../eagle/grid");
test("a simulated day of 1000 folders stays bounded and audits quiet folders",()=>{
    let clock=0;
    const scheduler=require("../eagle/preview-scheduler").create(()=>clock);
    const folders=Array.from({length:1000},(_,i)=>({id:"c"+i,action:"enabled"}));
    const counts=new Map();
    for(;clock<86400000;clock+=10000) {
        scheduler.mark("hot");
        scheduler.mark("c0");
        const selected=scheduler.select(folders);
        assert.ok(selected.length<=8);
        assert.equal(selected[0],"c0");
        for(const id of selected){
            scheduler.begin(id);scheduler.finish(id);
            counts.set(id,(counts.get(id)||0)+1);
        }
    }
    assert.equal(counts.size,1000);
    assert.ok(Math.min(...counts.values())>=60);
});
function fixture(t) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"sb-stability-")),prev=process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA=root;
    const write=(name,data)=>{const f=path.join(root,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,data);return f;};
    const a={id:"a",name:"AB",ext:"sbsar",folders:["p"],filePath:write("AB.sbsar","asset"),
        thumbnailPath:path.join(root,"thumb.png"),importedAt:101,
        async setCustomThumbnail(f){fs.copyFileSync(f,this.thumbnailPath);return true;}};
    const p={id:"image",name:"AB",ext:"png",folders:["p"],filePath:write("AB.png","photo"),
        async save(){p.folders=this.folders;}};
    const rows=[a,p],children=[];
    global.eagle={item:{getById:async id=>({...rows.find(i=>i.id===id)}),
        get:async q=>rows.filter(i=>(!q.folders || q.folders.some(id=>i.folders.includes(id))) && (!q.ids || q.ids.includes(i.id)))},
        folder:{getById:async id=>({id,name:"Fabric",children}),createSubfolder:async()=>{
            const c={id:"child",name:"Preview"};children.push(c);return c;
        }}};
    global.MaterialPlan=require("../eagle/material-plan");
    global.SurfaceLocale={t:key=>key};
    global.StudioCovers={...require("../eagle/studio-covers"),encodeFile:file=>fs.promises.readFile(file)};
    t.after(()=>{
        for(const key of ["eagle","MaterialPlan","SurfaceLocale","StudioCovers"])delete global[key];
        if(prev)process.env.LOCALAPPDATA=prev;else delete process.env.LOCALAPPDATA;
        fs.rmSync(root,{recursive:true,force:true});
    });
    return {a,p,rows,root,write};
}
test("strict unattended matching distinguishes AB and A-B and rejects duplicates",t=>{
    const {a,p}=fixture(t),b={...a,id:"b",name:"A-B"};
    const plans=M.automatic([a,b],[a,b,p]);
    assert.equal(plans.get("a").source.id,p.id);
    assert.equal(plans.get("b").source,undefined);
    assert.equal(M.automatic([a],[p,{...a,id:"other"}]).get("a").source,undefined);
    assert.equal(M.automatic([a],[p,{...p,id:"two"}]).get("a").source,undefined);
    assert.equal(M.automatic([a],[{...p,folders:["p","q"]}]).get("a").source,undefined);
});
test("in-flight automatic writes serialize with locking and manual replacements",async t=>{
    const {a}=fixture(t);
    let start,release;
    const entered=new Promise(r=>start=r),gate=new Promise(r=>release=r);
    const set=a.setCustomThumbnail;
    a.setCustomThumbnail=async function(file){start();await gate;return set.call(this,file);};
    const service=A.create({storage:{getItem:()=>null,setItem(){}},library:()=>"lib",getItems:async()=>[a],
        now:()=>100,acquire:async()=>true,status(){}});
    t.after(()=>service.stop());
    const running=service.tick();
    await entered;
    let locked=false;
    const user=H.lock("lib",a,true,()=>{}).then(()=>{locked=true;});
    await new Promise(r=>setImmediate(r));
    assert.equal(locked,false);
    release();await Promise.all([running,user]);
    const record=H.read("lib",a.id);
    assert.equal(record.locked,true);
    assert.equal(record.managed,H.hash(fs.readFileSync(a.thumbnailPath)));
    await H.lock("lib",a,false,()=>{});
    const saved=await H.commit({key:"lib",item:a,bytes:Buffer.from("manual"),expected:record.managed,manual:true,check(){}});
    await assert.rejects(H.commit({key:"lib",item:a,bytes:Buffer.from("late"),expected:saved.hash,check(){}}),/locked/);
    assert.equal(fs.readFileSync(a.thumbnailPath,"utf8"),"manual");
});
test("late companion replaces only verified generated spheres, preserving history",async t=>{
    const {a,p,write}=fixture(t);
    const files=P.files("lib","p");
    P.write(files.config,P.configuration("lib","p",[],false));
    const srv=P.create("lib",()=>{},()=>false,()=>false);
    write("thumb.png","sphere");
    await srv.written(a,null,Buffer.from("sphere"));
    write("thumb.png","user");
    await srv.scan();
    assert.equal(fs.readFileSync(a.thumbnailPath,"utf8"),"user");
    assert.deepEqual(p.folders,["p"]);
    write("thumb.png","sphere");
    await H.lock("lib",a,true,()=>{});
    const restart=()=>P.create("lib",()=>{},()=>false,()=>false).scan();
    await restart();assert.deepEqual(p.folders,["p"]);
    await H.lock("lib",a,false,()=>{});
    await restart();
    assert.deepEqual(p.folders,["child"]);
    assert.equal(fs.readFileSync(a.thumbnailPath,"utf8"),"photo");
    assert.equal((await H.backup("lib","a",H.read("lib","a").previous)).bytes.toString(),"sphere");
});
test("malformed but parseable metadata cannot enable a folder or unlock a cover",async t=>{
    const {a,p,write}=fixture(t);
    const cfg=P.configuration("lib","p",[],false);
    P.write(P.files("lib","p").config,{...cfg,enabled:"false"});
    const srv=P.create("lib",()=>{},()=>false,()=>false);
    write("thumb.png","photo");
    await srv.scan();
    assert.deepEqual(p.folders,["p"]);
    const index=H.paths("lib",a.id).index;
    P.write(index,{locked:0});
    await assert.rejects(H.lock("lib",a,false,()=>{}));
    assert.deepEqual(P.read(index),{locked:0});
    await assert.rejects(maintenance.inspect("lib",()=>{},true));
});
test("corrupt first configuration is isolated; idle scans avoid every folder query",async t=>{
    fixture(t);
    const corrupted=P.files("lib","a").config;
    P.write(corrupted,{});fs.writeFileSync(corrupted,"{");
    for(let i=0;i<100;i++)P.write(P.files("lib","f"+i).config,P.configuration("lib","f"+i,[],false));
    let queries=0,time=0;
    global.eagle.folder.getById=async id=>{queries++;return {id,name:"Fabric",children:[{id:"c"+id,name:"Preview"}]};};
    global.eagle.item.get=async()=>{queries++;return [];};
    const srv=P.create("lib",()=>{},()=>false,()=>false,null,()=>time);
    t.mock.method(console,"warn",()=>{});
    await srv.scan();assert.equal(queries,300);
    queries=0;
    for(let i=0;i<10;i++){time+=3000;await srv.scan([],true);}
    assert.equal(queries,0);
    await srv.scan([{id:"new",folders:["f22"]}],true);
    assert.equal(queries,3);
    queries=0;time+=61000;
    await srv.scan([],true);assert.equal(queries,24);
    assert.equal(fs.readFileSync(corrupted,"utf8"),"{");
});
test("export fails cleanly on missing channels, digest mismatch and cancellation",async t=>{
    const {root,p}=fixture(t);
    const file={name:"first.png",path:p.filePath};
    const before=fs.readdirSync(root);
    for(const second of [{name:"missing.png",path:path.join(root,"missing")},{...file,name:"second.png",digest:"bad"},
        {...file,name:"../outside.png"}]) {
        await assert.rejects(S.exportImages({files:[file,second],key:"abcd"},root,"Fabric",new AbortController().signal));
        assert.deepEqual(fs.readdirSync(root),before);
    }
    let calls=0;
    await assert.rejects(S.exportImages({files:[file],key:"abcd"},root,"Fabric",{
        throwIfAborted(){if(++calls===3)throw Error("cancel");}
    }),/cancel/);
    assert.deepEqual(fs.readdirSync(root),before);
});
test("maintenance never prunes project textures, active history, unrelated files or recent previews",async t=>{
    const {write}=fixture(t),digest="d".repeat(64),other="a".repeat(64);
    const old=file=>{fs.utimesSync(file,new Date(0),new Date(0));return file;};
    const make=(dir,name)=>write("EagleMaterialBridgeV2/"+dir+"/"+name+".png","data");
    const project=old(make("Materials",digest)),foreign=old(make("PreviewCovers","other"));
    const preview=old(make("PreviewCovers",digest)),recent=make("PreviewCovers",other);
    const keep=old(make("PreviewFolders/lib/history",digest)),drop=old(make("PreviewFolders/lib/history",other));
    P.write(H.paths("lib","a").index,{previous:digest});
    maintenance.record("lib","cover","a",Error("private path"));
    const summary=await maintenance.inspect("lib",()=>{},true);
    assert.equal(summary.removed,8);
    for(const f of [keep,foreign,recent,project])assert.ok(fs.existsSync(f));
    for(const f of [preview,drop])assert.ok(!fs.existsSync(f));
    assert.ok(!JSON.stringify(summary.events).includes("private path"));
});
test("deep grid uses the observed window and avoids an unsafe large scroll",()=>{
    const view=grid.parseView("ready 1-1024-800-96 -20000 800 1200 700\nfirst 8\nchosen 122");
    assert.equal(grid.planView(view,new Map([["gone",false]]),["chosen"]).position.start,573);
    assert.equal(grid.planView(view,new Map(Array.from({length:140},(_,i)=>[i,false])),[]),null);
    assert.equal(grid.parseView("ready 1-1024-800-96 -20000 800 800 900\na 10"),null);
});
