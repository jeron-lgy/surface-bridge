const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const {inspect, plan, execute} = require("../eagle/resources");

async function setup(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),"SB 工程-"));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const materials = [];
    async function add(name, contents="base") {
        const file = path.join(root,name,"same.png");
        await fs.mkdir(path.dirname(file));
        await fs.writeFile(file,contents);
        const {size,mtimeMs} = await fs.stat(file);
        const source = {library:"old",folder:name,items:{albedo:[name,size,mtimeMs]}};
        materials.push({name,token:name,source,maps:{albedo:file}});
        return file;
    }
    return {root,materials,add};
}
const noop = async()=>{};
const apply = (op,commit=noop)=>execute(op,()=>op.library,noop,commit);

test("a missing C4D resolution copy must be regenerated, not replaced by the full resolution file",async t=>{
    const s=await setup(t);
    await s.add("Steel");
    s.materials[0].proxySize=2;
    s.materials[0].archive={albedo:"sb_"+"a".repeat(64)+".png"};
    const report=await inspect(s,"old",noop);
    assert.equal(report.rows[0].missing,true);
    assert.equal(report.rows[0].canRepair,false);
    assert.equal(report.rows[0].canArchive,false);
    await assert.rejects(plan(report,"archive"),/没有可处理/);
});

test("C4D keeps readable names, separates collisions, and reports absolute proxy references",async t=>{
    const s=await setup(t);
    s.nativeNames=true;
    const a=await s.add("A");
    await s.add("B","different");
    const op=await plan(await inspect(s,"old",noop),"archive");
    assert.equal(op.changes[0].archive.albedo,"same.png");
    assert.equal(op.changes[1].archive.albedo,"same_02.png");
    await apply(op);
    const first=s.materials[0];
    Object.assign(first,op.changes[0],{absolute:{albedo:op.files[0].to}});
    const report=await inspect(s,"old",noop);
    assert.equal(report.rows[0].ready,true);
    assert.equal(report.rows[0].files[0].current,first.absolute.albedo);
    await fs.unlink(first.absolute.albedo);
    const restore=await plan(await inspect(s,"old",noop),"archive");
    assert.equal(restore.files[0].from,a);
    first.archive.albedo="same_2K.png";
    first.absolute.albedo=path.join(s.root,"tex","same_2K.png");
    first.proxySize=2;
    delete first.archiveHashes;
    await fs.writeFile(first.absolute.albedo,"small");
    assert.equal((await inspect(s,"old",noop)).rows[0].ready,true);
});

test("review is read only, identical contents share a copy, same filenames do not collide",async t=>{
    const s=await setup(t);
    const first=await s.add("铁"), second=await s.add("石","stone");
    await s.add("steel");
    const report=await inspect(s,"old",noop);
    const op=await plan(report,"archive");
    assert.equal(op.outputs.length,2);
    assert.equal(op.files[0].to,op.files[2].to);
    assert.notEqual(op.files[0].to,op.files[1].to);
    await assert.rejects(fs.stat(path.join(s.root,"tex")),{code:"ENOENT"});
    const result=await apply(op,async changes=>({changed:changes.length}));
    assert.deepEqual(result,{copied:2,changed:3});
    assert.equal(await fs.readFile(first,"utf8"),"base");
    assert.equal(await fs.readFile(second,"utf8"),"stone");
    assert.equal((await apply(await plan(report,"archive"))).copied,0);
    Object.assign(s.materials[0],op.changes[0]);
    const archived=(await inspect(s,"old",noop)).rows[0];
    assert.equal(archived.canArchive,false);
    await fs.unlink(op.files[0].to);
    const restore=await inspect(s,"old",noop);
    assert.equal(restore.rows[0].canRepair,false);
    assert.equal(restore.rows[0].canArchive,true);
    assert.equal((await apply(await plan(restore,"archive"))).copied,1);
});

test("relink requires item identity and checks revision across libraries",async t=>{
    const s=await setup(t);
    const file=await s.add("wood"), moved=path.join(s.root,"材质.png");
    await fs.rename(file,moved);
    const lookup=async id=>({id,filePath:moved});
    const report=await inspect(s,"new",lookup);
    assert.equal(report.rows[0].canRepair,true);
    const op=await plan(report,"repair");
    assert.equal(op.changes[0].maps.albedo,moved);
    assert.equal(op.changes[0].source.library,"new");
    assert.equal(op.outputs.length,0);
    for(const item of [null,{id:"other",filePath:moved},{id:"wood",filePath:moved,isDeleted:true}])
        assert.equal((await inspect(s,"old",async()=>item)).rows[0].canRepair,false);
    s.materials[0].source.items.albedo[2]-=10000;
    assert.equal((await inspect(s,"new",lookup)).rows[0].canRepair,false);
    await fs.appendFile(moved,"changed");
    assert.equal((await inspect(s,"old",lookup)).rows[0].canRepair,false);
    await assert.rejects(apply(op),/重新检查/);
});

test("protected, incomplete and unsaved projects never get an archive plan",async t=>{
    const s=await setup(t);
    await s.add("protected");
    s.materials[0].blocked=true;
    await s.add("partial");
    s.materials[1].maps.normal=path.join(s.root,"missing.png");
    await assert.rejects(plan(await inspect(s,"old",noop),"archive"),/没有可处理/);
    await s.add("ok");
    await assert.rejects(plan(await inspect({...s,root:""},"old",noop),"archive"),/没有可处理/);
});

test("preflight rejects library switches, stale scenes, changed sources and destination races",async t=>{
    const s=await setup(t);
    const file=await s.add("a");
    const report=await inspect(s,"old",noop);
    const op=await plan(report,"archive");
    let commits=0;
    const commit=async()=>{commits++;};
    await assert.rejects(execute(op,()=>"other",noop,commit),/重新检查/);
    await assert.rejects(execute(op,()=>"old",async()=>{throw Error("stale");},commit),/stale/);
    const dir=path.join(s.root,"tex");
    await fs.mkdir(dir);
    const to=op.files[0].to;
    await fs.writeFile(to,"mine");
    await assert.rejects(apply(op,commit),{code:"EEXIST"});
    await assert.rejects(plan(report,"archive"),/不符/);
    assert.equal(await fs.readFile(to,"utf8"),"mine");
    await fs.appendFile(file,"more");
    await assert.rejects(apply(op,commit),/重新检查/);
    assert.equal(commits,0);
});

for (const oldExists of [false,true]) test("proxy migration verifies local copy, old path exists="+oldExists,async t=>{
    const s=await setup(t);
    s.proxyRelink=true;
    const original=await s.add("Stone");
    const name="Stone_2K.png", local=path.join(s.root,"tex",name), old=path.join(s.root,"old","tex",name);
    await fs.mkdir(path.dirname(local));
    if (oldExists) {
        await fs.mkdir(path.dirname(old),{recursive:true});
        await fs.writeFile(old,"small");
    }
    const mat=s.materials[0];
    Object.assign(mat,{proxySize:2,archive:{albedo:name},absolute:{albedo:old}});
    const scan=async()=>inspect(s,"old",noop);
    await fs.writeFile(local,"small");
    assert.equal((await scan()).rows[0].canRepair,false);
    mat.proxyHashes={albedo:require("crypto").createHash("sha256").update("small").digest("hex")};
    const report=await scan();
    assert.equal(report.rows[0].missing,!oldExists);
    assert.equal(report.rows[0].canRepair,true);
    assert.equal(report.rows[0].canArchive,false);
    const op=await plan(report,"repair");
    assert.equal(op.outputs.length,0);
    assert.equal(op.files[0].to,local);
    assert.equal(op.changes[0].maps.albedo,original);
    assert.equal(op.changes[0].relinkProxy,true);
    await apply(op);
    await fs.writeFile(local,"wrong");
    await assert.rejects(apply(op));
    assert.equal((await scan()).rows[0].canRepair,false);
    await fs.unlink(local);
    assert.equal((await scan()).rows[0].canRepair,false);
});
