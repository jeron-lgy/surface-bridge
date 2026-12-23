"""Exercise actual baked PNGs on disposable C4D documents or factory-startup Blender.
Set SB_BAKED_FIXTURE to the JSON created by the optional studio Electron smoke test.
"""
import json
import os
from pathlib import Path
import tempfile
import time
import types

root = Path(__file__).resolve().parents[1]
fixture = json.loads(Path(os.environ["SB_BAKED_FIXTURE"]).read_text(encoding="utf8"))
assert all(Path(f).is_file() for f in fixture["maps"].values())
expected = {"albedo", "roughness", "normal", "ao", "metallic", "displacement"}
assert expected == set(fixture["maps"])
assert fixture["options"]["normal"] == "flipY"

try:
    import bpy
except ImportError:
    import c4d
    receiver = root / "c4d/EagleOctane/EagleOctane.pyp"
    scope = dict(__file__=str(receiver), __name__="baked_test")
    exec(receiver.read_text(encoding="utf8"), scope)
    for engine in (1036219, 1029525):
        if not c4d.plugins.FindPlugin(engine, c4d.PLUGINTYPE_ANY):
            print("SKIP unavailable engine", engine)
            continue
        doc = c4d.documents.BaseDocument()
        doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
        obj = c4d.BaseObject(c4d.Ocube)
        doc.InsertObject(obj)
        doc.SetActiveObject(obj)
        result = scope["import_material"](doc, dict(fixture, engine=engine, applyTo=scope["assignment_target"](doc)[0]))
        assert set(result["channels"]) == expected and result["applied"] == obj.GetName(), result
        assert obj.GetTag(c4d.Ttexture)[c4d.TEXTURETAG_MATERIAL] == doc.GetFirstMaterial()
        assert doc.DoUndo() and not doc.GetFirstMaterial()
        print("PASS baked material and undo", engine)
else:
    bridge = types.ModuleType("baked_test")
    bridge.__file__ = str(root / "blender/__init__.py")
    exec(Path(bridge.__file__).read_text(encoding="utf8"), bridge.__dict__)
    with tempfile.TemporaryDirectory() as temp:
        bridge.BASE = Path(temp)
        bridge.register()
        try:
            for engine in ("CYCLES", "BLENDER_EEVEE"):
                bpy.context.scene.render.engine = engine
                obj = bpy.context.view_layer.objects.active
                obj.data.materials.clear()
                request = dict(bridge.target(), **fixture, applyTo=bridge.selection(), expires=time.time()+30)
                path = bridge.directory / "baked.request"
                bridge.write(path, request)
                bridge.tick()
                result = json.loads(path.with_suffix(".result").read_text(encoding="utf8"))
                assert result["ok"] and result["applied"] == obj.name and set(result["channels"]) == expected, result
                images = [n.image for n in obj.active_material.node_tree.nodes if n.type == "TEX_IMAGE"]
                assert {Path(im.filepath) for im in images} == {Path(f) for f in fixture["maps"].values()}
                assert all(tuple(im.size) == (1024, 1024) for im in images)
                print("PASS baked material", bpy.app.version_string, engine, len(images))
        finally:
            bridge.unregister()
