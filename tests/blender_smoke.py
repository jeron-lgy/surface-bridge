"""Run with blender --background --factory-startup --python-exit-code 1 --python tests/blender_smoke.py."""
import types
import json
from pathlib import Path
import tempfile
import time

import bpy


ROOT = Path(__file__).resolve().parents[1]
bridge = types.ModuleType("bridge_test")
bridge.__file__ = str(ROOT / "blender/__init__.py")
exec(Path(bridge.__file__).read_text(encoding="utf8"), bridge.__dict__)
texture = str(ROOT / "eagle/logo.png")


def submit(token, **extra):
    path = bridge.directory / "test.request"
    request = dict(bridge.target(), name="SB test", expires=time.time()+30, applyTo=token,
                   maps=dict.fromkeys(["albedo", "normal", "roughness", "metallic", "ao",
                                       "opacity", "displacement"], texture),
                   options=dict(normal="flipY", ao="R", roughness="G", metallic="B", opacity="invert"))
    request.update(extra)
    bridge.write(path, request)
    bridge.tick()
    result = json.loads(path.with_suffix(".result").read_text(encoding="utf8"))
    assert result["ok"], result
    return result


def check_links(folder):
    obj = bpy.context.view_layer.objects.active
    obj.data.materials.clear()
    origin = dict(library="A", folder="id", size="2K")
    def send(**kw):
        return submit(bridge.selection(), source=origin, **kw)
    first = send()
    assert first["action"] == "created"
    mat = obj.active_material
    count = len(bpy.data.materials)
    extra = mat.node_tree.nodes.new("ShaderNodeGamma")
    extra.label = "manual"
    mat.name = "Renamed"
    for _ in range(5):
        assert send()["action"] == "reused"
    assert len(bpy.data.materials) == count
    assert bridge.active_source(mat)["folder"] == "id"
    other = Path(folder) / "4k.png"
    other.write_bytes(Path(texture).read_bytes())
    maps = dict.fromkeys(bridge.metadata(mat)["maps"], str(other))
    origin["size"] = "4K"
    choice = send(maps=maps)["choice"]
    assert choice["name"] == mat.name and mat.name.startswith("Renamed") and not choice["exact"]
    assert send(maps=maps, action="update", expected=choice["token"])["action"] == "updated"
    assert send(maps=maps, action="update", expected=choice["token"])["choice"]["reason"] == "stale"
    assert extra.label == "manual" and obj.active_material == mat
    assert all(n.image.filepath == str(other) for n in mat.node_tree.nodes if n.type == "TEX_IMAGE")
    assert send(maps=maps, action="ask")["choice"]["exact"]
    next(n for n in mat.node_tree.nodes if n.type == "TEX_IMAGE").image.filepath = texture
    assert send(maps=maps)["choice"]["reason"] == "changed"
    assert send(maps=maps, action="copy")["action"] == "copy"
    assert len(bpy.data.materials) == count + 1
    origin["library"] = "B"
    assert send()["action"] == "created"
    print("PASS", bridge.target()["engine"], "reuse, update, copy, stale, manual edit, separate library")


def check_preview(with_slot):
    obj = bpy.context.view_layer.objects.active
    obj.data.materials.clear()
    original = bpy.data.materials.new("original") if with_slot else None
    if original:
        obj.data.materials.append(original)
    count = len(bpy.data.materials), len(bpy.data.images)
    def same():
        return (len(bpy.data.materials), len(bpy.data.images)) == count
    key = "a" * 32
    lease = bridge.directory / (key + ".preview")
    lease.touch()
    def cmd(action):
        return submit(bridge.selection(), preview=key, step=action, source=dict(library="A", folder="test"))
    cmd("begin")
    for i in range(4):
        cmd("show")
        assert len(bpy.data.materials) == count[0]+1
        assert cmd("original")["original"] and obj.active_material == original
        assert not cmd("resume")["original"] and obj.active_material != original
    assert cmd("cancel")["restored"] and same()
    assert obj.active_material == original and len(obj.material_slots) == int(with_slot)
    cmd("begin")
    lease.unlink()
    bridge.tick()
    assert bridge.preview is None and same() and obj.active_material == original
    lease.touch()
    cmd("begin")
    bridge.stop_preview()
    assert same() and obj.active_material == original
    cmd("begin")
    cmd("keep")
    assert bridge.preview is None and obj.active_material != original
    assert len(bpy.data.materials) == count[0]+1
    kept = obj.active_material
    cmd("begin")
    other = bpy.data.meshes.new("other")
    other.materials.append(obj.active_material)
    tmp = obj.active_material
    assert cmd("cancel")["restored"] and obj.active_material == kept
    assert other.materials[0] == tmp
    print("PASS preview", bridge.target()["engine"], with_slot, "5 switches, compare, restore, expiry, keep, shared")


def check_save(folder):
    obj = bpy.context.view_layer.objects.active
    old = obj.active_material
    key = "b" * 32
    (bridge.directory / (key + ".preview")).touch()
    submit(bridge.selection(), preview=key, step="begin", source=dict(library="A", folder="transient"))
    assert obj.active_material != old
    bpy.ops.wm.save_as_mainfile(filepath=str(Path(folder)/"mid-preview.blend"),copy=True)
    assert bridge.preview is None and obj.active_material == old
    print("PASS save during preview")


def check():
    obj = bpy.context.view_layer.objects.active
    obj.data.materials.clear()
    before = bpy.data.materials.new("original")
    obj.data.materials.append(before)
    token = bridge.selection()
    assert token
    result = submit(token)
    assert result["applied"] == obj.name and result["heightAsBump"]
    mat = obj.active_material
    assert mat.name == result["name"] and len(obj.material_slots) == 1
    shader = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    source = lambda socket: socket.links[0].from_node
    assert source(shader.inputs["Base Color"]).type == "MIX_RGB"
    assert shader.inputs["Roughness"].links[0].from_socket.name == "Y"
    assert shader.inputs["Metallic"].links[0].from_socket.name == "Z"
    bump = source(shader.inputs["Normal"])
    assert bump.type == "BUMP" and bump.inputs["Height"].is_linked
    combine = source(source(bump.inputs["Normal"]).inputs["Color"])
    assert source(combine.inputs[1]).operation == "SUBTRACT"
    assert source(shader.inputs["Alpha"]).operation == "SUBTRACT"
    assert not submit(token)["applied"] and obj.active_material == mat
    obj.data.materials.append(before)
    assert bridge.selection() is None
    assert not submit(None)["applied"] and len(obj.material_slots) == 2
    obj.data.materials.clear()
    assert submit(bridge.selection())["applied"] == obj.name
    print("PASS", bpy.app.version_string, bridge.target()["engine"], "assignment, stale token, multiple slots, PBR")


with tempfile.TemporaryDirectory() as folder:
    bridge.BASE = Path(folder)
    bridge.register()
    try:
        for engine in ("CYCLES", "BLENDER_EEVEE"):
            bpy.context.scene.render.engine = engine
            check()
            check_links(folder)
            check_preview(True)
            check_preview(False)
        check_save(folder)
    finally:
        bridge.unregister()
