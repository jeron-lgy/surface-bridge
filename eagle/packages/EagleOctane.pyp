"""Local Eagle texture-set importer for Cinema 4D 2027 / Octane and Redshift."""
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time
import uuid

import c4d


# Maxon Plugin Cafe: SurfaceBridge-Cinema4DReceiver.
PLUGIN_ID = 1074746
OCTANE_MATERIAL = 1029501
IMAGE_TEXTURE = 1029508
BASE = Path(os.environ["LOCALAPPDATA"]) / "EagleMaterialBridgeV2"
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


RS_PORTS = {
    "albedo": "base_color", "roughness": "refl_roughness", "metallic": "metalness",
    "anisotropy": "refl_aniso", "rotation": "refl_aniso_rotation", "normal": "bump_input",
}


def effective_engine(doc):
    takes = doc.GetTakeData()
    settings = takes.GetCurrentTake().GetEffectiveRenderData(takes)[0] if takes else None
    return (settings or doc.GetActiveRenderData())[c4d.RDATA_RENDERENGINE]


def redshift_material(references, options):
    import maxon
    core = "com.redshift3d.redshift4c4d.nodes.core."
    space = maxon.Id("com.redshift3d.redshift4c4d.class.nodespace")
    mat = c4d.BaseMaterial(c4d.Mmaterial)
    nm = mat.GetNodeMaterialReference()
    nm.CreateDefaultGraph(space)
    graph = nm.GetGraph(space)
    surface = maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(core + "standardmaterial"), True)[0]

    def port(node, key, output=False):
        group = node.GetOutputs() if output else node.GetInputs()
        return group.FindChild(core + key)

    with graph.BeginTransaction() as transaction:
        for role, reference in references.items():
            operation = options.get(role)
            if role not in RS_PORTS or (operation and (role, operation) != ("normal", "flipY")):
                raise ValueError(f"Redshift 尚未支持 {role} {operation or ''}")
            image = graph.AddChild("", maxon.Id(core + "texturesampler"), maxon.DataDictionary())
            image.SetValue(maxon.NODE.BASE.NAME, role)
            tex = port(image, "texturesampler.tex0")
            tex.FindChild("path").SetPortValue(maxon.Url(str(reference)))
            color_space = ("sRGB" if reference.suffix.lower() != ".exr" else "Auto") if role == "albedo" else "Raw"
            tex.FindChild("colorspace").SetPortValue(color_space)
            signal = port(image, "texturesampler.outcolor", True)
            if role == "normal":
                bump = graph.AddChild("", maxon.Id(core + "bumpmap"), maxon.DataDictionary())
                port(bump, "bumpmap.inputtype").SetPortValue(1)
                port(bump, "bumpmap.flipy").SetPortValue(operation == "flipY")
                signal.Connect(port(bump, "bumpmap.input"))
                signal = port(bump, "bumpmap.out", True)
            signal.Connect(port(surface, "standardmaterial." + RS_PORTS[role]))
        transaction.Commit()
    return mat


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

    engine = effective_engine(doc)
    if engine not in (1036219, 1029525):
        raise ValueError(f"暂不支持当前渲染器 {engine}")
    mat = None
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
        if engine == 1036219:
            mat = redshift_material({role: references[path] for role, path in sources.items()}, request.get("options", {}))
        else:
            mat = c4d.BaseMaterial(OCTANE_MATERIAL)
            if mat is None:
                raise RuntimeError("当前 C4D 未加载 Octane 材质插件")
            mat[c4d.OCT_MATERIAL_TYPE] = c4d.OCT_MAT_TYPE_UNIVERSAL
            mat[c4d.OCT_MAT_SPECULAR_MAP_FLOAT] = 0.0
            for role, path in sources.items():
                reference = references[path]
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
        mat.SetName(name)
        mat.Message(c4d.MSG_UPDATE)
        c4d.StopAllThreads()
        doc.StartUndo()
        try:
            doc.InsertMaterial(mat)
            doc.AddUndo(c4d.UNDOTYPE_NEWOBJ, mat)
        finally:
            doc.EndUndo()
    except Exception:
        if bundle is not None and (mat is None or mat.GetDocument() is None):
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
            engine = effective_engine(doc) if doc else None
            capabilities = {}
            if engine == 1036219:
                capabilities = {role: [""] for role in RS_PORTS}
                capabilities["normal"].append("flipY")
            elif engine == 1029525:
                capabilities = {role: ["", "R", "G", "B", "invert", "flipY"] for role in (*SLOTS, "ao")}
            write_json(self.directory / "session.json", {
                "version": 2, "engine": engine, "capabilities": capabilities, "mappingVersion": 2, "doc": self.doc_key, "project": doc.GetDocumentName() if doc else "",
                "host": "Cinema 4D " + str(c4d.GetC4DVersion() // 1000),
                "receiverPath": __file__, "pid": os.getpid(), "updated": time.time(),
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
                if request.get("engine") != effective_engine(doc):
                    raise RuntimeError("工程渲染器已切换，请重新发送")
                result = {"ok": True, **import_material(doc, request)}
            except Exception as error:
                result = {"ok": False, "error": str(error)}
            write_json(job.with_suffix(".result"), result)
            working.unlink()
            break
        return True


if __name__ == "__main__":
    registered = c4d.plugins.RegisterMessagePlugin(id=PLUGIN_ID, str="Eagle Material Bridge",
                                      info=0, dat=EagleReceiver())
    print("[Surface Bridge] {} | C4D {} | {}".format("registered" if registered else "registration failed", c4d.GetC4DVersion(), __file__))
