const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Exercise the actual panel handlers without launching Eagle or touching open projects.
function panel(items, children = []) {
    const html = fs.readFileSync(path.resolve(__dirname, "../eagle/index.html"), "utf8");
    const element = () => ({
        setAttribute(k,v){this[k]=v;},click(){return this.onclick();},add(node){this.children.push(node);},
        classList:{toggle(){}}, showModal(){this.open=true;}, close(){this.open=false;},
        children:[], dataset:{}, addEventListener(){}, querySelector(key){return this[key] ??= element();},
        replaceChildren(...nodes){this.children=nodes;}, append(...nodes){this.children.push(...nodes);}
    });
    const controls = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],element()]));
    const calls = [], preferences = new Map(), body=element();
    const folder = {id:"root",name:"Steel",children};
    let run, getPicture;
    const context = {
        setInterval:()=>1, clearInterval(){}, require, Option:class {},
        SurfaceReceivers:{backupRoot:()=>__dirname,installations:async()=>[]},
        document:{getElementById:id=>controls[id],createElement:element,body},
        window:{addEventListener(key,handler){this[key]=handler;}}, setTimeout, clearTimeout,
        SurfaceLocale:require("../eagle/locale"),TextureMaps:require("../eagle/matching"),
        EagleSelection:require("../eagle/eagle-selection"),
        MaterialPlan:require("../eagle/material-plan"),
        BridgeResources:require("../eagle/resources"),
        createMaterialPicker(...args) {
            getPicture=args[3];
            return require("../eagle/picker")(...args);
        },
        localStorage:{getItem:k=>preferences.get(k),setItem:(k,v)=>preferences.set(k,v)},
        EagleGrid:{...require("../eagle/grid"),read:async()=>["Steel"]},
        EagleOctane:{
            ...require("../eagle/sender"),
            selectTarget:async()=>({session:{engine:"CYCLES",tracking:1,selection:"obj",capabilities:{albedo:[""],normal:[""]}}}),
            identify:async(library,folder,size)=>({library,folder,size}),
            async send(name,maps,ops,choose,pref,target,apply,tracking) {
                calls.push({maps,apply,tracking,ops});
                return {name,channels:Object.keys(maps),destination:"Cycles",skipped:[],applied:apply?"Cube":null};
            }
        },
        eagle:{
            library:{path:"C:/Textures.library"},
            folder:{getSelected:async()=>[{children:[folder]}]},
            item:{get:async({folders})=>(items[folders[0]]||[]).map(name=>({name,filePath:name+".png",ext:"png"}))},
            onPluginCreate(){},onThemeChanged(){},onPluginRun(cb){run=cb;}
        }
    };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,"../eagle/plugin.js"),"utf8"),context);
    return {run,controls,body,calls,context,getPicture};
}

test("project panel only commits reviewed paths, cancelling does not copy anything",async t=>{
    const {context,controls}=panel({});
    const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"SB-test-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const file=path.join(root,"image.png");
    fs.writeFileSync(file,"png");
    context.EagleOctane.discover=async()=>[{directory:"instance",session:{
        version:2,mappingVersion:2,resourceVersion:1,host:"Blender",doc:"doc",engine:"CYCLES"}}];
    let writes=0;
    context.EagleOctane.resources=async(_,op)=>{
        if (op) {writes++;return {changed:op.changes.length};}
        return {root,materials:[{name:"Steel",token:"one",maps:{albedo:file},source:{items:{}}}]};
    };
    await controls.manage.onclick();
    await controls.live.children[0].children.at(-1).click();
    assert.equal(controls["resource-dialog"].open,true);
    assert.equal(controls["resource-repair"].disabled,true);
    await controls["resource-archive"].click();
    assert.equal(controls["resource-confirm"].hidden,false);
    await controls["resource-scan"].click();
    assert.equal(controls["resource-confirm"].hidden,true);
    assert.equal(fs.existsSync(path.join(root,"tex")),false);
    assert.equal(writes,0);
    await controls["resource-archive"].click();
    await controls["resource-confirm"].click();
    assert.equal(writes,1);
    assert.equal(fs.readdirSync(path.join(root,"tex")).length,1);
    assert.match(controls["resource-summary"].textContent,/已处理 1/);
});

test("updates require the explicit button and preserve the matched source token", async()=>{
    const {run,context,controls,body}=panel({root:["Steel_basecolor"]});
    const requests=[];
    context.EagleOctane.send=async (name,maps,ops,choose,pref,target,apply,tracking)=>{
        requests.push(tracking);
        if (!tracking.expected) return {choice:{name,token:"first",exact:false},destination:"Cycles"};
        return {name,channels:["albedo"],skipped:[],destination:"Cycles",action:"updated"};
    };
    await run();
    assert.equal(body.dataset.state,"ready");
    assert.equal(requests.length,1);
    assert.equal(requests[0].action,"auto");
    assert.equal(requests[0].source.folder,"root");
    controls["repeat-existing"].onclick();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(requests[1].expected,"first");
    assert.equal(requests[1].action,"update");
    assert.match(controls.status.textContent,/已更新/);
});

test("lookup opens the active material folder only in the original Eagle library",async()=>{
    const {context,controls}=panel({});
    const opened=[];
    const source={token:"first",name:"Steel",folder:"id",library:context.EagleOctane.libraryKey(context.eagle.library.path)};
    context.EagleOctane.discover=async()=>[{directory:"instance",session:{
        version:2,mappingVersion:2,tracking:1,host:"Blender",doc:"doc",engine:"CYCLES",activeSource:source}}];
    context.eagle.folder.getById=async id=>({name:"Renamed",id});
    context.eagle.folder.open=async id=>opened.push(id);
    await controls.manage.onclick();
    const locate=controls.live.children[0].children.at(-1);
    context.eagle.library.path="C:/Other.library";
    await locate.onclick();
    assert.deepEqual(opened,[]);
    assert.match(controls["locate-result"].textContent,/素材库/);
    context.eagle.library.path="c:/textures.library/";
    await locate.onclick();
    assert.deepEqual(opened,["id"]);
});

test("C4D keeps displacement images and remembers the opt-in connection",async()=>{
    const {run,context,controls,calls}=panel({root:["Steel_basecolor","Steel_displacement"]});
    context.EagleOctane.selectTarget=async()=>({session:{engine:1029525,tracking:1}});
    await run();
    assert.equal(calls[0].maps.displacement,"Steel_displacement.png");
    assert.equal(calls[0].ops.connectDisplacement,false);
    const toggle=controls["connect-displacement"];
    toggle.checked=true;
    toggle.onchange();
    toggle.checked=false;
    await controls.manage.onclick();
    assert.equal(toggle.checked,true);
    await run();
    assert.equal(calls.at(-1).ops.connectDisplacement,true);
});

function trialFixture() {
    const fixture=panel({A:["Steel_basecolor_4K","Steel_basecolor_2K"], B:[], C:["Wood_basecolor"]});
    const {context,calls}=fixture;
    const names=["Steel","Empty","Wood"];
    context.EagleGrid.read=async()=>names;
    context.eagle.folder.getSelected=async()=>[{children:names.map((name,i)=>({name,id:"ABC"[i]}))}];
    const target={session:{previewVersion:1,tracking:1,selection:"locked",selectionName:"Cube",engine:"CYCLES",capabilities:{albedo:[""]}}};
    context.EagleOctane.selectTarget=async()=>target;
    context.EagleOctane.previewLease=()=>({key:"key",close:()=>calls.push("closed")});
    context.EagleOctane.preview=async(actual,key,step,candidate)=>{
        assert.equal(actual,target);
        assert.equal(key,"key");
        calls.push({step,candidate});
        return {name:"Wood",applied:"Cube",original:step==="original"};
    };
    return {...fixture,target};
}

test("single-select Eagle view can start a trial from the parent, filter 88 siblings and preserve click order",async()=>{
    const {run,context,controls,body,calls}=trialFixture();
    const folders=Array.from({length:88},(_,i)=>({id:"ABC"[i] || "more"+i,
        name:"GSG_TechProducts_"+(["Anodized_Generic","Empty","Brushed_Steel"][i]||"Metal_"+i)}));
    context.EagleGrid.read=async()=>[];
    context.eagle.folder.getSelected=async()=>[{name:"Tech",children:folders}];
    await run();
    assert.equal(body.dataset.state,"picking");
    assert.equal(controls.receivers.open,undefined);
    const grid=controls["pick-grid"], search=controls["pick-search"];
    assert.equal(grid.children.length,88);
    assert.equal(controls["pick-start"].disabled,true);
    grid.children[2].click();
    search.value="generic anoDized";
    search.oninput();
    assert.equal(grid.children.length,1);
    grid.children[0].click();
    assert.equal(controls["pick-send"].disabled,true);
    controls["pick-only"].click();
    assert.equal(grid.children.length,2);
    assert.equal(grid.children[0].dataset.id,"C");
    assert.equal(grid.children[1].dataset.id,"A");
    assert.equal(calls.length,0);
    await controls["pick-start"].click();
    assert.equal(calls[0].step,"begin");
    assert.equal(calls[0].candidate.source.folder,"C");
    assert.equal(calls[0].candidate.name,"GSG_TechProducts_Brushed_Steel");
    await controls["try-next"].click();
    assert.equal(calls[1].candidate.source.folder,"A");
    await controls["try-cancel"].click();
    await controls["pick-open"].click();
    assert.equal(controls["pick-grid"].children[2]["aria-pressed"],"true");
});

test("picking first is optional and does not send the highlighted card until requested",async()=>{
    const {context,run,calls,controls,body}=trialFixture();
    context.EagleGrid.read=async()=>["Wood"];
    await run();
    assert.equal(calls.length,1);
    assert.equal(calls[0].tracking.source.folder,"C");
    await controls["pick-open"].click();
    assert.equal(body.dataset.state,"picking");
    assert.equal(controls["pick-grid"].children[2]["aria-pressed"],"true");
    controls["pick-default"].checked=true;
    controls["pick-default"].onchange();
    await run();
    assert.equal(body.dataset.state,"picking");
    assert.equal(calls.length,1);
    controls["pick-clear"].click();
    assert.equal(controls["pick-send"].disabled,true);
    controls["pick-grid"].children[2].click();
    await controls["pick-send"].click();
    assert.equal(calls.length,2);
    assert.equal(calls[1].tracking.source.folder,"C");
});

test("preview opens without dispatch and sends only the reviewed PBR folder",async()=>{
    const {context,run,calls,controls}=trialFixture();
    let editor;
    context.MaterialEditor={open(opts){editor=opts;controls.studio.open=true;}};
    context.EagleGrid.read=async()=>["Wood"];
    controls["pick-default"].checked=true;
    controls["pick-default"].onchange();
    await run();
    await controls["pick-view"].click();
    assert.equal(calls.length,0);
    assert.equal(editor.groups[0].sourceFolder.id,"C");
    controls.studio.open=false;
    editor.onClose();
    await editor.sendPbr(editor.groups[0],await context.EagleOctane.selectTarget());
    assert.equal(calls.length,1);
    assert.equal(calls[0].tracking.source.folder,"C");
});

test("SBSAR item selection precedes folder fallback and never automatically sends", async()=>{
    const {context,run,calls}=panel({root:["Steel_basecolor"]});
    context.eagle.item.getSelected=async()=>[{filePath:"D:/wood.sbsar",name:"Wood"}];
    let editor;
    context.MaterialEditor={open(opts){editor=opts;}};
    await run();
    assert.equal(editor.archives[0].name,"Wood");
    assert.equal(calls.length,0);
});

test("unreadable grid never sends and duplicate names are picked by ID",async()=>{
    const {context,run,calls,controls,body}=trialFixture();
    context.EagleGrid.read=async()=>null;
    context.eagle.folder.getSelected=async()=>[{id:"library"}];
    context.eagle.folder.getById=async()=>({children:[{name:"Wood",id:"A"},{name:"Wood",id:"C"}]});
    await run();
    assert.equal(body.dataset.state,"picking");
    controls["pick-grid"].children[1].click();
    controls["pick-grid"].children[0].click();
    assert.equal(calls.length,0);
    await controls["pick-start"].click();
    assert.equal(calls[0].candidate.source.folder,"C");
    await controls["try-next"].click();
    assert.equal(calls[1].candidate.source.folder,"A");
});

test("switching the library after picking cannot send a preview to the host",async()=>{
    const {context,run,calls,controls}=trialFixture();
    context.EagleGrid.read=async()=>[];
    await run();
    controls["pick-grid"].children[2].click();
    context.eagle.library.path="C:/New.library";
    await controls["pick-start"].click();
    assert.equal(calls.length,0);
    assert.match(controls.message.textContent,/素材库/);
});

test("custom folder covers take priority in picker and trial, without changing material inputs",async()=>{
    const {run,context,controls,calls,getPicture}=trialFixture();
    const folder={name:"Steel",id:"A",coverId:"outside"};
    const image=path.resolve(__dirname,"../eagle/logo.png");
    const expected=require("node:url").pathToFileURL(image).href;
    context.EagleGrid.read=async()=>[];
    context.eagle.folder.getSelected=async()=>[{children:[folder]}];
    context.eagle.item.getById=async id=>({id,thumbnailPath:image});
    let scanned=0;
    context.eagle.item.get=async()=>{
        scanned++;
        return [{id:"first",name:"Steel_preview",ext:"png",filePath:path.resolve("other.png")},
            {id:"second",name:"Steel_basecolor",ext:"png",filePath:path.resolve("color.png")}];
    };
    await run();
    assert.equal(await getPicture(folder),expected);
    assert.equal(scanned,0);
    controls["pick-grid"].children[0].click();
    await controls["pick-start"].click();
    assert.equal(controls["try-list"].children[0].children[0].children[0].src,expected);
    assert.equal(calls[0].candidate.maps.albedo,path.resolve("color.png"));
    assert.equal(scanned,1);
});

test("folder list supplies missing cover IDs once per run and refreshes when the cover changes",async()=>{
    const {run,context,getPicture}=trialFixture();
    const image=path.resolve(__dirname,"../eagle/logo.png");
    let calls=0,coverId="chosen";
    const folder={id:"A",name:"Steel"};
    const lookup=[];
    context.eagle.item.getById=async id=>{lookup.push(id);return {id,thumbnailPath:image};};
    context.require=name=>name!=="http"?require(name):{get(url,callback){
        calls++;
        const response=new (require("node:events").EventEmitter)();
        response.setEncoding=()=>{};
        callback(response);
        response.emit("data",JSON.stringify({status:"success",data:[{children:[{...folder,coverId}]}]}));
        response.emit("end");
        return {setTimeout(){}};
    }};
    await run();
    await Promise.all([getPicture(folder),getPicture(folder)]);
    assert.equal(calls,1);
    coverId="changed";
    await run();
    await getPicture(folder);
    assert.deepEqual(lookup,["chosen","chosen","changed"]);
    assert.equal(calls,2);
});

test("missing or deleted covers use a sphere preview before the flat base color",async()=>{
    const {run,context,getPicture}=trialFixture();
    const image=path.resolve("金属 #1 sphere.png");
    const folder={id:"A",name:"Steel",coverId:"deleted"};
    context.eagle.item.getById=async id=>({id,isDeleted:true,thumbnailPath:path.resolve("gone.png")});
    context.eagle.item.get=async()=>[
        {id:"color",name:"Steel_basecolor",ext:"png",thumbnailPath:path.resolve("flat.png"),filePath:path.resolve("base.png")},
        {id:"ball",name:"Steel_sphere_front",ext:"png",filePath:image}];
    await run();
    assert.equal(await getPicture(folder),require("node:url").pathToFileURL(image).href);
    context.eagle.library.path="C:/Other.library";
    assert.equal(await getPicture(folder),null);
});

test("multiselect previews only on request, prefers 2K, skips invalid choices and restores",async()=>{
    const {run,controls,calls,body}=trialFixture();
    await run();
    assert.equal(controls["try-start"].hidden,false);
    assert.equal(calls.length,0);
    await controls["try-start"].onclick();
    assert.equal(body.dataset.state,"trying",controls.message.textContent);
    assert.equal(calls[0].candidate.source.size,"2K");
    await controls["try-next"].onclick();
    assert.equal(calls[1].candidate.name,"Wood");
    await controls["try-compare"].onclick();
    assert.equal(controls["try-keep"].disabled,true);
    await controls["try-compare"].onclick();
    await controls["try-prev"].onclick();
    await controls["try-cancel"].onclick();
    assert.deepEqual(calls.slice(0,-1).map(r=>r.step),["begin","show","original","resume","show","cancel"]);
    assert.equal(calls.at(-1),"closed");
    assert.equal(body.dataset.state,"success");
});

test("preview keep ends the session and older receivers never get a trial request",async()=>{
    const {run,controls,calls,target}=trialFixture();
    target.session.previewVersion=undefined;
    await run();
    await controls["try-start"].onclick();
    assert.equal(calls.length,0);
    target.session.previewVersion=1;
    await run();
    await controls["try-start"].onclick();
    await controls["try-keep"].onclick();
    assert.equal(calls[1].step,"keep");
    assert.equal(calls[2],"closed");
    assert.equal(controls["try-actions"].hidden,true);
});

test("preview shortcuts share button behavior and window close releases the host",async()=>{
    const {run,controls,context,calls}=trialFixture();
    await run();
    await controls["try-start"].onclick();
    for(const key of ["ArrowRight"," "," "]) {
        context.window.keydown({key,target:{tagName:"BUTTON"},preventDefault(){}});
        await new Promise(resolve=>setImmediate(resolve));
    }
    context.window.beforeunload();
    context.window.pagehide();
    assert.deepEqual(calls.slice(0,-1).map(item=>item.step),["begin","show","original","resume"]);
    assert.equal(calls.at(-1),"closed");
});

test("resolution subfolders wait for a choice and only send one set with the host preference", async () => {
    const {run,controls,body,calls}=panel({lo:["Steel_basecolor"], hi:["Steel_basecolor","Steel_normal"]},
        [{id:"lo",name:"2K"},{id:"hi",name:"4K"}]);
    controls["apply-blender"].checked=true;
    controls["apply-blender"].onchange();
    await run();
    assert.equal(body.dataset.state,"sizes");
    assert.equal(calls.length,0);
    const choices=controls.sizes.children;
    assert.equal(choices[0].children[0].textContent,"4K");
    assert.match(choices[1].children[1].textContent,/法线/);
    choices[1].onclick();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,1);
    assert.equal(calls[0].apply,true);
    assert.deepEqual(Object.keys(calls[0].maps),["albedo"]);
    assert.match(controls.status.textContent,/Cube/);
    assert.match(controls.message.textContent,/2K/);
    assert.equal(body.dataset.state,"success");
});

test("unsupported maps get a visible warning and an empty folder reports its actual state",async()=>{
    const partial=panel({root:["Steel_basecolor","Steel_ORM"]});
    await partial.run();
    assert.equal(partial.calls[0].apply,false);
    assert.equal(partial.body.dataset.state,"partial");
    assert.match(partial.controls.notice.textContent,/金属度/);
    assert.equal(partial.controls.omitted.ul.children.length,1);
    const empty=panel({});
    await empty.run();
    assert.equal(empty.controls.status.textContent,"文件夹为空");
    assert.equal(empty.calls.length,0);
});

test("saved C4D preview recovery needs confirmation and refreshes the project",async()=>{
    const {context,controls}=panel({});
    const trial={object:"Cube",material:"[SB Preview] Sand",trialId:"trial:test"};
    const changes=[];
    context.EagleOctane.discover=async()=>[{directory:"d",session:{
        version:2,mappingVersion:2,resourceVersion:1,engine:1029525,originalPathsOnly:true}}];
    context.EagleOctane.resources=async(_,op)=>{
        if (op) {changes.push(op);return {changed:1};}
        return {root:"folder",materials:[],savedTrials:changes.length?[]:[trial]};
    };
    await controls.manage.onclick();
    await controls.live.children[0].children.at(-1).click();
    const card=controls["resource-list"].children[0];
    const action=card.children.at(-1);
    action.click();
    assert.equal(changes.length,0);
    await action.click();
    assert.equal(changes[0].recover,trial);
    assert.equal(controls["resource-list"].children.length,0);
    assert.match(controls["resource-info"].textContent,/已移除/);
});

test("receipt panel requires acknowledgement and does not resend",async()=>{
    const {context,controls,calls}=panel({});
    let confirmed=false;
    context.EagleOctane.receipts=async()=>confirmed?[]:[{name:"Wood",id:"12345678",time:Date.now(),
        destination:"C4D",state:"done",result:{ok:true,name:"Wood",applied:"Cube"}}];
    context.EagleOctane.acknowledge=async()=>{confirmed=true;};
    await controls.manage.onclick();
    assert.equal(controls["receipt-panel"].hidden,false);
    const card=controls["receipt-list"].children[0];
    assert.match(card.children[1].textContent,/Cube/);
    await card.children.at(-1).click();
    assert.equal(controls["receipt-panel"].hidden,true);
    assert.equal(calls.length,0);
});
