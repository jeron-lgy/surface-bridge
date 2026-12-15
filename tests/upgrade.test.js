const test = require("node:test");
const assert = require("node:assert/strict");
const {build} = require("../eagle/matching");
const {accepts} = require("../eagle/sender");
const {installationStatus, planInstall, install, backupRoot} = require("../eagle/receivers");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

test("filter before duplicate detection, preserving both skipped source rows", () => {
    const rows = ["albedo","specular","specular"].map((role,i)=>({role,item:{filePath:i+".png"}}));
    const blender = {engine:"CYCLES"};
    const plan = build(rows,(role,op)=>accepts(blender,role,op));
    assert.deepEqual(plan.maps,{albedo:"0.png"});
    assert.deepEqual(plan.conflicts,[]);
    assert.equal(plan.unused.size,2);
    const future = {...blender,capabilities:{albedo:[""],specular:[""]}};
    assert.equal(build(rows,(role,op)=>accepts(future,role,op)).conflicts.length,1);
});

test("C4D legacy ID and changed same-ID files require an update", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),"surface-bridge-"));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const file = path.join(root,"EagleOctane","EagleOctane.pyp");
    await fs.mkdir(path.dirname(file));
    const plugin = path.resolve(__dirname,"../eagle");
    const status = () => installationStatus({profiles:[]},root,plugin);
    assert.equal(await status(),"missing");
    for (const id of [105987631,1074746]) {
        await fs.writeFile(file,"PLUGIN_ID = "+id+"\n");
        assert.equal(await status(),"update");
    }
    await fs.copyFile(path.join(plugin,"packages","EagleOctane.pyp"),file);
    assert.equal(await status(),"update");
    await fs.cp(path.join(plugin,"packages","res"),path.join(path.dirname(file),"res"),{recursive:true});
    assert.equal(await status(),"current");
    await fs.writeFile(path.join(path.dirname(file),"res","description","Tsurfacebridge.res"),"custom");
    assert.equal(await status(),"conflict");
});

async function receiverFixture(t) {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "surface-update-"));
    const local = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = path.join(work, "local");
    t.after(async () => {
        if (local === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = local;
        await fs.rm(work,{recursive:true,force:true});
    });
    const app = {name:"Cinema 4D 2025", profiles:[]};
    const dir = path.join(work, "plugins");
    const plugin = path.resolve(__dirname,"../eagle");
    const preview = () => planInstall(app,dir,plugin);
    return {app,dir,plugin,preview};
}

test("preview is read only and C4D updates preserve the original bytes and recovery path", async t => {
    const {preview,plugin} = await receiverFixture(t);
    const fresh = await preview();
    assert.equal(fresh.status,"missing");
    await assert.rejects(fs.stat(path.dirname(fresh.target)),{code:"ENOENT"});
    await assert.rejects(fs.stat(backupRoot()),{code:"ENOENT"});
    assert.equal(await install(fresh,plugin),null);
    const old = Buffer.from("PLUGIN_ID = 105987631\r\n# local edit\r\n");
    await fs.writeFile(fresh.target,old);
    const update = await preview();
    assert.equal(update.status,"update");
    assert.deepEqual(await fs.readFile(fresh.target),old);
    const folder = await install(update,plugin);
    assert.equal((await preview()).status,"current");
    assert.ok((await fs.readFile(path.join(folder,"RESTORE.txt"),"utf8")).includes(fresh.target));
    await fs.copyFile(path.join(folder,"EagleOctane.pyp"),fresh.target);
    assert.deepEqual(await fs.readFile(fresh.target),old);
});

test("stale plans, unknown files and unavailable backups preserve the target", async t => {
    const {preview,plugin} = await receiverFixture(t);
    const fresh = await preview();
    await fs.mkdir(path.dirname(fresh.target),{recursive:true});
    await fs.writeFile(fresh.target,"");
    assert.equal((await preview()).status,"conflict");
    await assert.rejects(install(fresh,plugin));
    assert.equal(await fs.readFile(fresh.target,"utf8"),"");
    await fs.writeFile(fresh.target,"PLUGIN_ID = 1074746\n# initial\n");
    const old = await preview();
    const edit = "PLUGIN_ID = 1074746\n# additional local work\n";
    await fs.writeFile(fresh.target,edit);
    await assert.rejects(install(old,plugin));
    const current = await preview();
    await fs.mkdir(path.dirname(backupRoot()),{recursive:true});
    await fs.writeFile(backupRoot(),"occupied");
    await assert.rejects(install(current,plugin));
    assert.equal(await fs.readFile(fresh.target,"utf8"),edit);
});

test("Blender preview protects unknown, unchanged and newer extensions", async t => {
    const {dir,plugin} = await receiverFixture(t);
    const app = {name:"Blender 5.1", root:"unused", repositories:[]};
    const preview = () => planInstall(app,dir,plugin);
    const fresh = await preview();
    assert.equal(fresh.status,"missing");
    assert.equal(fresh.repo.register,true);
    await fs.mkdir(fresh.target,{recursive:true});
    assert.equal((await preview()).status,"conflict");
    const script = path.join(fresh.target,"__init__.py");
    await fs.writeFile(script,"# user modifications");
    for (const [version,status] of [[fresh.version,"current"],["10.0.0","newer"],["0.1.0","update"]]) {
        await fs.writeFile(path.join(fresh.target,"blender_manifest.toml"),
            'id = "eagle_material_bridge"\nversion = "' + version + '"\n');
        const plan = await preview();
        assert.equal(plan.status,status);
        if (status !== "update") await assert.rejects(install(plan,plugin));
    }
    await assert.rejects(fs.stat(backupRoot()),{code:"ENOENT"});
    assert.equal(await fs.readFile(script,"utf8"),"# user modifications");
});
