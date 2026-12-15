"""Run with a factory-startup Blender in background, from the repository root."""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
import time
import types
import zipfile

import bpy

repo = Path.cwd()
with tempfile.TemporaryDirectory(prefix="Surface Bridge ") as scratch:
    base = Path(scratch)
    host = types.ModuleType("sb_receiver_test")
    host.__file__ = str(base / "__init__.py")
    with zipfile.ZipFile(next((repo / "eagle/packages").glob("eagle_material_bridge-*.zip"))) as package:
        exec(package.read("__init__.py"), host.__dict__)
    host.BASE = base / "EagleMaterialBridgeV2"
    bpy.context.scene.render.engine = "CYCLES"
    project = base / "project"
    project.mkdir()
    bpy.ops.wm.save_as_mainfile(filepath=str(project / "test.blend"))
    host.register()
    host.tick()
    originals = base / "library"
    originals.mkdir()
    for name in ("Steel_BaseColor", "Steel_Normal_DX", "Steel_ORM", "Steel_Height"):
        shutil.copyfile(repo / "eagle/logo.png", originals / (name + ".png"))
    proc = subprocess.Popen(["node", "-e", r"""
    const m=require('./eagle/matching'), s=require('./eagle/sender'), r=require('./eagle/resources');
    const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
    (async()=>{
        const base=process.env.LOCALAPPDATA, old=path.join(base,"library"), next=path.join(base,"moved");
        const t=await s.selectTarget();
        const items=fs.readdirSync(old).map(name=>({name:path.parse(name).name,id:name,ext:'png',filePath:path.join(old,name)}));
        const rows=m.analyse({name:'Steel'},items);
        const p=m.build(rows,(role,op)=>s.accepts(t.session,role,op));
        const library=s.libraryKey(old), migrated=s.libraryKey(next);
        const source=await s.identify(library,'steel-id','2K',rows,p.maps);
        const receipt=await s.send('Steel',p.maps,p.options,null,'',t,true,{source,action:'auto'});
        assert.equal(receipt.applied,'Cube');
        assert.equal(receipt.channels.length,6);
        const scan=()=>s.resources(t);
        const load=async()=>r.inspect(await scan(),migrated,async id=>({id,filePath:path.join(next,id)}));
        const apply=async(report,op)=>r.execute(op,()=>migrated,async()=>assert.deepEqual(await scan(),report.snapshot),()=>s.resources(t,op));
        fs.renameSync(old,next);
        const report=await load();
        assert.equal(report.rows[0].canRepair,true);
        const changes=await r.plan(report,'repair');
        assert.equal(changes.files.length,4);
        assert.equal((await apply(report,changes)).changed,1);
        const fixed=await load();
        assert.equal(fixed.rows[0].missing,false);
        assert.equal(fixed.rows[0].mat.source.library,migrated);
        const op=await r.plan(fixed,'archive');
        assert.equal(op.outputs.length,1);
        assert.equal(fs.existsSync(path.join(base,'project','tex')),false);
        const result=await apply(fixed,op);
        assert.equal(result.changed,1);
        assert.equal(result.copied,1);
        const saved=(await load()).rows[0];
        assert.equal(saved.ready,true);
        assert.equal(saved.canArchive,false);
        const reuse=await s.send('Steel',saved.mat.maps,p.options,null,'',await s.selectTarget(),true,{source:saved.mat.source,action:'auto'});
        assert.equal(reuse.action,'reused');
        assert.equal(reuse.archived,true);
        console.log("PASS relink, archive, deduplication and reuse");
    })().catch(e=>{console.error(e);process.exitCode=1});
    """], env={**os.environ, "LOCALAPPDATA": scratch})
    try:
        end = time.time() + 40
        while proc.poll() is None and time.time() < end:
            host.tick()
            time.sleep(.05)
        assert proc.wait(timeout=3) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        host.unregister()
    bpy.ops.wm.save_as_mainfile(filepath=str(project / "test.blend"))
    moved = base / "detached"
    project.rename(moved)
    (base / "moved").rename(base / "offline")
    bpy.ops.wm.open_mainfile(filepath=str(moved / "test.blend"))
    mat = bpy.context.active_object.active_material
    data = host.metadata(mat)
    assert host.bindings(mat, data, data["maps"])
    textures = [node.image for node in mat.node_tree.nodes if node.type == "TEX_IMAGE"]
    assert len(textures) == 4
    for image in textures:
        assert image.filepath.replace("\\", "/").startswith("//tex/")
        assert Path(bpy.path.abspath(image.filepath)).is_file()
        assert image.size[0] > 0
    scene = bpy.context.scene
    scene.render.resolution_percentage = 100
    scene.render.resolution_x = scene.render.resolution_y = 96
    scene.cycles.samples = 2
    scene.cycles.use_denoising = False
    scene.render.filepath = str(base / "render.png")
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(scene.render.filepath)
    assert max(img.pixels[:][::4]) - min(img.pixels[:][::4]) > .01
    print("PASS moved project, relative paths, offline Cycles render")
