"""Local Eagle texture-set importer for Cinema 4D 2027 / Octane."""
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time
import uuid

import c4d


# Private development ID. Obtain a Maxon-issued ID for public distribution.
PLUGIN_ID = 105987631
OCTANE_MATERIAL = 1029501
IMAGE_TEXTURE = 1029508
BASE = Path(os.environ["LOCALAPPDATA"]) / "EagleOctaneBridge"
SLOTS = {
    "albedo": "OCT_MATERIAL_DIFFUSE_LINK",
    "roughness": "OCT_MATERIAL_ROUGHNESS_LINK",
    "normal": "OCT_MATERIAL_NORMAL_LINK",
    "specular": "OCT_MATERIAL_SPECULAR_LINK",
    "metallic": "OCT_MAT_SPECULAR_MAP_LINK",
    "bump": "OCT_MATERIAL_BUMP_LINK",
    "opacity": "OCT_MATERIAL_OPACITY_LINK",
    "anisotropy": "OCT_MAT_ANISOTROPY_LINK",
    "rotation": "OCT_MAT_ANISOTROPY_ROTATION_LINK",
    "coat": "OCT_MAT_COATING_LINK",
    "coatRoughness": "OCT_MAT_COATING_ROUGHNESS_LINK",
    "sheen": "OCT_MAT_SHEEN_LINK",
    "sheenRoughness": "OCT_MAT_SHEEN_ROUGHNESS_LINK",
    "displacement": "OCT_MATERIAL_DISPLACEMENT_LINK",
}
EXTENSIONS = {".tif", ".tiff", ".png", ".jpg", ".jpeg", ".tga", ".exr", ".bmp"}


def write_json(path, value):
    pending = path.with_suffix(".tmp")
    pending.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    os.replace(pending, path)


def make_shader(mat, type_id, name):
    shader = c4d.BaseShader(type_id)
    if shader is None:
        raise RuntimeError("无法创建 Octane 节点：" + name)
    shader.SetName(name)
    mat.InsertShader(shader)
    return shader


def texture_node(mat, role, reference, operation):
    shader = make_shader(mat, IMAGE_TEXTURE, role)
    shader[c4d.IMAGETEXTURE_FILE] = str(reference)
    srgb = role == "albedo" and reference.suffix.lower() != ".exr"
    shader[c4d.IMAGETEXTURE_GAMMA] = 1.0
    shader[c4d.IMAGETEX_COLOR_SPACE] = c4d.IMAGETEX_CS_SRGB if srgb else c4d.IMAGETEX_CS_LINEAR_SRGB
    rgb = role in ("albedo", "normal") or operation in ("R", "G", "B")
    shader[c4d.IMAGETEXTURE_MODE] = 0 if rgb else 1
    if str(shader[c4d.IMAGETEXTURE_FILE]) != str(reference):
        raise RuntimeError("Octane 未接受贴图路径：" + role)
    if operation == "invert":
        shader[c4d.IMAGETEXTURE_INVERT] = True
    elif operation == "flipY":
        convert = make_shader(mat, 1056191, "DirectX → OpenGL")
        convert[c4d.CHNINV_INPUT] = shader
        convert[c4d.CHNINV_INV_R_CHN] = False
        convert[c4d.CHNINV_INV_G_CHN] = True
        convert[c4d.CHNINV_INV_B_CHN] = False
        return convert
    elif operation in ("R", "G", "B"):
        pick = make_shader(mat, 1056190, role + " · " + operation)
        pick[c4d.CHNPICK_INPUT] = shader
        pick[c4d.CHNPICK_CHANNEL] = "RGB".index(operation)
        return pick
    if role == "displacement":
        displacement = make_shader(mat, 1031901, "Texture Displacement")
        displacement[c4d.DISPLACEMENT_TEXTURE] = shader
        return displacement
    return shader


def import_material(doc, request):
    name = request["name"]
    maps = request["maps"]
    if not isinstance(name, str) or not name.strip() or not maps:
        raise ValueError("材质名称或贴图清单为空")
    sources = {}
    for role, filename in maps.items():
        path = Path(filename)
        if (role not in SLOTS and role != "ao") or path.suffix.lower() not in EXTENSIONS:
            raise ValueError("不支持的贴图类型：" + role)
        if not path.is_absolute() or not path.is_file():
            raise ValueError("找不到贴图：" + str(path))
        sources[role] = path

    mat = c4d.BaseMaterial(OCTANE_MATERIAL)
    if mat is None:
        raise RuntimeError("当前 C4D 未加载 Octane 材质插件")
    mat.SetName(name)
    mat[c4d.OCT_MATERIAL_TYPE] = c4d.OCT_MAT_TYPE_UNIVERSAL
    mat[c4d.OCT_MAT_SPECULAR_MAP_FLOAT] = 0.0
    project = doc.GetDocumentPath()
    bundle = None
    try:
        if project:
            tex = Path(project) / "tex"
            tex.mkdir(exist_ok=True)
            slug = re.sub(r'[^\w-]+', "_", name)[:75]
            bundle = Path(tempfile.mkdtemp(prefix=slug + "-", dir=tex))
        nodes = {}
        references = {}
        for role, path in sources.items():
            reference = path
            if path in references:
                reference = references[path]
            elif bundle:
                dest = bundle / (role + path.suffix.lower())
                shutil.copy2(path, dest)
                reference = dest.relative_to(project)
            references[path] = reference
            nodes[role] = texture_node(mat, role, reference, request.get("options", {}).get(role))
        if "ao" in nodes:
            blend = make_shader(mat, 1029516, "Albedo × AO")
            blend[c4d.MULTIPLY_TEXTURE1] = nodes["albedo"]
            blend[c4d.MULTIPLY_TEXTURE2] = nodes.pop("ao")
            nodes["albedo"] = blend
        for role, shader in nodes.items():
            slot = getattr(c4d, SLOTS[role])
            mat[slot] = shader
            if mat[slot] != shader:
                raise RuntimeError("Octane 未接受贴图连接：" + role)
        mat.Message(c4d.MSG_UPDATE)
        c4d.StopAllThreads()
        doc.StartUndo()
        try:
            doc.InsertMaterial(mat)
            doc.AddUndo(c4d.UNDOTYPE_NEWOBJ, mat)
        finally:
            doc.EndUndo()
    except Exception:
        if mat.GetDocument() is None and bundle is not None:
            shutil.rmtree(bundle)
        raise
    c4d.EventAdd()
    return {"name": mat.GetName(), "channels": list(sources),
            "project": doc.GetDocumentName(), "copied": bundle is not None}


class EagleReceiver(c4d.plugins.MessageData):
    def __init__(self):
        self.directory = BASE / uuid.uuid4().hex
        self.directory.mkdir(parents=True)
        self.active_doc = None
        self.doc_key = ""
        self.next_heartbeat = 0

    def GetTimer(self):
        return 450

    def CoreMessage(self, message, data):
        if message != c4d.MSG_TIMER:
            return True
        doc = c4d.documents.GetActiveDocument()
        # C4D can free the previous document before the next timer tick.
        previous = self.active_doc() if self.active_doc is not None else None
        if doc != previous:
            self.active_doc = doc
            self.doc_key = uuid.uuid4().hex
            self.next_heartbeat = 0
        if time.monotonic() >= self.next_heartbeat:
            write_json(self.directory / "session.json", {
                "version": 1, "mappingVersion": 2, "doc": self.doc_key, "project": doc.GetDocumentName() if doc else "",
                "pid": os.getpid(), "updated": time.time(),
            })
            self.next_heartbeat = time.monotonic() + 3
        for job in self.directory.glob("*.request"):
            working = job.with_suffix(".working")
            try:
                job.rename(working)
            except FileNotFoundError:
                continue
            try:
                request = json.loads(working.read_text(encoding="utf-8"))
                if request["expires"] < time.time() or not doc or request["doc"] != self.doc_key:
                    raise ValueError("目标工程已切换或请求已过期，请在 Eagle 重新发送")
                if not c4d.plugins.FindPlugin(OCTANE_MATERIAL, c4d.PLUGINTYPE_MATERIAL):
                    raise RuntimeError("当前 C4D 未加载 Octane")
                result = {"ok": True, **import_material(doc, request)}
            except Exception as error:
                result = {"ok": False, "error": str(error)}
            write_json(job.with_suffix(".result"), result)
            working.unlink()
            break
        return True


if __name__ == "__main__":
    c4d.plugins.RegisterMessagePlugin(id=PLUGIN_ID, str="Eagle → Octane",
                                      info=0, dat=EagleReceiver())
