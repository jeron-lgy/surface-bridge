const test = require("node:test");
const assert = require("node:assert/strict");
const { route, application } = require("../eagle/sender");
test("source identity separates libraries and keeps per-role Eagle IDs on shared maps", async () => {
    const {libraryKey,identify} = require("../eagle/sender");
    const a=libraryKey("C:/Lib.library/");
    assert.equal(a,libraryKey("c:\\lib.library"));
    assert.notEqual(a,libraryKey("D:/Lib.library"));
    assert.equal(libraryKey(""),"");
    const rows=[{item:{filePath:__filename,id:"EagleID"}}];
    const maps={roughness:__filename,metallic:__filename};
    const source=await identify(a,"F","4K",rows,maps);
    assert.equal(source.items.roughness[0],"EagleID");
    assert.deepEqual(source.items.roughness,source.items.metallic);
    assert.equal(await identify("","F","4K",rows,maps),null);
});
test("assignment is opt in and bound to the original receiver selection", () => {
    const {assignment} = require("../eagle/sender");
    const a = {selection:"A"}, b = {selection:"B"};
    assert.deepEqual(assignment(a,a,false), {});
    assert.deepEqual(assignment(a,{},true), {});
    assert.deepEqual(assignment(a,b,true), {applyTo:null});
    assert.deepEqual(assignment({selection:null},a,true), {applyTo:null});
    assert.deepEqual(assignment(a,a,true), {applyTo:"A"});
});
const c4d = {session:{host:"Cinema 4D 2027"}};
const blender = {session:{host:"Blender 5.1.1"}};
test("single compatible target sends directly; two require a choice", () => {
    assert.ok(route([c4d], "").direct);
    assert.equal(route([c4d, blender], "").direct, false);
});
test("remembered application selects only a unique matching project", () => {
    const key = application(blender.session);
    assert.equal(key, "Blender 5.1");
    assert.deepEqual(route([c4d, blender], key), {candidates:[blender], direct:true});
    assert.equal(route([blender, blender], key).direct, false);
});
test("offline preference requires a choice even with one alternative", () => {
    assert.deepEqual(route([c4d], "Blender 5.1"), {candidates:[c4d], direct:false});
});

test("C4D requires an original-path-only receiver for both renderers", () => {
    const { issue } = require("../eagle/sender");
    const session = {version:2, mappingVersion:2};
    for (const engine of [1029525, 1036219]) {
        assert.ok(issue({...session, engine}));
        assert.equal(issue({...session, engine, originalPathsOnly:true}), "");
    }
    assert.equal(issue({...session, engine:"CYCLES"}), "");
});

test("ordinary sends and trials require displacement control on the live receiver",async t=>{
    const fs=require("node:fs/promises"),path=require("node:path"), sender=require("../eagle/sender");
    const root=await fs.mkdtemp(path.join(require("node:os").tmpdir(),"bridge-"));
    const previous=process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA=root;
    t.after(async()=>{
        if(previous===undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA=previous;
        await fs.rm(root,{recursive:true,force:true});
    });
    const directory=path.join(root,"EagleMaterialBridgeV2","a".repeat(32));
    await fs.mkdir(directory,{recursive:true});
    const session={version:2,mappingVersion:2,originalPathsOnly:true,selection:"o",doc:"d",
        previewVersion:1,capabilities:{displacement:[""]},updated:Date.now()/1000};
    const maps={displacement:"Height.png"}, options={connectDisplacement:false};
    const publish=extra=>fs.writeFile(path.join(directory,"session.json"),JSON.stringify({...session,...extra}));
    for (const engine of [1029525,1036219]) {
        session.engine=engine;
        for (const receiverVersion of ["1.4.1",undefined]) {
            await publish({receiverVersion});
            await assert.rejects(sender.send("a",maps,options),/置换/);
            for(const step of ["begin","show"])
                await assert.rejects(sender.preview({directory,session},"k",step,{maps,options}),/置换/);
            assert.deepEqual(await fs.readdir(directory),["session.json"]);
        }
    }
    for(const [version,flag,enabled] of [["1.5.0",undefined,false],["1.5.1",true,false],["1.4.1",undefined,true]]) {
        await publish({receiverVersion:version,supportsDisplacementToggle:flag});
        const pending=sender.send("a",maps,{connectDisplacement:enabled});
        let file;
        for(let n=0;n<100 && !file;n++){
            await new Promise(resolve=>setTimeout(resolve,10));
            file=(await fs.readdir(directory)).find(name=>name.endsWith(".request"));
        }
        assert.ok(file);
        const request=path.join(directory,file);
        assert.equal(JSON.parse(await fs.readFile(request)).options.connectDisplacement,enabled);
        await fs.unlink(request);
        await fs.writeFile(request.replace(/\.request$/,".result"),'{"ok":true}');
        await pending;
    }
});
