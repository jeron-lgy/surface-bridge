const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const P=require("../eagle/preview-folders");
const make=(id,name,ext="png",folder="p")=>({id,name,ext,folders:[folder]});
const a=make("archive","linen","sbsar"),local=make("original","linen");
const child=make("picture","linen","png","c"),cover=make("manual","linen_cover","jpg","c");

test("whole-folder import survives restart and a new ID, respects opt-outs and never adopts old names",async t=>{
    const base=fs.mkdtempSync(path.join(os.tmpdir(),"sb-redrop-")),prev=process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA=base;
    t.after(()=>{
        if(prev)process.env.LOCALAPPDATA=prev;else delete process.env.LOCALAPPDATA;
        delete global.eagle;delete global.StudioCovers;
        fs.rmSync(base,{recursive:true,force:true});
    });
    let writes=0,creates=0;
    const parents=new Map(["old","disabled","new","second","future","reserved"].map(id=>
        [id,{id,name:id==="reserved"?"Preview":"编织",createdAt:id==="old"?99:101,children:[]}]));
    const rows=[];
    for(const id of parents.keys())for(const ext of ["sbsar","png"]){
        const row={...make(id+ext,"布料",ext,id),importedAt:110,filePath:path.join(base,id+ext)};
        fs.writeFileSync(row.filePath,"same");
        rows.push(row);
    }
    global.eagle={folder:{getById:async id=>parents.get(id),createSubfolder:async id=>{
        creates++;const f={id:id+"Child",name:"Preview"};parents.get(id).children.push(f);return f;
    }},item:{get:async q=>q.ext?incoming:rows.filter(i=>q.folders.every(id=>i.folders.includes(id))),
        getById:async id=>{const r=rows.find(i=>i.id===id);return {...r,async save(){writes++;r.folders=this.folders;}};}}};
    global.StudioCovers={thumbnail:async i=>i.filePath,encodeFile:f=>fs.promises.readFile(f)};
    const key="w",open=()=>P.create(key,()=>{},()=>false,()=>false);
    P.discovery(key,true,100);
    P.write(P.files(key,"disabled").config,{id:"disabled",enabled:false});
    const incoming=rows.filter(i=>i.ext==="sbsar" && !["future","second"].includes(i.folders[0]));
    await open().scan(incoming.map(({id})=>({id})));
    assert.equal(creates,1);
    assert.equal(writes,1);
    assert.deepEqual(rows.find(i=>i.id==="newpng").folders,["newChild"]);
    assert.equal(P.read(P.files(key,"disabled").config).enabled,false);
    for(const id of ["old","reserved"])assert.equal(fs.existsSync(P.files(key,id).config),false);
    const restarted=open();
    await restarted.scan(incoming);assert.equal(writes,1);
    const item=rows.find(i=>i.id==="secondsbsar");
    await restarted.prefer(new Map([[item.id,{item}]]),rows);
    await restarted.scan();assert.equal(creates,2);
    P.discovery(key,false,104);
    await open().scan(rows.filter(i=>i.ext==="sbsar"));assert.equal(creates,2);
    P.discovery(key,true,120);
    await open().scan(rows.filter(i=>i.ext==="sbsar"));assert.equal(creates,2);
});
test("multiple categories are queried individually on Eagle's all-folders API",async t=>{
    const other=make("wool","wool","png","other");
    global.eagle={item:{get:async q=>[local,other].filter(i=>q.folders.every(id=>i.folders.includes(id)))}};
    t.after(()=>{delete global.eagle;});
    const rows=await require("../eagle/studio-covers").siblings([a,make("b","wool","sbsar","other")]);
    assert.deepEqual(rows,[local,other]);
});
test("Preview matches direct children only, explicit manual wins over original",()=>{
    const rows=[a,local,child,cover,make("foreign","linen_cover","png","other")];
    const m=P.index(rows,"p","c").get(a.id);
    assert.equal(m.pic,cover);
    assert.equal(m.original,child);
    assert.equal(P.index([a,child],"p","c").get(a.id).pic,child);
    assert.equal(P.index([a,local],"p").get(a.id).pair,local);
    assert.equal(P.index([a,{...local,name:"li_nen"}],"p").get(a.id).pair,null);
});
test("ambiguous matches and protected originals are excluded from organization",()=>{
    for(const extra of [{tags:["keep"]},{comments:[{}]},{annotation:"note"},{star:1},{folders:["p","other"]}])
        assert.deepEqual(P.configuration("lib","p",[a,{...local,...extra}],true).existing,{});
    for(const row of [make("other","linen","sbsar"),make("duplicate","linen","jpg")])
        assert.deepEqual(P.configuration("lib","p",[a,local,row],true).existing,{});
    assert.equal(P.index([a,cover,{...cover,id:"another"}],"p","c").size,0);
    assert.equal(P.index([a,cover,make("other","linen_cover","sbsar")],"p","c").size,0);
});
test("new paired import moves only after receipt; paused move recovers; missing child stops service",async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"sb-preview-"));
    const before=process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA=dir;
    t.after(()=>{
        if(before)process.env.LOCALAPPDATA=before;else delete process.env.LOCALAPPDATA;
        delete global.eagle;delete global.StudioCovers;
        fs.rmSync(dir,{recursive:true,force:true});
    });
    const paths=P.files("lib","p");
    const source=path.join(dir,"source.png"),thumb=path.join(dir,"thumb.png");
    fs.writeFileSync(source,"image");fs.copyFileSync(source,thumb);
    const asset={...a,filePath:"a.sbsar",thumbnailPath:thumb},photo={...local,filePath:source};
    let saves=0,interrupted=true,paused=false;
    const parent={id:"p",name:"Fabrics",children:[]};
    global.eagle={folder:{getById:async()=>parent,createSubfolder:async()=>{
        const entry={id:"c",name:"Preview"};parent.children.push(entry);return entry;
    }},item:{get:async()=>[asset,photo],getById:async id=>id===a.id?asset:{...photo,
        async save(){if(interrupted)throw Error("offline");photo.folders=this.folders;saves++;}}}};
    global.StudioCovers={thumbnail:async i=>i.thumbnailPath,encodeFile:file=>fs.promises.readFile(file)};
    P.write(paths.config,P.configuration("lib","p",[],false));
    const service=()=>P.create("lib",()=>{},()=>false,()=>paused);
    const s=service();
    await s.scan();
    assert.equal(parent.children.length,0);
    await s.written(asset,source,fs.readFileSync(source));
    await s.scan();
    assert.equal(parent.children.length,1);
    assert.equal(saves,0);
    assert.deepEqual(photo.folders,["p"]);
    interrupted=false;paused=true;
    await s.scan();assert.equal(saves,0);
    paused=false;
    await service().scan();
    assert.deepEqual(photo.folders,["c"]);
    assert.equal(saves,1);
    photo.folders=["p"];
    await service().scan();assert.equal(saves,1);
    parent.children=[];
    await service().scan();assert.equal(parent.children.length,0);
});
