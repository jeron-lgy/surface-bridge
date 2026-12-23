const test=require("node:test");
const assert=require("node:assert/strict");
const Auto=require("../eagle/auto-covers");
const covers=require("../eagle/studio-covers");

function fixture(t) {
    // step() drives the simulated clock. Real retries must not race its explicit ticks.
    t.mock.method(require("timers"),"setTimeout",()=>undefined);
    const data=new Map(),statuses=[],writes=[];
    const f={time:100,lib:"a",items:[{id:"history",importedAt:1}],writes,statuses};
    f.open=()=>{
        const service=Auto.create({
            storage:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)},acquire:async()=>true,
            library:()=>f.lib,getItems:async()=>f.items,
            lookup:async ids=>new Map(ids.filter(id=>f.matched?.has(id)).map(id=>[id,{file:"image.png"}])),
            work:async(id,p,s,check)=>{await f.before?.(s,id);check();writes.push(id);},
            status:k=>statuses.push(k),now:()=>f.time,paused:()=>!!f.paused
        });
        t.after(()=>service.stop());
        f.service=service;
    };
    f.open();
    f.step=async ms=>{f.time+=ms;await f.service.tick();await new Promise(resolve=>setImmediate(resolve));};
    return f;
}
test("ignore prior files, settle the batch, pause and resume across restart without duplicate writes",async t=>{
    const f=fixture(t);
    await f.step(0);
    f.items.push({id:"new",importedAt:120},{id:"deleted",isDeleted:true,importedAt:120});
    await f.step(6100);
    await f.step(3200);
    assert.deepEqual(f.writes,[]);
    f.service.stop();f.open();f.paused=true;
    await f.step(4000);
    assert.deepEqual(f.writes,[]);
    f.paused=false;
    await f.step(6000);await f.step(6000);
    assert.deepEqual(f.writes,["new"]);
    f.service.stop();f.open();await f.step(10000);
    assert.deepEqual(f.writes,["new"]);
});
test("same-name images skip settling, late images win, new arrivals bypass an active render",async t=>{
    const f=fixture(t);
    await f.step(0);
    f.matched=new Set(["paired"]);
    f.items.push({id:"slow"},{id:"late"},{id:"paired"});
    await f.step(3100);
    assert.deepEqual(f.writes,["paired"]);
    f.matched.add("late");
    await f.step(3550);
    assert.deepEqual(f.writes,["paired","late"]);
    let finish;
    f.before=(_,id)=>id==="slow"?new Promise(resolve=>{finish=resolve;}):null;
    await f.step(100);
    assert.equal(typeof finish,"function");
    f.items.push({id:"arriving"});
    f.matched.add("arriving");
    await f.step(3100);
    assert.deepEqual(f.writes,["paired","late","arriving"]);
    finish();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.writes,["paired","late","arriving","slow"]);
});
test("500 mixed imports give images priority and resume the remaining queue after restart",async t=>{
    const f=fixture(t);
    await f.step(0);
    const ids=Array.from({length:500},(_,i)=>"material-"+i);
    f.matched=new Set(ids.slice(100));
    f.items.push(...ids.map(id=>({id})));
    await f.step(3100);
    assert.equal(f.writes.length,12);
    f.service.stop();
    f.open();
    // Another 50 PNGs arrived while Eagle was closed.
    for(const id of ids.slice(50,100))f.matched.add(id);
    await f.step(4000);
    for(let i=0;i<100 && f.writes.length<500;i++)await f.step(25);
    assert.equal(f.writes.length,500);
    assert.deepEqual(new Set(f.writes.slice(0,450)),f.matched);
    assert.deepEqual(f.writes.slice(450),ids.slice(0,50));
});
test("manual retry recovers exhausted jobs across restart without duplicating them",async t=>{
    const f=fixture(t);
    await f.step(0);
    f.matched=new Set(["bad"]);
    f.items.push({id:"bad"});
    let attempts=0;
    f.before=()=>{attempts++;throw new Error("busy");};
    for(let i=0;i<6;i++)await f.step(100000);
    assert.equal(attempts,4);
    f.service.stop();f.open();
    await f.step(100000);
    f.before=null;
    assert.equal(f.service.retry(),1);
    assert.equal(f.service.retry(),0);
    await f.step(100);
    await f.step(100000);
    assert.deepEqual(f.writes,["bad"]);
});
test("switching libraries cancels a pending commit and never writes to a new library",async t=>{
    const f=fixture(t);
    await f.step(0);
    f.items.push({id:"new",importedAt:140});
    await f.step(6200);
    f.before=async signal=>{f.lib="b";f.service.reset();assert.equal(signal.aborted,true);};
    await f.step(4100);
    await f.step(6500);
    assert.deepEqual(f.writes,[]);
});
test("disabled service ignores intervening imports and resumes on new ones",async t=>{
    const f=fixture(t);
    await f.step(0);f.service.setEnabled(false);
    f.items.push({id:"disabled",importedAt:130});
    await f.step(6100);f.service.setEnabled(true);
    await f.step(10);f.items.push({id:"enabled",importedAt:f.time});
    await f.step(6100);await f.step(4100);
    assert.deepEqual(f.writes,["enabled"]);
});
test("missing engine retries without blocking subsequent files",async t=>{
    const f=fixture(t);
    await f.step(0);
    f.items.push({id:"a",importedAt:200},{id:"b",importedAt:210});
    await f.step(6100);
    f.before=async()=>{throw Object.assign(Error("offline"),{code:"SB_ENGINE_MISSING"});};
    await f.step(4100);
    assert.equal(f.statuses.at(-1),"missing");
    f.before=null;
    await f.step(400);await f.step(61000);
    assert.deepEqual(f.writes,["b","a"]);
});
test("unfiled pair requires unique companion without any folder membership",()=>{
    const item={name:"Wood",folders:[]},pair={name:"Wood",folders:[],ext:"png"};
    assert.equal(covers.match(item,[pair],true),pair);
    assert.equal(covers.match(item,[pair,{...pair,ext:"jpg"}],true),null);
    assert.equal(covers.match(item,[{...pair,folders:["elsewhere"]}],true),null);
});
test("only one Eagle renderer processes a library until it exits",async t=>{
    const a=new AbortController(),b=new AbortController();
    t.after(()=>{a.abort();b.abort();});
    const key=require("crypto").randomUUID();
    assert.equal(await Auto.claim(key,a.signal),true);
    assert.equal(await Auto.claim(key,b.signal),false);
    a.abort();
    assert.equal(await Auto.claim(key,b.signal),true);
});
