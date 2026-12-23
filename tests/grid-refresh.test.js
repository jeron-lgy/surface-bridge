const test=require("node:test"),assert=require("node:assert/strict");
const grid=require("../eagle/grid");
const make=(id,name,ext="png",folder="p")=>({id,name,ext,folders:[folder]});
const a=make("archive","linen","sbsar"),local=make("original","linen");
const child=make("picture","linen","png","c"),cover=make("manual","linen_cover","jpg","c");
function gridFixture(t) {
    const f={selected:[a,local],folders:[{id:"p"}],calls:[],paused:false,changed:false};
    const tasks=new Set();
    const clock={
        setTimeout(fn,ms){
            if(ms===250){queueMicrotask(fn);return;}
            tasks.add(fn);return fn;
        },
        clearTimeout(fn){tasks.delete(fn);}
    };
    global.eagle={
        folder:{getSelected:async()=>f.folders,open:async id=>{
            f.calls.push(["open",id]);f.selected=[];f.afterOpen?.();
        }},
        item:{getSelected:async()=>f.selected,select:async ids=>f.calls.push(["select",...ids])}
    };
    t.after(()=>{delete global.eagle;});
    f.snapshot={layout:"1-800-520-96",top:16,height:520,count:2,cards:new Map([[a.id,248],[local.id,248]])};
    f.grid=grid.refresh(()=>{if(f.changed)throw Object.assign(Error(),{name:"AbortError"});},()=>f.paused,{
        clock,capture:async()=>{f.onRead?.();return f.snapshot;},
        reposition:async p=>f.calls.push(["scroll",p.id,p.y])
    });
    f.move=async()=>{f.grid.moved('p',local.id);f.grid.flush();await f.fire();};
    f.fire=async()=>{assert.equal(tasks.size,1);const [fn]=tasks;tasks.clear();await fn();};
    return f;
}
test("Preview refresh coalesces moves across batches and restores only remaining cards",async t=>{
    const f=gridFixture(t);
    f.grid.moved("p",local.id);f.grid.flush();
    for(let i=0;i<300;i++)f.grid.moved("p","pic"+i);
    f.grid.moved("other","extra");
    f.grid.flush();f.grid.flush();await f.fire();
    assert.deepEqual(f.calls,[["open","p"],["select",a.id]]);
});
test("Preview refresh never navigates from another folder or across libraries",async t=>{
    const f=gridFixture(t);
    for(const folders of [[],[{id:"other"}],[{id:"p"},{id:"q"}]]) {
        f.folders=folders;f.grid.moved("p",local.id);f.grid.flush();await f.fire();
    }
    f.folders=[{id:"p"}];f.grid.moved("p",local.id);f.grid.flush();f.changed=true;
    await f.fire();assert.deepEqual(f.calls,[]);
});
test("Preview refresh yields to navigation and a new selection during reload",async t=>{
    const f=gridFixture(t);
    f.afterOpen=()=>{f.selected=[cover];};
    f.grid.moved("p",local.id);f.grid.flush();await f.fire();
    f.selected=[a];f.afterOpen=()=>{f.folders=[{id:"other"}];};
    f.grid.moved("p",local.id);f.grid.flush();await f.fire();
    assert.deepEqual(f.calls,[["open","p"],["open","p"]]);
});
test("Preview refresh checks the active folder again before opening",async t=>{
    const f=gridFixture(t);
    global.eagle.item.getSelected=async()=>{f.folders=[];return [];};
    f.grid.moved("p",local.id);f.grid.flush();await f.fire();
    assert.deepEqual(f.calls,[]);
});
test("view parsing fails closed on filters, search, stale or unknown layouts",()=>{
    for(const raw of ["","protected","unknown","ready 1-2-3-4 1 0 1","ready 1-2-3-4 1 3 1\nbad 2.5",
        "ready 1-2-3-4 0 5 2\na 10\na 25"])assert.equal(grid.parseView(raw),null);
    assert.deepEqual(grid.parseView("ready 10-1200-800-144 -150 800 2\r\na -10\r\nb 214\r\n"),{
        layout:"10-1200-800-144",top:-150,height:800,count:2,cards:new Map([["a",-10],["b",214]])
    });
});
test("active filters, search, a correct grid and ambiguous views never cause navigation",async t=>{
    const f=gridFixture(t);
    f.snapshot.cards.delete(local.id);f.snapshot.count=1;
    await f.move();f.snapshot=null;await f.move();
    assert.deepEqual(f.calls,[]);
});
test("retain a selected visible row, otherwise anchor the first visible survivor",async t=>{
    const f=gridFixture(t);
    f.snapshot.top=-804;f.snapshot.cards.set("first",78);f.snapshot.cards.set("previous",-86);
    f.snapshot.cards.set(local.id,3);
    await f.move();f.selected=[];await f.move();
    assert.deepEqual(f.calls,[["open","p"],["select",a.id],["scroll",a.id,248],
        ["open","p"],["scroll","first",78]]);
});
test("no anchor, changed library, pause and navigation during capture cancel the refresh",async t=>{
    const f=gridFixture(t);
    f.snapshot.top=-800;f.snapshot.cards.set(a.id,533);await f.move();
    f.snapshot.top=8;f.onRead=()=>{f.paused=true;};await f.move();
    f.paused=false;f.onRead=()=>{f.folders=[];};await f.move();
    f.folders=[{id:"p"}];f.onRead=()=>{f.changed=true;};await f.move();
    assert.deepEqual(f.calls,[]);
});
test("reentrant moves invalidate the in-flight result and coalesce into one new refresh",async t=>{
    const f=gridFixture(t);
    f.onRead=()=>{f.onRead=null;f.grid.moved("p","second");f.grid.flush();};
    await f.move();assert.deepEqual(f.calls,[]);
    await f.fire();assert.deepEqual(f.calls,[["open","p"],["select",a.id]]);
});
test("undoing a move refreshes only a grid missing that picture",async t=>{
    const f=gridFixture(t);f.selected=[];
    f.grid.moved("p",local.id,true);f.grid.flush();await f.fire();
    f.snapshot.cards.delete(local.id);f.snapshot.count=1;
    f.grid.moved("p",local.id,true);f.grid.flush();await f.fire();
    assert.deepEqual(f.calls,[["open","p"]]);
});
