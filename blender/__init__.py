import json
import os
from pathlib import Path
import time
import uuid

import bpy

BASE = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "EagleMaterialBridgeV2"
PORTS = {"albedo": "Base Color", "roughness": "Roughness", "metallic": "Metallic",
         "normal": "Normal", "anisotropy": "Anisotropic IOR Level",
         "rotation": "Anisotropic Rotation", "opacity": "Alpha"}
directory = None
last_beat = 0
generation = ""


@bpy.app.handlers.persistent
def reset_target(_):
    global generation
    generation = uuid.uuid4().hex


def write(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf8")
    tmp.replace(path)


def target():
    scene = bpy.context.scene
    path = bpy.data.filepath
    return {"doc": f"{generation}/{path}/{scene.session_uid}", "engine": scene.render.engine,
            "project": f"{Path(path).name or 'Untitled'} · {scene.name}"}


def create_material(request):
    images = []
    mat = bpy.data.materials.new(request["name"])
    try:
        mat.use_nodes = True
        mat.use_fake_user = True
        tree = mat.node_tree
        shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
        for index, (role, filename) in enumerate(request["maps"].items()):
            if role not in PORTS or request.get("options", {}).get(role):
                raise ValueError(f"Blender 尚未支持此映射：{role}")
            image = bpy.data.images.load(filename, check_existing=False)
            images.append(image)
            image.colorspace_settings.name = "Non-Color" if role != "albedo" else (
                "Linear Rec.709" if Path(filename).suffix.lower() == ".exr" else "sRGB")
            tex = tree.nodes.new("ShaderNodeTexImage")
            tex.image = image
            tex.label = role
            tex.location = (-700, 300 - index * 320)
            signal = tex.outputs["Color"]
            if role == "normal":
                normal = tree.nodes.new("ShaderNodeNormalMap")
                normal.location = (-320, tex.location.y)
                tree.links.new(signal, normal.inputs["Color"])
                signal = normal.outputs["Normal"]
            socket = PORTS[role]
            if role == "anisotropy" and socket not in shader.inputs:
                socket = "Anisotropic"
            tree.links.new(signal, shader.inputs[socket])
        return mat.name
    except Exception:
        bpy.data.materials.remove(mat)
        for image in images:
            if not image.users:
                bpy.data.images.remove(image)
        raise


def tick():
    global last_beat
    current = target()
    if time.monotonic() - last_beat > 2:
        write(directory / "session.json", dict(current, version=2, mappingVersion=2,
              host="Blender " + bpy.app.version_string, updated=time.time()))
        last_beat = time.monotonic()
    for job in directory.glob("*.request"):
        working = job.with_suffix(".working")
        try:
            job.rename(working)
        except FileNotFoundError:
            continue
        try:
            request = json.loads(working.read_text(encoding="utf8"))
            if request["expires"] < time.time() or any(request[k] != current[k] for k in ("doc", "engine")):
                raise ValueError("目标场景或渲染器已切换，或请求已过期")
            if current["engine"] not in ("CYCLES", "BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
                raise ValueError("不支持的渲染器：" + current["engine"])
            result = dict(ok=True, name=create_material(request), channels=list(request["maps"]),
                          project=current["project"], copied=False)
        except Exception as error:
            result = dict(ok=False, error=str(error))
        write(job.with_suffix(".result"), result)
        working.unlink()
        break
    return 0.45


def register():
    global directory, last_beat
    directory = BASE / uuid.uuid4().hex
    directory.mkdir(parents=True)
    last_beat = 0
    reset_target(None)
    bpy.app.handlers.load_post.append(reset_target)
    bpy.app.timers.register(tick, persistent=True)


def unregister():
    if bpy.app.timers.is_registered(tick):
        bpy.app.timers.unregister(tick)
    bpy.app.handlers.load_post.remove(reset_target)
    (directory / "session.json").unlink(missing_ok=True)
