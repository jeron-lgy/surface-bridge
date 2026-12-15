const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const sender = require("../eagle/sender");

async function setup(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),"SB-receipt-"));
    const previous = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = root;
    t.after(async()=>{
        if (previous===undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = previous;
        await fs.rm(root,{recursive:true,force:true});
    });
    const directory=path.join(root,"EagleMaterialBridgeV2","b".repeat(32));
    await fs.mkdir(directory,{recursive:true});
    const session={project:"test",doc:"scene",host:"Blender",engine:"CYCLES",version:2,
        mappingVersion:2,updated:Date.now()/1000,resourceVersion:1,previewVersion:1};
    await fs.writeFile(path.join(directory,"session.json"),JSON.stringify(session));
    return {directory,session};
}

test("timed-out import is queried by UUID and cannot be submitted twice",async t=>{
    const {directory}=await setup(t);
    const now=Date.now;
    const clock=t.mock.method(Date,"now",()=>now());
    const send=()=>sender.send("Oak",{albedo:"a.png"});
    const pending=assert.rejects(send(),{code:"RECEIPT_PENDING"});
    let name;
    for(let i=0;i<100 && !name;i++){
        await new Promise(resolve=>setTimeout(resolve,10));
        name=(await fs.readdir(directory)).find(f=>f.endsWith(".request"));
    }
    assert.ok(name);
    const prefix=path.join(directory,path.parse(name).name);
    await fs.rename(prefix+".request",prefix+".working");
    clock.mock.mockImplementation(()=>now()+125000);
    await pending;
    clock.mock.restore();
    const [working]=await sender.receipts();
    assert.equal(working.state,"working");
    await assert.rejects(sender.acknowledge(working),{code:"RECEIPT_PENDING"});
    await assert.rejects(send(),{code:"RECEIPT_PENDING"});
    await fs.writeFile(path.join(directory,randomUUID()+".result"),'{"ok":true}');
    assert.equal((await sender.receipts())[0].state,"working");
    await fs.writeFile(prefix+".result",JSON.stringify({ok:true,name:"Oak",applied:"Cube"}));
    const [done]=await sender.receipts();
    assert.equal(done.state,"done");
    assert.equal(done.result.applied,"Cube");
    await assert.rejects(send(),{code:"RECEIPT_PENDING"});
    assert.ok(!(await fs.readdir(directory)).some(f=>f.endsWith(".request")));
    await sender.acknowledge(done);
    assert.deepEqual(await sender.receipts(),[]);
});

test("pending results survive a closed panel and cover keep and resource writes",async t=>{
    const target=await setup(t);
    const {directory}=target;
    const id=randomUUID();
    const file=path.join(directory,"surface-inflight.json");
    const write=async(time)=>fs.writeFile(file,JSON.stringify({id,time,kind:"keep"}));
    await write(Date.now());
    await assert.rejects(sender.preview(target,"key","keep"),{code:"RECEIPT_PENDING"});
    await assert.rejects(sender.resources(target,{root:"dir",changes:[]}),{code:"RECEIPT_PENDING"});
    await fs.writeFile(path.join(directory,id+".result"),JSON.stringify({ok:false,error:"injected"}));
    const [failed]=await sender.receipts();
    assert.equal(failed.state,"failed");
    await sender.acknowledge(failed);
    await write(Date.now()-125000);
    await fs.unlink(path.join(directory,"session.json"));
    const [offline]=await sender.receipts();
    assert.equal(offline.state,"unknown");
    await sender.acknowledge(offline);
    assert.deepEqual(await sender.receipts(),[]);
});

test("an interrupted reservation can be acknowledged only after its grace period",async t=>{
    const {directory}=await setup(t);
    const file=path.join(directory,"surface-inflight.json");
    await fs.writeFile(file,"{");
    const [recent]=await sender.receipts();
    assert.equal(recent.state,"unknown");
    await assert.rejects(sender.acknowledge(recent),{code:"RECEIPT_PENDING"});
    const old=new Date(Date.now()-130000);
    await fs.utimes(file,old,old);
    const [stale]=await sender.receipts();
    await sender.acknowledge(stale);
    assert.deepEqual(await sender.receipts(),[]);
});
