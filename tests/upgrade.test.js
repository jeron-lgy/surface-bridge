const test = require("node:test");
const assert = require("node:assert/strict");
const {build} = require("../eagle/matching");
const {accepts} = require("../eagle/sender");
const {installationStatus} = require("../eagle/receivers");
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
    assert.equal(await status(),"current");
});
