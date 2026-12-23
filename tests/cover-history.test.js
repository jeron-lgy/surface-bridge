const test=require("node:test"),assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const H=require("../eagle/cover-history"),P=require("../eagle/preview-folders");
function setup(t) {
    const temp=fs.mkdtempSync(path.join(os.tmpdir(),"sb-history-")),old=process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA=temp;
    const file=path.join(temp,"cover.png");
    fs.writeFileSync(file,"one");
    const item={name:"Weave",ext:"sbsar",id:"a",folders:["parent"],filePath:"a.sbsar",thumbnailPath:file};
    global.eagle={item:{getById:async()=>item}};
    const env={item,file};
    global.StudioCovers={
        thumbnail:async i=>i.thumbnailPath,encodeFile:async f=>fs.promises.readFile(f),
        apply:async (i,_,check,bytes,guard)=>{
            await guard(i);check();
            if(env.fail)throw Error("offline");
            fs.writeFileSync(file,bytes);
        }
    };
    t.after(()=>{
        delete global.eagle;delete global.StudioCovers;
        if(old)process.env.LOCALAPPDATA=old;else delete process.env.LOCALAPPDATA;
        fs.rmSync(temp,{force:true,recursive:true});
    });
    env.commit=(value,extra)=>H.commit({key:"test",item,bytes:Buffer.from(value),
        expected:H.hash(fs.readFileSync(file)),check(){},...extra});
    return env;
}
test("manual cover lock is per library and both recoverable generations remain valid",async t=>{
    const {item,commit}=setup(t);
    await commit("two",{manual:true});
    assert.equal(H.read("test",item.id).locked,true);
    assert.deepEqual(H.read("second",item.id),{});
    await assert.rejects(commit("three"),/locked/);
    await H.lock("test",item,false,()=>{});
    await commit("three");
    const {original,previous}=H.read("test",item.id);
    assert.equal((await H.backup("test","a",original)).bytes.toString(),"one");
    assert.equal((await H.backup("test","a",previous)).bytes.toString(),"two");
    fs.writeFileSync(H.paths("test","a").backup(previous),"bad");
    await assert.rejects(H.backup("test","a",previous),/damaged/);
    await assert.rejects(H.backup("test","a","../../outside"),/damaged/);
    assert.throws(()=>H.paths("test","../other"));
});
test("external replacement during commit and library changes cancel thumbnail writes",async t=>{
    const {commit,file}=setup(t);
    await assert.rejects(commit("two",{expected:"stale"}),/protected/);
    await assert.rejects(commit("two",{validate:()=>fs.writeFileSync(file,"user")}),/protected/);
    await assert.rejects(commit("two",{check(){throw Error("switched");}}),/switched/);
    assert.equal(fs.readFileSync(file,"utf8"),"user");
    assert.deepEqual(H.read("test","a"),{});
});
test("rejected writes preserve history and an active writer excludes other windows",async t=>{
    const f=setup(t);
    await f.commit("two");
    const first=H.read("test","a");
    f.fail=true;
    await assert.rejects(f.commit("three"),/offline/);
    assert.deepEqual(H.read("test","a"),first);
    await H.exclusive("test","a",()=>assert.rejects(f.commit("three"),/busy/));
    assert.equal(fs.readFileSync(f.file,"utf8"),"two");
});
test("previous versions with incomplete journal fields cannot be undone",t=>{
    setup(t);
    const file=P.files("test","p").state;
    P.write(file,{child:"c",moves:{picture:{from:"p",to:"c",done:true,at:1}}});
    assert.equal(P.lastBatch("test","p"),null);
});
