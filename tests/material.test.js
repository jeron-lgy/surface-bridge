const test=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs/promises");
const os=require("node:os");
const plan=require("../eagle/material-plan");
const s=require("../eagle/sbsar");
const tools=require("../eagle/integration-tools");
const covers=require("../eagle/studio-covers");

test("cover pairing uses Eagle folders, ignores unrelated textures and rejects ambiguity",()=>{
    const item={name:"织物_A-1.sbsar",folders:["a"]};
    const exact={name:"织物 A1",folders:["a","b"],ext:"png"};
    const preview={...exact,name:"织物 A1_preview",ext:"webp"};
    const ignored=[{...exact,folders:["b"]},{...exact,isDeleted:true},{...exact,name:"织物 A1_Normal"}];
    assert.equal(covers.match(item,ignored),null);
    assert.equal(covers.match(item,[...ignored,preview]),preview);
    assert.equal(covers.match(item,[preview,exact]),exact);
    assert.equal(covers.match(item,[preview,exact,{...exact,ext:"jpg"}]),null);
});

test("only an actual thumbnail protects the original item",async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),"sb-thumbnail-"));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const file=path.join(dir,"item_thumbnail.png");
    assert.equal(await covers.thumbnail({thumbnailPath:file}),null);
    await fs.writeFile(file,"existing");
    assert.equal(await covers.thumbnail({thumbnailPath:file}),file);
    assert.equal(await covers.thumbnail({thumbnailPath:file,filePath:file}),null);
});
test("preview dimensions may differ by channel, but requested export dimensions stay strict",()=>{
    function header(w,h) {
        const png=Buffer.alloc(45);
        png.write("89504e470d0a1a0a","hex");png.write("IHDR",12);
        png.writeUInt32BE(w,16);png.writeUInt32BE(h,20);
        return png;
    }
    assert.deepEqual(s.dimensions(header(4096,4096),512),{width:4096,height:4096});
    assert.deepEqual(s.dimensions(header(1024,256),512),{width:1024,height:256});
    assert.throws(()=>s.dimensions(header(4096,4096),2048));
    assert.throws(()=>s.dimensions(header(512,512),4096));
    assert.throws(()=>s.dimensions(header(0,16),512));
    assert.throws(()=>s.dimensions(header(8192,8192),512));
    assert.throws(()=>s.dimensions(Buffer.alloc(45),512));
});
test("preview cache keys separate archives, engines, graphs and presets and canonicalize numeric edits",()=>{
    const asset={digest:"a",runtime:{version:"3.1"}};
    const graph={url:"wood",inputs:[{id:"x",type:"FLOAT1"},{id:"y",type:"INTEGER1"}],presets:["B"]};
    const v={x:.5,y:2};
    const k=s.previewKey(asset,graph,"",v);
    assert.equal(k,s.previewKey(asset,graph,"",{y:"2",x:"0.500"}));
    assert.notEqual(k,s.previewKey(asset,graph,"B",v));
    assert.notEqual(k,s.previewKey(asset,graph,"",{...v,x:.7}));
    assert.notEqual(k,s.previewKey(asset,{...graph,url:"metal"},"",v));
    assert.notEqual(k,s.previewKey({...asset,digest:"b"},graph,"",v));
    assert.notEqual(k,s.previewKey({...asset,runtime:{version:"4"}} ,graph,"",v));
    assert.notEqual(k,s.previewKey(asset,graph,"",v,2048));
});
test("a stencil alone is never connected to a color socket or auto-sent",()=>{
    const rows=plan.outputs([{id:"stencil",usages:["mask"],path:"mask.png"}],false);
    assert.deepEqual(plan.build(rows).maps,{});
});
test("Proxy selection respects exclusions and recognizes HTTPS, HTTP, SOCKS and plain host:port",async()=>{
    const detect=env=>tools.detectProxy(new AbortController().signal,env);
    const proxy={HTTPS_PROXY:"http://127.0.0.1:7890",HTTP_PROXY:"localhost:9000"};
    assert.equal((await detect(proxy)).proxy,"http://127.0.0.1:7890/");
    assert.equal((await detect({http_proxy:"localhost:7891"})).proxy,"http://localhost:7891/");
    assert.equal((await detect({ALL_PROXY:"socks5h://localhost:1080"})).route,"environment");
    assert.equal((await detect({https_proxy:"https://localhost:9090"})).route,"environment");
    for(const no_proxy of ["*",".adobe.com","download.adobe.com:443","localhost,*.adobe.com"])
        assert.deepEqual(await detect({...proxy,no_proxy}),{route:"direct"});
    assert.equal((await detect({...proxy,NO_PROXY:"notadobe.com"})).route,"environment");
    await assert.rejects(detect({HTTPS_PROXY:"file:///tmp/wrong"}));
});
test("Adobe download rejects redirects, truncated, oversized and modified data before installation",async t=>{
    const https=require("node:https"), {Readable}=require("node:stream");
    const original=https.get;
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),"sb-download-"));
    const previous=process.env.LOCALAPPDATA;
    const bypass=process.env.no_proxy;
    process.env.no_proxy="download.adobe.com";
    process.env.LOCALAPPDATA=dir;
    t.after(async()=>{
        https.get=original;
        if(bypass===undefined) delete process.env.no_proxy;
        else process.env.no_proxy=bypass;
        if(previous===undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA=previous;
        await fs.rm(dir,{recursive:true,force:true});
    });
    let calls=0, response;
    https.get=(url,opts,cb)=>{
        calls++;
        assert.equal(url,tools.url);
        const stream=Readable.from([Buffer.alloc(response.size)]);
        Object.assign(stream,{statusCode:response.status,headers:response.headers||{}});
        cb(stream);
        return {once(){},setTimeout(){}};
    };
    const stopped=new AbortController();
    stopped.abort();
    await assert.rejects(tools.downloadAndInstall(stopped.signal,()=>{}),{name:"AbortError"});
    assert.equal(calls,0);
    for(response of [{status:302,size:0,headers:{location:"https://example.org"}},
        {status:200,size:64},{status:200,size:12993833},{status:200,size:12993832}]) {
        const progress=[];
        await assert.rejects(tools.downloadAndInstall(new AbortController().signal,p=>progress.push(p)),
            /Adobe|Integration Tools/);
        if(response.size===12993832) assert.deepEqual(progress,[0,100,null]);
        assert.deepEqual(await fs.readdir(dir),[]);
    }
    assert.equal(calls,4);
});
test("the editor can distinguish a missing engine from a bad archive",async()=>{
    const signal=new AbortController().signal;
    await assert.rejects(s.inspect(path.resolve("oak.sbsar"),"",path.resolve("missing.exe"),signal),
        {code:"SB_ENGINE_MISSING"});
    await assert.rejects(s.inspect(path.resolve("oak.png"),"",null,signal),e=>e.code!=="SB_ENGINE_MISSING");
});
test("Integration Tools maps typed fields, embedded presets and image usages to the common editor",()=>{
    const [graph]=tools.describe({graphs:[{
        packageUrl:"pkg://wood",label:"Wood",
        inputs:[{identifier:"finish",type:"integer",guiWidget:"ComboBox",value:1,
            enumValues:[{first:1,second:"Gloss"}]},
            {identifier:"tint",type:"float3",value:[0.25,0.10000000149,0.7],guiWidget:"Color"}],
        outputs:[{type:"image",identifier:"top",defaultChannelUse:"baseColor"},{type:"float",identifier:"scale"}],
        presets:[{embedded:true,index:0,label:"Default"},{embedded:false,index:1,label:"external"},
            {embedded:true,index:2,label:"Crown Cut",value:'<presetinput value="0" identifier="finish" />'}]
    }]});
    assert.deepEqual(graph.presets,["Crown Cut"]);
    assert.equal(graph.defaults["Crown Cut"].finish,"0");
    assert.deepEqual(graph.inputs[0].choices,[["1","Gloss"]]);
    assert.equal(graph.inputs[1].initial,"0.25,0.1,0.7");
    assert.deepEqual(graph.outputs,[{id:"top",usage:"baseColor"}]);
    assert.deepEqual(s.settings(graph,"Crown Cut",{finish:1,tint:"0,1,1"},1024).slice(-4),
        ["--set-value","finish@1","--set-value","tint@0,1,1"]);
});
test("Integration Tools refuses an invalid archive even with the expected size, and an incomplete engine",async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),"sb-tools-"));
    t.after(()=>fs.rm(dir,{force:true,recursive:true}));
    const zip=path.join(dir,"bad.zip"),exe=path.join(dir,tools.binary);
    await fs.writeFile(zip,"not a zip");
    await assert.rejects(tools.install(zip),/Integration Tools/);
    await fs.truncate(zip,12993832);
    await assert.rejects(tools.install(zip),/Integration Tools/);
    await fs.writeFile(exe,"not an engine");
    await assert.rejects(tools.locate(exe),/Integration Tools/);
    assert.equal(await tools.locate(path.join(dir,"sbsrender.exe")),null);
});
const example="GRAPH-URL pkg://oak\n INPUT $outputsize INTEGER2\n INPUT roughness FLOAT1\n INPUT tint FLOAT3\n INPUT cuts INTEGER1\n OUTPUT top baseColor\n PRESET A light oak\nGRAPH-URL pkg://other\n OUTPUT side normal";
test("Substance graphs, presets with spaces and typed overrides are kept separate",()=>{
    const graphs=s.parseInfo(example);
    assert.equal(graphs.length,2);
    assert.deepEqual(graphs[0].presets,["A light oak"]);
    assert.deepEqual(graphs[1].outputs,[{id:"side",usage:"normal"}]);
    const args=s.settings(graphs[0],"A light oak",{tint:"1,0.2,0",roughness:".7"},2048);
    assert.deepEqual(args,["--input-graph","pkg://oak","--use-preset","A light oak",
        "--set-value","$outputsize@11,11","--set-value","roughness@0.7","--set-value","tint@1,0.2,0"]);
    assert.deepEqual(s.settings(graphs[0],"",{},512).slice(-2),["--set-value","$outputsize@9,9"]);
    for (const invalid of [{roughness:"NaN"},{roughness:""},{tint:"1,2"},{tint:"1,,3"},{cuts:"4.5"},{other:2},{$outputsize:8}])
        assert.throws(()=>s.settings(graphs[0],"",invalid,512));
    assert.throws(()=>s.settings(graphs[0],"Bad preset",{},512));
    assert.throws(()=>s.parseInfo("GRAPH-URL pkg://xx\n OUTPUT ../file color"));
});
test("SBSAR use metadata beats names and resolves duplicate workflows",()=>{
    const files=["baseColor","diffuse","metallic","normal","glossiness","roughness","specular","height","ambientOcclusion"]
        .map((use,i)=>({id:"output"+i,path:i+".png",usages:[use]}));
    const p=plan.build(plan.outputs(files,true));
    assert.deepEqual(p.maps,{albedo:"0.png",metallic:"2.png",normal:"3.png",roughness:"5.png",displacement:"7.png",ao:"8.png"});
    assert.deepEqual(p.options,{normal:"flipY"});
    assert.deepEqual(p.conflicts,[]);
    assert.equal(plan.build(plan.outputs([...files,files[0]],false)).conflicts.length,1);
    assert.equal(plan.build(plan.outputs([files[1],files[4]],false)).options.roughness,"invert");
});
test("mixed selections preserve distinct PBR sizes and individual archives",()=>{
    const rows=[512,2048].map(width=>({role:"albedo",item:{width,filePath:width+".png",name:"wood"}}));
    rows.push({item:{filePath:"a.SBSAR"}},{item:{filePath:"b.sbsar"}},{item:{filePath:"old.sbsar",isDeleted:true}});
    const {groups,archives}=plan.sources(rows);
    assert.deepEqual(archives.map(i=>i.filePath),["a.SBSAR","b.sbsar"]);
    assert.deepEqual(groups.map(g=>g.size),[2048,512]);
});
test("output parser accepts log prefixes, rejects unrelated files and path escapes",()=>{
    const [g]=s.parseInfo(example);
    const dir=path.resolve("job");
    const log=(id,file)=>'[INFO] device 0\n'+JSON.stringify([{outputs:[
        {identifier:id,type:"image",value:path.join(dir,file)}]}]);
    assert.deepEqual(s.parseResult(log("top","top.png"),dir,g)[0].usages,["baseColor"]);
    assert.throws(()=>s.parseResult(log("top","../top.png"),dir,g));
    assert.throws(()=>s.parseResult(log("other","other.png"),dir,g));
});
test("exporting twice never replaces previous files",async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),"sb-export-"));
    t.after(()=>fs.rm(dir,{force:true,recursive:true}));
    const file=path.join(dir,"input.png");
    await fs.writeFile(file,"one");
    const job={key:"abcd",files:[{name:"output.png",path:file}]};
    const exportOne=()=>s.exportImages(job,dir,"wood",new AbortController().signal);
    const a=await exportOne();
    await fs.writeFile(file,"two");
    const b=await exportOne();
    assert.notEqual(a,b);
    assert.equal(await fs.readFile(path.join(a,"output.png"),"utf8"),"one");
    assert.equal(await fs.readFile(path.join(b,"output.png"),"utf8"),"two");
});
