"""Local Eagle texture-set importer for Cinema 4D 2027 / Octane and Redshift."""
import json
import hashlib
import os
import re
from pathlib import Path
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


def texture_node(mat, role, reference, operation, handles):
    shader = make_shader(mat, IMAGE_TEXTURE, role)
    handles[role] = uuid.uuid4().hex
    shader.GetDataInstance().SetString(PLUGIN_ID, handles[role])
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
    return shader


RS_PORTS = {
    "albedo": "base_color", "roughness": "refl_roughness", "metallic": "metalness",
    "anisotropy": "refl_aniso", "rotation": "refl_aniso_rotation", "normal": "bump_input",
    "opacity": "opacity_color",
}
RS_CAPABILITIES = {role: [""] for role in RS_PORTS}
RS_CAPABILITIES.update(normal=["", "flipY"], ao=["", "R", "G", "B"],
                       metallic=["", "R", "G", "B"], roughness=["", "R", "G", "B", "invert"],
                       opacity=["", "invert"], displacement=[""])


def effective_engine(doc):
    takes = doc.GetTakeData()
    effective = takes.GetCurrentTake().GetEffectiveRenderData(takes) if takes else None
    settings = effective[0] if effective else None
    return (settings or doc.GetActiveRenderData())[c4d.RDATA_RENDERENGINE]


def redshift_material(references, options, handles):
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

    def create(kind):
        return graph.AddChild("", maxon.Id(core + kind), maxon.DataDictionary())

    signals, textures, splitters, paths = {}, {}, {}, {}
    with graph.BeginTransaction() as transaction:
        for role, reference in references.items():
            operation = options.get(role, "")
            if operation not in RS_CAPABILITIES.get(role, ()):
                raise ValueError(f"Redshift 尚未支持 {role} {operation or ''}")
            color_space = ("sRGB" if reference.suffix.lower() != ".exr" else "Auto") if role == "albedo" else "Raw"
            key = (reference, color_space)
            if key not in textures:
                image = create("texturesampler")
                paths[key] = str(image.GetPath())
                image.SetValue(maxon.NODE.BASE.NAME, reference.stem if operation in ("R","G","B") else role)
                tex = port(image, "texturesampler.tex0")
                tex.FindChild("path").SetPortValue(maxon.Url(str(reference)))
                tex.FindChild("colorspace").SetPortValue(color_space)
                textures[key] = port(image, "texturesampler.outcolor", True)
            handles[role] = paths[key]
            signal = textures[key]
            if operation in ("R", "G", "B"):
                if key not in splitters:
                    splitters[key] = create("rscolorsplitter")
                    signal.Connect(port(splitters[key], "rscolorsplitter.input"))
                signal = port(splitters[key], "rscolorsplitter.out" + operation.lower(), True)
            elif operation == "invert":
                inverse = create("rsmathsub")
                port(inverse, "rsmathsub.input1").SetPortValue(1.0)
                signal.Connect(port(inverse, "rsmathsub.input2"))
                signal = port(inverse, "rsmathsub.out", True)
            if role == "normal":
                bump = create("bumpmap")
                port(bump, "bumpmap.inputtype").SetPortValue(1)
                port(bump, "bumpmap.flipy").SetPortValue(operation == "flipY")
                signal.Connect(port(bump, "bumpmap.input"))
                signal = port(bump, "bumpmap.out", True)
            signals[role] = signal
        if "ao" in signals:
            multiply = create("rsmathmulvector")
            signals["albedo"].Connect(port(multiply, "rsmathmulvector.input1"))
            signals.pop("ao").Connect(port(multiply, "rsmathmulvector.input2"))
            signals["albedo"] = port(multiply, "rsmathmulvector.out", True)
        height = signals.pop("displacement", None)
        if height is not None and options.get("connectDisplacement") is True:
            output_id = "com.redshift3d.redshift4c4d.node.output"
            output = maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(output_id), True)[0]
            displacement = create("displacement")
            height.Connect(port(displacement, "displacement.texmap"))
            port(displacement, "displacement.out", True).Connect(output.GetInputs().FindChild(output_id + ".displacement"))
        for role, signal in signals.items():
            signal.Connect(port(surface, "standardmaterial." + RS_PORTS[role]))
        transaction.Commit()
    return mat


def assignment_target(doc):
    if doc is None or doc.GetMode() not in (c4d.Mmodel, c4d.Mobject):
        return None
    selected = doc.GetActiveObjects(c4d.GETACTIVEOBJECTFLAGS_CHILDREN)
    if len(selected) != 1 or not selected[0].GetInfo() & (c4d.OBJECT_POLYGONOBJECT | c4d.OBJECT_GENERATOR):
        return None
    obj = selected[0]
    tags = [tag for tag in obj.GetTags() if tag.CheckType(c4d.Ttexture)]
    if len(tags) > 1 or (tags and tags[0][c4d.TEXTURETAG_RESTRICTION]):
        return None
    tag = tags[0] if tags else None
    token = f"{obj.GetGUID()}/{hash(tag) if tag else 0}/{hash(tag[c4d.TEXTURETAG_MATERIAL]) if tag else 0}"
    return token, obj, tag


def material_name(mat):
    return mat.GetName()


def metadata(mat):
    if mat is None:
        return None
    try:
        data = json.loads(mat.GetDataInstance().GetString(PLUGIN_ID))
        if (isinstance(data, dict) and not data.get("trial") and all(isinstance(data.get(k), dict) for k in ("source", "handles", "maps", "options"))
                and data.get("token") and data.get("engine") and data["source"].get("library") and data["source"].get("folder")):
            return data
    except (TypeError, ValueError):
        pass
    return None


def current_material(doc):
    if not doc:
        return None
    tag, slot = object_context(doc)
    if tag:
        return slot[c4d.TEXTURETAG_MATERIAL] if slot else None
    selected = doc.GetActiveMaterials()
    if selected:
        return selected[0] if len(selected) == 1 else None
    target = assignment_target(doc)
    return target[2][c4d.TEXTURETAG_MATERIAL] if target and target[2] else None


def expected_sources(data, role):
    roles = [role]
    if role == "albedo" and "ao" in data["handles"]:
        roles.append("ao")
    result = set()
    for key in roles:
        op = data["options"].get(key)
        result.add((data["handles"][key], op if op in ("R", "G", "B") else None))
    return result


def octane_sources(shader):
    """Read shader links, stopping at image nodes (their UV inputs are unrelated)."""
    pending, visited, sources = [(shader, None)], set(), set()
    while pending:
        node, channel = pending.pop()
        if (node, channel) in visited:
            continue
        visited.add((node, channel))
        if node.CheckType(IMAGE_TEXTURE):
            sources.add((node.GetDataInstance().GetString(PLUGIN_ID), channel))
            continue
        if node.CheckType(1056190):
            index = node[c4d.CHNPICK_CHANNEL]
            if index not in (0, 1, 2):
                return None
            channel = "RGB"[index]
        for _, value in node.GetDataInstance():
            if isinstance(value, c4d.BaseShader):
                pending.append((value, channel))
    return sources


def redshift_sources(port, images):
    """Walk upstream, retaining the splitter output for shared ORM samplers."""
    import maxon
    pending, visited, sources = [(port, None)], set(), set()
    while pending:
        socket, channel = pending.pop()
        for output, _ in socket.GetConnections(maxon.PORT_DIR.INPUT):
            node = output.GetAncestor(maxon.NODE_KIND.NODE)
            path = str(node.GetPath())
            branch = channel
            socket_id = str(output.GetId())
            if ".rscolorsplitter.out" in socket_id:
                branch = socket_id.rsplit(".out", 1)[-1].upper()
            if (path, branch) in visited:
                continue
            visited.add((path, branch))
            if path in images:
                sources.add((path, branch))
            else:
                pending.extend((child, branch) for child in node.GetInputs().GetChildren())
    return sources


def redshift_links(graph, data, images):
    import maxon
    standard = "com.redshift3d.redshift4c4d.nodes.core.standardmaterial"
    output = "com.redshift3d.redshift4c4d.node.output"
    surfaces = maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(standard), True)
    outputs = maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(output), True)
    if len(surfaces) != 1 or len(outputs) != 1:
        return False
    final = outputs[0].GetInputs()
    links = final.FindChild(output + ".surface").GetConnections(maxon.PORT_DIR.INPUT)
    if len(links) != 1 or links[0][0].GetAncestor(maxon.NODE_KIND.NODE) != surfaces[0]:
        return False
    for role in data["handles"].keys() & RS_PORTS.keys():
        port = surfaces[0].GetInputs().FindChild(standard + "." + RS_PORTS[role])
        if redshift_sources(port, images) != expected_sources(data, role):
            return False
    if "displacement" in data["handles"]:
        port = final.FindChild(output + ".displacement")
        if not data["options"].get("connectDisplacement", True):
            return not port.GetConnections(maxon.PORT_DIR.INPUT)
        return redshift_sources(port, images) == expected_sources(data, "displacement")
    return True


def bindings(mat, data, maps):
    import maxon
    plan, nodes = {}, {}
    graph = None
    if data["engine"] == 1036219:
        space = maxon.Id("com.redshift3d.redshift4c4d.class.nodespace")
        nm = mat.GetNodeMaterialReference()
        if not nm or not nm.HasSpace(space):
            return None
        graph = nm.GetGraph(space)
        asset = "com.redshift3d.redshift4c4d.nodes.core.texturesampler"
        for node in maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(asset), True):
            port = node.GetInputs().FindChild(asset + ".tex0").FindChild("path")
            nodes[str(node.GetPath())] = port
    else:
        shader = mat.GetFirstShader()
        while shader:
            if shader.CheckType(IMAGE_TEXTURE):
                key = shader.GetDataInstance().GetString(PLUGIN_ID)
                if key and key in nodes:
                    return None
                nodes[key] = shader
            shader = shader.GetNext()
    if data["handles"].keys() != maps.keys():
        return None
    if graph is not None:
        if not redshift_links(graph, data, nodes):
            return None
    else:
        for role in maps.keys() & SLOTS.keys():
            shader = mat[getattr(c4d, SLOTS[role])]
            if role == "displacement" and not data["options"].get("connectDisplacement", True):
                if shader:
                    return None
            elif not shader or octane_sources(shader) != expected_sources(data, role):
                return None
    for role, handle in data["handles"].items():
        node = nodes.get(handle)
        if node is None:
            return None
        path = node.GetPortValue().GetSystemPath() if graph is not None else node[c4d.IMAGETEXTURE_FILE]
        if Path(str(path)) != Path((data.get("absolute") or data.get("archive") or data["maps"])[role]):
            return None
        if handle in plan and plan[handle][1] != maps[role]:
            return None
        plan[handle] = (node, maps[role])
    return graph, list(plan.values())


def update_images(doc, mat, request):
    import maxon
    data = metadata(mat)
    targets = request["maps"]
    if request.get("archive"):
        directory = tex_dir(doc.GetDocumentPath())
        targets = {role:str(checked_local(directory, name)) for role, name in request["archive"].items()}
    graph, plan = bindings(mat, data, targets)
    for file, revision in request.get("_verified", {}).items():
        if file.is_symlink() or file_revision(file) != revision:
            raise ValueError("resources.changedCopy")
    doc.AddUndo(c4d.UNDOTYPE_CHANGE, mat)
    if graph is not None:
        # UNDOTYPE_CHANGE already snapshots the full material. Separate graph
        # records split multi-material undo in C4D 2027, even with UNDO_MODE.ADD.
        settings = maxon.DataDictionary()
        settings.Set(maxon.nodes.UndoMode, maxon.nodes.UNDO_MODE.NONE)
        with graph.BeginTransaction(settings) as transaction:
            for port, path in plan:
                # GetPortValue still returns the old effective URL until Commit.
                if not port.SetPortValue(maxon.Url(path)):
                    raise RuntimeError("Redshift 未接受贴图路径")
            transaction.Commit()
    else:
        originals = [(shader, shader[c4d.IMAGETEXTURE_FILE]) for shader, _ in plan]
        try:
            for shader, path in plan:
                shader[c4d.IMAGETEXTURE_FILE] = path
                if Path(str(shader[c4d.IMAGETEXTURE_FILE])) != Path(path):
                    raise RuntimeError("Octane 未接受贴图路径")
        except Exception:
            for shader, path in originals:
                shader[c4d.IMAGETEXTURE_FILE] = path
            raise
    record = record_for(request, data["handles"])
    if request.get("archive"):
        record["archive"] = request["archive"]
        record["absolute"] = targets
        if request.get("archiveHashes"):
            record["archiveHashes"] = request["archiveHashes"]
    if data.get("local"):
        record["local"] = True
    if request.get("proxy"):
        record["proxy"] = request["proxy"]
    mat.GetDataInstance().SetString(PLUGIN_ID, json.dumps(record))
    mat.Message(c4d.MSG_UPDATE)

def proxy_hashes(data, root, cache):
    # 1.5.0 stored the output digest only in tex/.SurfaceBridge.
    if data.get("archiveHashes"):
        return data["archiveHashes"]
    directory = Path(root) / "tex"
    index = directory / ".SurfaceBridge"
    if not cache and index.is_dir() and index.resolve() == Path(root).resolve() / "tex" / index.name:
        cache[None] = True
        for entry in index.glob("*.json"):
            try:
                if entry.is_symlink() or entry.stat().st_size > 4096:
                    continue
                item = json.loads(entry.read_text(encoding="utf8"))
                if re.fullmatch("[0-9a-f]{64}", item["sha256"]):
                    cache.setdefault(item["name"], set()).add(item["sha256"])
            except (ValueError, TypeError, KeyError, OSError):
                continue
    hashes = {}
    for role, name in data["archive"].items():
        values = cache.get(name, set())
        if len(values) == 1:
            hashes[role] = next(iter(values))
    return hashes


def inventory(materials, root):
    """Only tagged materials with intact original graph bindings are eligible."""
    rows = []
    seen = {}
    cache = {}
    for mat in materials:
        data = metadata(mat)
        if not data:
            continue
        token = data["token"]
        row = dict(name=material_name(mat), token=token, source=data["source"],
                   maps=data["maps"], archive=data.get("archive"), blocked=False,
                   proxySize=(data.get("proxy") or {}).get("size"), absolute=data.get("absolute"),
                   archiveHashes=data.get("archiveHashes"))
        try:
            if root and data.get("proxy") and data.get("absolute"):
                row["proxyHashes"] = proxy_hashes(data, root, cache)
            row["blocked"] = not bool(bindings(mat, data, data["maps"]))
        except Exception:
            row["blocked"] = True
        if token in seen:
            seen[token]["blocked"] = row["blocked"] = True
        seen[token] = row
        rows.append(row)
    return dict(ok=True, root=root, materials=rows, nativeNames=True, proxyRelink=True)


def prepare_resources(materials, root, request):
    if request.get("root") != root:
        raise ValueError("resources.stale")
    candidates = {}
    for mat in materials:
        data = metadata(mat)
        if data:
            key = data["token"]
            candidates[key] = None if key in candidates else (mat, data)
    prepared = []
    cache, verified = {}, {}
    for change in request["changes"]:
        pair = candidates.pop(change["token"], None)
        if not pair:
            raise ValueError("resources.stale")
        mat, data = pair
        source, maps, archive = change["source"], change["maps"], change["archive"]
        if (not maps or maps.keys() != data["maps"].keys() or source["folder"] != data["source"]["folder"]
                or not bindings(mat, data, maps)):
            raise ValueError("resources.stale")
        if data.get("proxy"):
            if (not root or not data.get("absolute") or not archive or archive != data["archive"]
                    or maps != data["maps"] or source != data["source"] or archive.keys() != maps.keys()
                    or not change.get("relinkProxy")):
                raise ValueError("resources.stale")
            directory = tex_dir(root)
            hashes = proxy_hashes(data, root, cache)
            if hashes != change.get("archiveHashes") or hashes.keys() != maps.keys():
                raise ValueError("resources.stale")
            files = {k:checked_local(directory, name) for k,name in archive.items()}
            verify_archive(files, hashes, verified)
            prepared.append((mat, dict(maps=maps, options=data["options"], source=source,
                engine=data["engine"], archive=archive, archiveHashes=hashes, proxy=data["proxy"])))
            continue
        if change.get("relinkProxy"):
            raise ValueError("resources.stale")
        if archive:
            if not root or archive.keys() != maps.keys() or maps != data["maps"] or source != data["source"]:
                raise ValueError("resources.stale")
            directory = tex_dir(root)
            files = {role:checked_local(directory, name) for role, name in archive.items()}
            hashes = change.get("archiveHashes") or {}
            if hashes and hashes.keys() != maps.keys():
                raise ValueError("resources.stale")
            for role, file in files.items():
                if file.suffix.lower() != Path(maps[role]).suffix.lower() or not file.is_file():
                    raise ValueError("resources.stale")
                # For repairs, also pin the content to the original scene record.
                if data.get("archive"):
                    previous = archive_digest(data["archive"][role], data.get("archiveHashes"), role)
                    if previous != archive_digest(file.name, hashes, role):
                        raise ValueError("resources.changedCopy")
            verify_archive(files, hashes, verified)
        else:
            if data.get("archive"):
                raise ValueError("resources.stale")
            for role, file in maps.items():
                old = Path(data["maps"][role])
                path = Path(file)
                if not path.is_absolute() or not path.is_file() or old.suffix.lower() != path.suffix.lower():
                    raise ValueError("resources.stale")
                if path != old:
                    saved = data["source"]["items"][role]
                    if (old.is_file() or not saved[0] or source["items"][role][0] != saved[0]
                            or saved[1] != path.stat().st_size):
                        raise ValueError("resources.stale")
        prepared.append((mat, dict(maps=maps, options=data["options"], source=source,
                                   engine=data["engine"], archive=archive, archiveHashes=change.get("archiveHashes"))))
    if not prepared:
        raise ValueError("resources.noAction")
    for _, change in prepared:
        if change["archive"]:
            paths = (Path(root) / "tex" / name for name in change["archive"].values())
            change["_verified"] = {file:verified[file][0] for file in paths}
    return prepared


def saved_trials(doc):
    """Only pair a marked texture tag with its own temporary material."""
    candidates = {}
    stack = list(doc.GetObjects())
    while stack:
        obj = stack.pop()
        stack.extend(obj.GetChildren())
        slots = [t for t in obj.GetTags() if t.CheckType(c4d.Ttexture)]
        for tag in slots:
            key = tag.GetDataInstance().GetString(PLUGIN_ID)
            if not re.fullmatch(r"trial:[0-9a-f]{32}", key):
                continue
            mat = tag[c4d.TEXTURETAG_MATERIAL]
            pair = None
            if mat and tag == slots[-1] and not tag[c4d.TEXTURETAG_RESTRICTION]:
                record = trial_record(mat)
                if (record and record["trial"] == key and record["trialSlots"] == len(slots)
                        and mat.GetName() == "[SB Preview] " + record["trialName"]):
                    pair = (tag, mat, record)
            candidates[key] = None if key in candidates else pair
    return {key:pair for key,pair in candidates.items() if pair}


def trial_record(mat):
    try:
        record = json.loads(mat.GetDataInstance().GetString(PLUGIN_ID))
        if isinstance(record, dict) and record.get("trial") and record.get("trialSlots") in (1, 2) and isinstance(record.get("trialName"), str):
            return record
    except (TypeError, ValueError):
        pass
    return None


def finish_trial_material(mat, record, local=False):
    record = dict(record)
    mat.SetName(record.pop("trialName"))
    record.pop("trial")
    record.pop("trialSlots")
    if local and record:
        record["local"] = True
    mat.GetDataInstance().SetString(PLUGIN_ID, json.dumps(record) if record else "")


def recover_trial(doc, request):
    pair = saved_trials(doc).get(request.get("trialId"))
    if not pair:
        raise ValueError("resources.stale")
    tag, mat, record = pair
    if (request.get("object") != tag.GetObject().GetName() or request.get("material") != mat.GetName()):
        raise ValueError("resources.stale")
    c4d.StopAllThreads()
    undo = ImportUndo(doc)
    if not doc.StartUndo():
        raise RuntimeError("无法开始撤销记录")
    try:
        undo.AddUndo(c4d.UNDOTYPE_CHANGE, mat)
        # A node, selection or another object may now reference this material.
        # Keep it as a local copy rather than deleting a potentially shared graph.
        finish_trial_material(mat, record, local=True)
        undo.AddUndo(c4d.UNDOTYPE_DELETEOBJ, tag)
        tag.Remove()
    except Exception:
        doc.EndUndo()
        if undo.recorded:
            doc.DoUndo()
        raise
    else:
        doc.EndUndo()
    c4d.EventAdd()
    return dict(ok=True, changed=1, name=mat.GetName())


def resource_command(doc, request):
    root = doc.GetDocumentPath() or ""
    if request["resourceAction"] == "scan":
        snapshot = inventory(doc.GetMaterials(), root)
        snapshot["savedTrials"] = [dict(trialId=key, object=tag.GetObject().GetName(), material=mat.GetName())
                                   for key,(tag,mat,_) in saved_trials(doc).items()]
        return snapshot
    if request["resourceAction"] == "recover":
        if request.get("root") != root:
            raise ValueError("resources.stale")
        return recover_trial(doc, request)
    prepared = prepare_resources(doc.GetMaterials(), root, request)
    c4d.StopAllThreads()
    with ImportUndo(doc) as undo:
        for mat, change in prepared:
            update_images(undo, mat, change)
    c4d.EventAdd()
    return dict(ok=True, changed=len(prepared))


def record_for(request, handles):
    return dict(source=request["source"], maps=request["maps"], options=request.get("options", {}),
                engine=request["engine"], token=uuid.uuid4().hex, handles=handles)


def active_source(mat):
    data = metadata(mat)
    if not data:
        return None
    return dict(library=data["source"]["library"], folder=data["source"]["folder"],
                name=material_name(mat), token=data["token"], local=bool(data.get("local")),
                edited=not intact_images(mat, data))


def match_material(request, materials, active):
    """Return an action, target material, and optional read-only choice for Eagle."""
    source = request.get("source")
    action = request.get("action", "auto")
    if not source or action == "copy":
        return ("copy" if source else "created"), None, None
    matches = []
    for mat in materials:
        data = metadata(mat)
        if not data or data.get("local") or data["engine"] != request["engine"]:
            continue
        origin = data["source"]
        if any(origin[k] != source[k] for k in ("library", "folder")):
            continue
        # Pre-1.5 imports always connected displacement. Keep both variants
        # independently reusable without rewriting an artist's existing graph.
        if "displacement" in data["maps"] and "displacement" in request["maps"]:
            data["options"].setdefault("connectDisplacement", True)
            if data["options"]["connectDisplacement"] != request.get("options", {}).get("connectDisplacement", False):
                continue
        exact = (origin == source and data["maps"] == request["maps"]
                 and data["options"] == request.get("options", {}))
        matches.append((mat, data, exact))
    explicit = action in ("update", "reuse")
    if explicit:
        matches = [m for m in matches if m[1]["token"] == request.get("expected")]
        if len(matches) != 1:
            return None, None, dict(name=request["name"], reason="stale")
    elif not matches:
        return "created", None, None
    else:
        matches = [m for m in matches if m[2]] or matches
        matches = [m for m in matches if m[0] == active] or matches
    if len(matches) != 1:
        return None, None, dict(name=request["name"], reason="multiple")
    mat, data, exact = matches[0]
    choice = dict(name=material_name(mat), token=data["token"], exact=exact,
                  size=data["source"].get("size", ""), archived=bool(data.get("archive")))
    if explicit and (action == "reuse") != exact:
        choice["reason"] = "stale"
    elif (data["maps"].keys() != request["maps"].keys() or data["options"] != request.get("options", {})
          or any((Path(old).suffix.lower() == ".exr") != (Path(request["maps"][role]).suffix.lower() == ".exr")
                 for role, old in data["maps"].items() if role == "albedo")):
        choice["reason"] = "layout"
    elif not bindings(mat, data, request["maps"]):
        choice["reason"] = "changed"
    elif exact and action in ("auto", "reuse"):
        return "reused", mat, None
    elif not exact and action == "update":
        return "updated", mat, None
    return None, None, choice


def prepare_material(doc, request):
    name = request["name"]
    maps = request["maps"]
    if "displacement" in maps:
        opts = request.get("options", {})
        request = dict(request, options=dict(opts, connectDisplacement=opts.get("connectDisplacement") is True))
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
    nodes, handles = {}, {}
    action, mat, choice = match_material(request, doc.GetMaterials(), current_material(doc))
    if choice:
        return None, False, action, choice, sources, engine
    new = mat is None
    if new and engine == 1036219:
        mat = redshift_material(sources, request.get("options", {}), handles)
    elif new:
        mat = c4d.BaseMaterial(OCTANE_MATERIAL)
        if mat is None:
            raise RuntimeError("当前 C4D 未加载 Octane 材质插件")
        mat[c4d.OCT_MATERIAL_TYPE] = c4d.OCT_MAT_TYPE_UNIVERSAL
        mat[c4d.OCT_MAT_SPECULAR_MAP_FLOAT] = 0.0
        for role, reference in sources.items():
            nodes[role] = texture_node(mat, role, reference, request.get("options", {}).get(role), handles)
        if "ao" in nodes:
            blend = make_shader(mat, 1029516, "Albedo × AO")
            blend[c4d.MULTIPLY_TEXTURE1] = nodes["albedo"]
            blend[c4d.MULTIPLY_TEXTURE2] = nodes.pop("ao")
            nodes["albedo"] = blend
        for role, shader in nodes.items():
            if role == "displacement":
                if not request["options"]["connectDisplacement"]:
                    continue
                displacement = make_shader(mat, 1031901, "Texture Displacement")
                displacement[c4d.DISPLACEMENT_TEXTURE] = shader
                shader = displacement
            slot = getattr(c4d, SLOTS[role])
            mat[slot] = shader
            if mat[slot] != shader:
                raise RuntimeError("Octane 未接受贴图连接：" + role)
    if new:
        mat.SetName(name)
        if request.get("source"):
            mat.GetDataInstance().SetString(PLUGIN_ID, json.dumps(record_for(request, handles)))
        mat.Message(c4d.MSG_UPDATE)
    return mat, new, action, None, sources, engine


class ImportUndo:
    """Track successful records so an empty failure never undoes a prior edit."""
    def __init__(self, doc):
        self.doc = doc
        self.recorded = False

    def __enter__(self):
        if not self.doc.StartUndo():
            raise RuntimeError("无法开始撤销记录，已停止操作")
        return self

    def __exit__(self, exc_type, exc, traceback):
        if not self.doc.EndUndo():
            raise RuntimeError("无法结束撤销记录，请检查工程")
        if exc_type is not None and self.recorded:
            if not self.doc.DoUndo():
                raise RuntimeError("自动撤销失败，请检查工程")
            c4d.EventAdd()
        return False

    def AddUndo(self, kind, obj):
        if not self.doc.AddUndo(kind, obj):
            if kind == c4d.UNDOTYPE_NEWOBJ:
                obj.Remove()
            raise RuntimeError("无法记录撤销，已停止操作")
        self.recorded = True

    def GetDocumentPath(self):
        return self.doc.GetDocumentPath()


def import_material(doc, request):
    mat, new, action, choice, sources, _ = prepare_material(doc, request)
    if choice:
        return {"choice": choice}
    c4d.StopAllThreads()
    target = assignment_target(doc) if request.get("applyTo") else None
    if target and target[0] != request["applyTo"]:
        target = None
    if target:
        _, obj, tag = target
        if tag is None:
            new_tag = c4d.BaseTag(c4d.Ttexture)
            new_tag[c4d.TEXTURETAG_PROJECTION] = c4d.TEXTURETAG_PROJECTION_UVW
    local_skipped = False
    if request.get("source"):
        origin = request["source"]
        for candidate in doc.GetMaterials():
            record = metadata(candidate)
            if (record and record.get("local") and record["engine"] == request["engine"]
                    and all(record["source"].get(k) == origin.get(k) for k in ("library","folder"))):
                local_skipped = True
                break
    tracked = bool(request.get("source") and metadata(mat))
    same = bool(target and tag and tag[c4d.TEXTURETAG_MATERIAL] == mat)
    controller = controller_for(obj) if same else None
    ready = controller and ((TAG_REGISTERED and controller.CheckType(OBJECT_TAG))
                            or (not TAG_REGISTERED and fallback_fields(controller)))
    if action == "reused" and (not target or (same and
            (not tracked or (ready and linked_slot(controller) == tag)))):
        if tracked and not target:
            ASSIGNMENTS.watch(doc, mat)
        return {"name":mat.GetName(), "action":action, "localSkipped":local_skipped, "channels":list(sources), "project":doc.GetDocumentName(),
                "proxySize":((metadata(mat) or {}).get("proxy") or {}).get("size"),
                "archived":bool((metadata(mat) or {}).get("archive")),
                "applied":obj.GetName() if target else None}
    with ImportUndo(doc) as undo:
        if new:
            doc.InsertMaterial(mat)
            undo.AddUndo(c4d.UNDOTYPE_NEWOBJ, mat)
        elif action == "updated":
            update_images(undo, mat, request)
        if target:
            if tag is None:
                new_tag[c4d.TEXTURETAG_MATERIAL] = mat
                obj.InsertTag(new_tag)
                undo.AddUndo(c4d.UNDOTYPE_NEWOBJ, new_tag)
            elif not same:
                undo.AddUndo(c4d.UNDOTYPE_CHANGE, tag)
                tag[c4d.TEXTURETAG_MATERIAL] = mat
            if tracked:
                ensure_controller(undo, obj, tag if tag is not None else new_tag)
    if tracked and not target:
        ASSIGNMENTS.watch(doc, mat)
    c4d.EventAdd()
    return {"name": mat.GetName(), "action": action, "localSkipped":local_skipped, "channels": list(sources),
            "proxySize":((metadata(mat) or {}).get("proxy") or {}).get("size"),
            "archived":bool((metadata(mat) or {}).get("archive")),
            "project": doc.GetDocumentName(), "applied": obj.GetName() if target else None}


def assigned_elsewhere(doc, mat, exclude=None):
    stack = list(doc.GetObjects())
    while stack:
        obj = stack.pop()
        stack.extend(obj.GetChildren())
        if any(tag != exclude and tag.CheckType(c4d.Ttexture) and tag[c4d.TEXTURETAG_MATERIAL] == mat
               for tag in obj.GetTags()):
            return True
    return False


def discard_preview(doc, mat):
    if mat is None or not mat.IsAlive() or mat.GetDocument() != doc:
        return
    if assigned_elsewhere(doc, mat):
        record = trial_record(mat)
        if record:
            finish_trial_material(mat, record, local=True)
        return
    mat.Remove()


class MaterialPreview:
    def __init__(self, doc, request):
        target = assignment_target(doc)
        if not target or not request.get("applyTo") or target[0] != request["applyTo"]:
            raise ValueError("preview.selection")
        _, self.obj, self.base_tag = target
        self.original = self.base_tag[c4d.TEXTURETAG_MATERIAL] if self.base_tag else None
        self.tag = None
        self.key = request["preview"]
        self.engine = request["engine"]
        self.doc = doc
        self.mat = None
        self.comparing = True

    def intact(self):
        if not self.obj.IsAlive() or self.obj.GetDocument() != self.doc:
            return False
        if self.original is not None and (not self.original.IsAlive() or self.original.GetDocument() != self.doc):
            return False
        tags = [tag for tag in self.obj.GetTags() if tag.CheckType(c4d.Ttexture)]
        if self.base_tag is not None:
            if (not tags or tags.pop(0) != self.base_tag or self.base_tag[c4d.TEXTURETAG_RESTRICTION]
                    or self.base_tag[c4d.TEXTURETAG_MATERIAL] != self.original):
                return False
        if self.comparing:
            return not tags
        return (len(tags) == 1 and tags[0] == self.tag and not self.tag[c4d.TEXTURETAG_RESTRICTION]
                and self.tag[c4d.TEXTURETAG_MATERIAL] == self.mat)

    def original_view(self):
        if self.comparing:
            return
        self.tag.Remove()
        self.tag = None
        self.comparing = True

    def show(self, mat):
        if self.tag is None:
            # Preserve the original tag even if the user saves mid-preview.
            if self.base_tag is None:
                self.tag = c4d.BaseTag(c4d.Ttexture)
                self.tag[c4d.TEXTURETAG_PROJECTION] = c4d.TEXTURETAG_PROJECTION_UVW
            else:
                self.tag = self.base_tag.GetClone()
            self.obj.InsertTag(self.tag, self.base_tag)
        self.tag.GetDataInstance().SetString(PLUGIN_ID, trial_record(mat)["trial"])
        self.tag[c4d.TEXTURETAG_MATERIAL] = mat
        self.comparing = False

    def cancel(self):
        if not self.doc.IsAlive():
            return False
        c4d.StopAllThreads()
        valid = self.intact()
        if valid or (self.tag is not None and self.tag.IsAlive() and self.tag.GetObject() == self.obj
                     and self.tag[c4d.TEXTURETAG_MATERIAL] == self.mat):
            self.original_view()
        discard_preview(self.doc, self.mat)
        c4d.EventAdd()
        return valid

    def step(self, request):
        action = request["step"]
        if request["preview"] != self.key or not self.intact():
            raise ValueError("preview.changed")
        doc = self.doc
        c4d.StopAllThreads()
        if action in ("begin", "show"):
            # Build a fresh graph before touching the previous candidate.
            mat, _, _, _, _, _ = prepare_material(doc, dict(request, action="copy"))
            key = "trial:" + uuid.uuid4().hex
            record = dict(metadata(mat) or {}, trial=key, trialName=request["name"],
                          trialSlots=2 if self.base_tag is not None else 1)
            mat.GetDataInstance().SetString(PLUGIN_ID, json.dumps(record))
            mat.SetName("[SB Preview] " + request["name"])
            doc.InsertMaterial(mat)
            try:
                self.show(mat)
            except Exception:
                mat.Remove()
                raise
            discard_preview(doc, self.mat)
            self.mat = mat
        elif action == "original":
            self.original_view()
        elif action == "resume":
            self.show(self.mat)
        elif action == "keep" and not self.comparing:
            shared = assigned_elsewhere(doc, self.mat, self.tag)
            record = trial_record(self.mat)
            if not record:
                raise ValueError("preview.changed")
            if not doc.StartUndo():
                raise RuntimeError("无法开始撤销记录")
            undo = ImportUndo(doc)
            try:
                if shared:
                    # The other slots predate Keep. Undo must restore a usable local
                    # material, never delete it or resurrect a transient preview.
                    finish_trial_material(self.mat, record, local=True)
                    undo.AddUndo(c4d.UNDOTYPE_CHANGE, self.mat)
                else:
                    undo.AddUndo(c4d.UNDOTYPE_NEWOBJ, self.mat)
                if self.base_tag is None:
                    undo.AddUndo(c4d.UNDOTYPE_NEWOBJ, self.tag)
                    self.tag.GetDataInstance().SetString(PLUGIN_ID, "")
                else:
                    self.tag.Remove()
                    undo.AddUndo(c4d.UNDOTYPE_CHANGE, self.base_tag)
                    self.base_tag[c4d.TEXTURETAG_MATERIAL] = self.mat
                finish_trial_material(self.mat, record)
                if metadata(self.mat):
                    ensure_controller(undo, self.obj, self.base_tag or self.tag)
            except Exception:
                doc.EndUndo()
                if undo.recorded:
                    doc.DoUndo()
                if self.tag is not None and self.tag.IsAlive() and self.tag.GetObject() == self.obj:
                    self.tag.Remove()
                c4d.EventAdd()
                raise ValueError("preview.keepFailed")
            else:
                doc.EndUndo()
        else:
            raise ValueError("preview.changed")
        c4d.EventAdd()
        return {"name": self.mat.GetName(), "applied": self.obj.GetName(), "original": self.comparing}


def preview_alive(directory, key):
    if not isinstance(key, str) or len(key) != 32 or any(ch not in "0123456789abcdef" for ch in key):
        return False
    try:
        return time.time() - (directory / (key + ".preview")).stat().st_mtime < 20
    except OSError:
        return False


# Project texture variants. This section uses plain paths and dictionaries only.
# No C4D document or node is accessed from a worker thread.
PROXY_SIZES = (1, 2, 4, 6)
ARCHIVE_NAME = re.compile(r"sb_([a-f0-9]{64})\.(?:png|jpe?g|exr|tiff?|bmp|tga)")


def eagle_folder_url(source, image=False):
    import urllib.request
    folder = source.get("folder")
    if not isinstance(folder, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", folder):
        raise ValueError("来源目录 ID 无效")
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open("http://127.0.0.1:41595/api/library/info", timeout=3) as response:
            info = json.load(response)["data"]
        library = os.path.normpath(info["library"]["path"]).rstrip("\\/").lower()
        folders = list(info["folders"])
    except Exception as error:
        raise RuntimeError("无法读取 Eagle，请打开 Eagle 并检查本机 API") from error
    if hashlib.sha256(library.encode("utf8")).hexdigest() != source.get("library"):
        raise ValueError("请先在 Eagle 打开导入时的素材库")
    while folders:
        entry = folders.pop()
        if entry["id"] == folder:
            if image:
                items = source.get("items") or {}
                candidates = [entry.get("coverId")]
                for role in dict.fromkeys(["albedo", *items]):
                    saved = items.get(role)
                    if isinstance(saved, (tuple, list)) and saved:
                        candidates.append(saved[0])
                checked = set()
                for item in candidates:
                    if not isinstance(item, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", item) or item in checked:
                        continue
                    checked.add(item)
                    try:
                        with opener.open("http://127.0.0.1:41595/api/item/info?id=" + item, timeout=2) as response:
                            row = json.load(response)["data"]
                    except (OSError, KeyError, ValueError, TypeError):
                        continue
                    if isinstance(row, dict) and row.get("id") == item and not row.get("isDeleted"):
                        return "eagle://item/" + item
            return "eagle://folder/" + folder
        folders.extend(entry.get("children", ()))
    raise ValueError("原文件夹不存在或已移除")


def oiio_binary():
    # Use an explicit executable or a trusted installation, never the project directory.
    explicit = os.environ.get("SURFACE_BRIDGE_OIIOTOOL")
    if explicit:
        exe = Path(explicit)
        if exe.is_absolute() and exe.name.lower() == "oiiotool.exe" and exe.is_file():
            return exe
        raise ValueError("请检查 SURFACE_BRIDGE_OIIOTOOL 指向的 oiiotool.exe")
    programs = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
    for pattern in ("OpenImageIO*/bin/oiiotool.exe", "Autodesk/3ds Max 20*/oiiotool.exe",
                    "Autodesk/Arnold/maya20*/bin/oiiotool.exe"):
        for exe in sorted(programs.glob(pattern), reverse=True):
            if exe.is_file():
                return exe
    raise RuntimeError("未找到 OpenImageIO。请将 SURFACE_BRIDGE_OIIOTOOL 设为 oiiotool.exe 的完整路径。")


def oiio(tool, *args):
    import subprocess
    proc = subprocess.run([str(tool), "--wildcardoff", "--evaloff", "--threads", "4",
                           "--no-autopremult", "--nosoftwareattrib", *map(str, args)],
                          cwd=str(tool.parent), capture_output=True, timeout=300,
                          creationflags=subprocess.CREATE_NO_WINDOW)
    if proc.returncode:
        raise RuntimeError("贴图转换失败 " + proc.stderr.decode("utf8", "replace")[:240])
    return proc.stdout


def image_spec(tool, file):
    import xml.etree.ElementTree as ET
    raw = oiio(tool, "-a", "--info:format=xml:verbose=1", file)
    if raw.count(b"<ImageSpec ") != 1:
        raise ValueError("不支持多层或多图贴图 " + file.name)
    node = ET.fromstring(raw)
    width, height = int(node.findtext("width")), int(node.findtext("height"))
    fmt = node.findtext("format")
    channels = tuple(c.text for c in node.findall("channelnames/channelname"))
    if (not 1 <= len(channels) <= 4 or fmt not in ("uint8", "uint16", "half", "float")
            or node.findtext("deep") != "0" or node.findtext("depth") != "1"
            or node.findtext("x") != "0" or node.findtext("y") != "0"
            or node.findtext("full_width") != str(width) or node.findtext("full_height") != str(height)
            or node.find("channelformats/channeltype") is not None):
        raise ValueError("需要普通单层贴图 " + file.name)
    return width, height, fmt, channels


def file_hash(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def tex_dir(root):
    directory = Path(root) / "tex"
    directory.mkdir(exist_ok=True)
    if directory.resolve() != Path(root).resolve() / "tex":
        raise ValueError("工程 tex 目录不能为链接")
    return directory


def checked_local(directory, name):
    if (not isinstance(name, str) or not name or Path(name).name != name or ":" in name
            or Path(name).suffix.lower() not in EXTENSIONS):
        raise ValueError("无效的工程贴图名")
    file = directory / name
    if file.is_symlink() or file.resolve().parent != directory.resolve():
        raise ValueError("工程贴图不能为链接")
    return file


def make_variant(tool, directory, src, digest, size, spec, stem):
    import tempfile
    import shutil
    width, height, fmt, channels = spec
    longest = max(width, height)
    scale = min(1, size * 1024 / longest)
    w, h = max(1, round(width * scale)), max(1, round(height * scale))
    suffix = src.suffix.lower()
    if scale < 1 and suffix in (".jpg", ".jpeg", ".bmp", ".tga"):
        suffix = ".png"
    # Keep fingerprints out of filenames visible in shaders. An unrelated or
    # older file with the same basename is never repurposed or overwritten.
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", stem).rstrip(" .")
    stem = stem[:max(16, min(180, 238 - len(str(directory))))] or "Texture"
    index = directory / ".SurfaceBridge"
    index.mkdir(exist_ok=True)
    if index.resolve() != directory.resolve() / index.name:
        raise ValueError("缓存目录不能为链接")
    key = hashlib.sha256(f"v2:{stem}:{digest}:{size}:{suffix}".encode()).hexdigest()
    cache = index / (key + ".json")
    if cache.is_symlink():
        raise ValueError("缓存索引不能为链接")
    if cache.is_file():
        if cache.stat().st_size > 4096:
            raise ValueError("缓存索引无效")
        entry = json.loads(cache.read_text(encoding="utf8"))
        name = entry["name"]
        hit = checked_local(directory, name)
        if not name.startswith(stem) or not name.endswith(f"_{size}K{suffix}"):
            raise ValueError("缓存索引与原图不符")
        if hit.is_file():
            if file_hash(hit) != entry["sha256"] or image_spec(tool, hit) != (w, h, fmt, channels):
                raise ValueError("副本已被手动修改，未覆盖 " + name)
            return name, longest, True, entry["sha256"]
    with tempfile.TemporaryDirectory(prefix="sb_build_", dir=directory) as tmp:
        staged = Path(tmp) / ("texture" + suffix)
        if scale == 1:
            shutil.copyfile(src, staged)
        else:
            oiio(tool, src, "--resize:filter=triangle:edgeclamp=1", f"{w}x{h}", "-d", fmt, "-o", staged)
            if image_spec(tool, staged) != (w, h, fmt, channels):
                raise ValueError("尺寸、通道或位深发生异常 " + src.name)
        output_hash = file_hash(staged)
        for i in range(1, 10000):
            extra = "" if i == 1 else f"_{i:02d}"
            name = f"{stem}{extra}_{size}K{suffix}"
            output = checked_local(directory, name)
            if output.exists():
                if output.is_file() and file_hash(output) == output_hash:
                    break
                continue
            try:
                staged.rename(output)  # Windows refuses an occupied path.
                break
            except FileExistsError:
                continue
        else:
            raise ValueError("同名贴图过多，请检查 tex 目录")
        pending = Path(tmp) / "index.json"
        pending.write_text(json.dumps(dict(name=name, sha256=output_hash)), encoding="utf8")
        pending.replace(cache)
        return name, longest, False, output_hash


def archive_digest(name, hashes, role):
    legacy = ARCHIVE_NAME.fullmatch(name)
    digest = (hashes or {}).get(role) or (legacy.group(1) if legacy else None)
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("resources.stale")
    return digest


def file_revision(file):
    stat = file.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns


def verify_archive(files, hashes, verified=None):
    # Hash each distinct file once per operation. Recheck revisions at mutation time.
    batch = verified is not None
    if not batch:
        verified = {}
    digests = {}
    for role, file in files.items():
        expected = archive_digest(file.name, hashes, role)
        if file not in verified:
            revision = file_revision(file)
            verified[file] = (revision, file_hash(file))
        revision, digest = verified[file]
        if revision != file_revision(file) or digest != expected:
            raise ValueError("resources.changedCopy" if batch else "工程贴图已被改动，请先检查贴图")
        digests[file] = digest
    return digests


def variant_plan(root, data, size, progress=lambda message: None):
    if not root or not Path(root).is_absolute() or not Path(root).is_dir():
        raise ValueError("请先保存 C4D 工程，再切换分辨率")
    if size not in (0, *PROXY_SIZES):
        raise ValueError("无效的分辨率")
    base = data["proxy"].get("base") if data.get("proxy") else data.get("archive")
    hashes = data["proxy"].get("baseHashes") if data.get("proxy") else data.get("archiveHashes")
    if base and base.keys() != data["maps"].keys():
        raise ValueError("归档记录不完整")
    directory = tex_dir(root) if size or base else None
    source = {}
    for role, path in data["maps"].items():
        file = checked_local(directory, base[role]) if base else Path(path)
        if not file.is_absolute() or file.suffix.lower() not in EXTENSIONS or not file.is_file():
            raise ValueError("找不到原始贴图 " + str(file))
        source[role] = file
    request = dict(maps=data["maps"], source=data["source"], options=data["options"],
                   engine=data["engine"], archive=base, archiveHashes=hashes)
    if not size:
        if base:
            verify_archive(source, hashes)
        return request, "已恢复归档原图" if base else "已恢复 Eagle 原图"
    tool = oiio_binary()
    results, revisions = {}, {}
    files = list(dict.fromkeys(source.values()))
    specs = {file:image_spec(tool, file) for file in files}
    if max(max(spec[:2]) for spec in specs.values()) <= size * 1024:
        raise ValueError("原图已小于或等于目标尺寸。请选更小的尺寸或恢复原图。")
    for n, file in enumerate(files, 1):
        progress(f"正在生成 {size}K  ·  {n} / {len(files)}")
        revisions[file] = (file.stat().st_size, file.stat().st_mtime_ns)
        if not base:
            results[file] = file_hash(file)
    if base:
        results = verify_archive(source, hashes)
    if any((f.stat().st_size, f.stat().st_mtime_ns) != rev for f, rev in revisions.items()):
        raise ValueError("原图已变化，请重新生成")
    outputs = {}
    for role, file in source.items():
        stem = Path(data["maps"][role]).stem
        key = (file, stem)
        if key not in outputs:
            progress(f"正在转换 {size}K  ·  {stem}")
            outputs[key] = make_variant(tool, directory, file, results[file], size, specs[file], stem)
    if any((f.stat().st_size, f.stat().st_mtime_ns) != rev for f, rev in revisions.items()):
        raise ValueError("原图已变化，请重新生成")
    request["archive"] = {role:outputs[file, Path(data["maps"][role]).stem][0] for role, file in source.items()}
    request["archiveHashes"] = {role:outputs[file, Path(data["maps"][role]).stem][3] for role, file in source.items()}
    request["proxy"] = dict(size=size, base=base, baseHashes=hashes)
    hits = sum(result[2] for result in outputs.values())
    return request, f"已切换 {size}K  ·  {len(outputs)} 张贴图，复用 {hits} 张  ·  请保存工程"


def apply_variant(doc, mat, token, root, request):
    data = metadata(mat)
    if (not data or data["token"] != token or doc.GetDocumentPath() != root or
            not bindings(mat, data, request["maps"])):
        raise ValueError("工程或材质节点已变化，请重试")
    if request.get("archive"):
        directory = tex_dir(root)
        files = {role:checked_local(directory, name) for role, name in request["archive"].items()}
    else:
        files = {role:Path(path) for role, path in request["maps"].items()}
    if not all(file.is_file() for file in files.values()):
        raise ValueError("贴图已被移走，请重试")
    if request.get("archive"):
        revisions = {file:file_revision(file) for file in set(files.values())}
        verify_archive(files, request.get("archiveHashes"))
        request = dict(request, _verified=revisions)
    c4d.StopAllThreads()
    with ImportUndo(doc) as undo:
        update_images(undo, mat, request)
    c4d.EventAdd()


# Only for the local test build. Replace with assigned Maxon IDs before public release.
PANEL_ID = 1000009
FIND_ID = 1000010
RECEIVER_VERSION = "1.5.2"
SAVE_PROJECT = 12098


def project_saved(doc):
    return bool(doc and doc.GetDocumentPath() and doc.GetDocumentName())


def smaller_sizes(label):
    """The import stores either a long edge in pixels or its K equivalent."""
    match = re.fullmatch(r"(\d+)\s*(K|px)", str(label).strip(), re.I)
    if not match:
        return PROXY_SIZES
    pixels = int(match[1]) * (1024 if match[2].lower() == "k" else 1)
    return tuple(k for k in PROXY_SIZES if k * 1024 < pixels)


# The link points to the texture tag, so reordering
# assignments does not silently change the selected material or face selection.
OBJECT_COMMAND = 1000008
OBJECT_MARK = "SurfaceBridgeSlot:"
OBJECT_TAG = 1000011
SLOT_LINK = 9100
SLOT_PICKER = 9101
MATERIAL_PICKER = 9102
FOLLOW = 9103
LOCATE, ISOLATE, LOCAL, RESTORE = 9110, 9111, 9112, 9113
RESIZE = {9120 + size:size for size in PROXY_SIZES}
FOLDER = 9114
TAG_ACTIONS = (LOCATE, FOLDER, ISOLATE, LOCAL, RESTORE, *RESIZE)
TAG_REGISTERED = False
TAG_ERROR = ""


def link_field(tag):
    if TAG_REGISTERED and tag and tag.CheckType(OBJECT_TAG):
        return SLOT_LINK
    if not tag or not tag.CheckType(c4d.Tuserdata):
        return None
    marker = tag.GetDataInstance().GetString(PLUGIN_ID)
    if not marker.startswith(OBJECT_MARK):
        return None
    for desc, container in tag.GetUserDataContainer():
        if str(desc[1].id) == marker[len(OBJECT_MARK):] and desc[1].dtype == c4d.DTYPE_BASELISTLINK:
            return desc
    return None


def object_slots(obj):
    return [tag for tag in obj.GetTags() if tag.CheckType(c4d.Ttexture)]


def slot_name(index, slot):
    mat = slot[c4d.TEXTURETAG_MATERIAL]
    name = mat.GetName() if mat else "未指定材质"
    group = slot[c4d.TEXTURETAG_RESTRICTION] or "整个物体"
    return f"{index:02d}   {name}   ·   {group}"


def linked_slot(tag):
    field = link_field(tag)
    if not field:
        return None
    if field == SLOT_LINK:
        bc = tag.GetDataInstance()
        if not tag.GetDocument() or not tag.GetObject():
            return None
        slot = bc.GetLink(SLOT_LINK, tag.GetDocument())
        # Tags added through C4D's Tags menu have no stored choice yet.
        if not slot and not bc.GetType(SLOT_LINK):
            slots = object_slots(tag.GetObject())
            return slots[0] if len(slots) == 1 else None
    else:
        slot = tag[field]
    if slot and slot.CheckType(c4d.Ttexture) and slot.GetObject() == tag.GetObject():
        return slot
    return None


def store_slot(tag, slot):
    if tag.CheckType(OBJECT_TAG):
        tag.GetDataInstance().SetLink(SLOT_LINK, slot)
        tag.SetDirty(c4d.DIRTYFLAGS_DESCRIPTION | c4d.DIRTYFLAGS_DATA)
    else:
        tag[link_field(tag)] = slot


def object_context(doc):
    active = doc.GetActiveTags() if doc else []
    if len(active) != 1:
        return None, None
    tag = active[0]
    if not link_field(tag):
        return None, None
    return tag, linked_slot(tag)


# A standard user-data tag keeps the two core actions available if a host
# cannot register the custom type. These menus always return to idle.
FALLBACK_MARK = "SurfaceBridgeInline:1"


def fallback_fields(tag):
    if (not tag or not tag.CheckType(c4d.Tuserdata)
            or tag.GetDataInstance().GetString(OBJECT_COMMAND) != FALLBACK_MARK):
        return None
    fields = [key for key, _ in tag.GetUserDataContainer()]
    return fields if len(fields) >= 4 else None


def fallback_tag():
    tag = c4d.BaseTag(c4d.Tuserdata)
    link = c4d.GetCustomDataTypeDefault(c4d.DTYPE_BASELISTLINK)
    link[c4d.DESC_NAME] = "目标材质标签"
    link[c4d.DESC_CUSTOMGUI] = c4d.CUSTOMGUI_LINKBOX
    link[c4d.DESC_ANIMATE] = c4d.DESC_ANIMATE_OFF
    accept = c4d.BaseContainer()
    accept.SetString(c4d.Ttexture, "")
    link[c4d.DESC_ACCEPT] = accept
    key = tag.AddUserData(link)
    tag.GetDataInstance().SetString(PLUGIN_ID, OBJECT_MARK + str(key[1].id))
    tag.GetDataInstance().SetString(OBJECT_COMMAND, FALLBACK_MARK)
    for name in ("分辨率", "定位 Eagle", "材质槽"):
        bc = c4d.GetCustomDataTypeDefault(c4d.DTYPE_LONG)
        bc[c4d.DESC_NAME] = name
        bc[c4d.DESC_ANIMATE] = c4d.DESC_ANIMATE_OFF
        bc[c4d.DESC_CUSTOMGUI] = c4d.CUSTOMGUI_CYCLE
        tag[tag.AddUserData(bc)] = 0
    return tag


def refresh_fallback(doc, tag, slot, previous):
    fields = fallback_fields(tag)
    if not fields:
        return None
    view = tag_view(tag)
    state = tag, slot, view
    labels, index, title, info, _, buttons, status = view[:7]
    choices = [(title, [(k, f"{size}K") for k, size in RESIZE.items() if k in buttons]
                + ([(RESTORE, "恢复原图")] if RESTORE in buttons else [])),
               (status or info or "选择操作", [(LOCATE, "定位 Eagle 图片"), (FOLDER, "打开材质文件夹")]
                if LOCATE in buttons else []),
               (labels[index - 1] if index else "请选择材质槽", list(enumerate(labels, 1)))]
    changed = previous != state
    for pos, (field, (idle, options)) in enumerate(zip(fields[1:4], choices)):
        value = tag[field]
        if value:
            tag[field] = 0
            # A restored document or a different slot must never replay a command.
            if not changed and value in dict(options) and not TOOLS.job and not TOOLS.previewing:
                if pos == 2:
                    select_slot(doc, tag, object_slots(tag.GetObject())[value - 1])
                elif slot:
                    mat, data = selected_bridge_material(doc)
                    if data:
                        run_tag_command(doc, (tag, slot, mat, data["token"], value))
                return None
        if changed:
            desc = dict((key[1].id, bc) for key, bc in tag.GetUserDataContainer())[field[1].id]
            cycle = c4d.BaseContainer()
            cycle.SetString(0, idle)
            for key, text in options:
                cycle.SetString(key, text)
            if list(desc[c4d.DESC_CYCLE] or []) != list(cycle):
                desc[c4d.DESC_CYCLE] = cycle
                tag.SetUserDataContainer(field, desc)
    if changed:
        tag.SetDirty(c4d.DIRTYFLAGS_DESCRIPTION)
        c4d.EventAdd()
    return state



def controller_for(obj):
    native = obj.GetTag(OBJECT_TAG) if TAG_REGISTERED else None
    if native:
        return native
    candidates = [t for t in obj.GetTags() if link_field(t)]
    return next((t for t in candidates if fallback_fields(t)), candidates[0] if candidates else None)


def ensure_controller(doc, obj, slot):
    """Use the caller's undo group. Never select a tag during an import."""
    old = controller_for(obj)
    if old and ((TAG_REGISTERED and old.CheckType(OBJECT_TAG)) or
                (not TAG_REGISTERED and fallback_fields(old))):
        if slot and linked_slot(old) != slot:
            doc.AddUndo(c4d.UNDOTYPE_CHANGE, old)
            store_slot(old, slot)
        return old
    previous = linked_slot(old) if old else None
    slots = object_slots(obj)
    target = slot or previous or (slots[0] if len(slots) == 1 else None)
    if TAG_REGISTERED:
        tag = c4d.BaseTag(OBJECT_TAG)
    else:
        tag = fallback_tag()
    tag.SetName("Surface Bridge")
    obj.InsertTag(tag, obj.GetLastTag())
    doc.AddUndo(c4d.UNDOTYPE_NEWOBJ, tag)
    if target:
        store_slot(tag, target)
    if old and old.GetName() == "Surface Bridge" and len(old.GetUserDataContainer()) == (4 if fallback_fields(old) else 1):
        doc.AddUndo(c4d.UNDOTYPE_DELETEOBJ, old)
        old.Remove()
    return tag


def attach_object_tag(doc, obj):
    doc.StartUndo()
    try:
        tag = ensure_controller(doc, obj, None)
        doc.SetActiveTag(tag, c4d.SELECTION_NEW)
    finally:
        doc.EndUndo()
    c4d.EventAdd()
    return tag


def assigned_slots(doc, mat):
    assignments = mat[c4d.ID_MATERIALASSIGNMENTS]
    if not assignments:
        return []
    result = []
    for i in range(assignments.GetObjectCount()):
        tag = assignments.ObjectFromIndex(doc, i)
        if (tag and tag.CheckType(c4d.Ttexture) and tag.GetObject()
                and tag[c4d.TEXTURETAG_MATERIAL] == mat):
            result.append(tag)
    return result


class PendingAssignments:
    """Watch only imports made this session, until their first new assignment."""
    def __init__(self):
        self.waiting = []

    def watch(self, doc, mat):
        self.waiting = [(m, before) for m, before in self.waiting if m.IsAlive() and m != mat]
        self.waiting.append((mat, assigned_slots(doc, mat)))

    def poll(self, doc):
        if not self.waiting or not doc or TOOLS.previewing or TOOLS.job:
            return
        waiting, batch = [], []
        for mat, before in self.waiting:
            if not mat.IsAlive() or not mat.GetDocument():
                continue
            if mat.GetDocument() != doc:
                waiting.append((mat, before))
                continue
            if not metadata(mat):
                continue
            current = assigned_slots(doc, mat)
            added = [s for s in current if s not in before]
            if not added:
                waiting.append((mat, current))
                continue
            for slot in added:
                obj = slot.GetObject()
                if obj.GetDocument() == doc and not any(o == obj for o, _ in batch):
                    batch.append((obj, slot))
        self.waiting = waiting
        if not batch:
            return
        c4d.StopAllThreads()
        doc.StartUndo()
        try:
            for obj, slot in batch:
                ensure_controller(doc, obj, slot)
        finally:
            doc.EndUndo()
        c4d.EventAdd()


ASSIGNMENTS = PendingAssignments()


def select_slot(doc, tag, slot):
    field = link_field(tag)
    if not field or slot not in object_slots(tag.GetObject()) or tag.GetDocument() != doc:
        raise ValueError("物体的材质标签已变化，请重新选择")
    if linked_slot(tag) == slot:
        return
    doc.StartUndo()
    try:
        doc.AddUndo(c4d.UNDOTYPE_CHANGE, tag)
        store_slot(tag, slot)
    finally:
        doc.EndUndo()
    c4d.EventAdd()


def save_local_state(mat, data, enabled):
    record = dict(data, local=enabled, token=uuid.uuid4().hex)
    mat.GetDataInstance().SetString(PLUGIN_ID, json.dumps(record))
    mat.Message(c4d.MSG_UPDATE)


def local_version(doc, mat, slot=None):
    data = metadata(mat)
    if not data or mat.GetDocument() != doc:
        raise ValueError("请先选择已关联材质")
    if slot is not None:
        if object_context(doc)[1] != slot or slot[c4d.TEXTURETAG_MATERIAL] != mat:
            raise ValueError("材质槽已变化，请重新选择")
        clone = mat.GetClone()
        if not clone:
            raise RuntimeError("无法复制材质")
        clone.SetName(mat.GetName() + " · " + slot.GetObject().GetName())
        save_local_state(clone, data, True)
    doc.StartUndo()
    try:
        if slot is None:
            doc.AddUndo(c4d.UNDOTYPE_CHANGE, mat)
            save_local_state(mat, data, not data.get("local"))
        else:
            doc.InsertMaterial(clone)
            doc.AddUndo(c4d.UNDOTYPE_NEWOBJ, clone)
            doc.AddUndo(c4d.UNDOTYPE_CHANGE, slot)
            slot[c4d.TEXTURETAG_MATERIAL] = clone
    finally:
        doc.EndUndo()
    c4d.EventAdd()


def intact_images(mat, data):
    try:
        return bool(bindings(mat, data, data["maps"]))
    except Exception:
        return False


def selected_bridge_material(doc):
    if doc and len(doc.GetActiveTags()) > 1:
        return None, None
    tag, slot = object_context(doc)
    if tag:
        mat = slot[c4d.TEXTURETAG_MATERIAL] if slot else None
    else:
        selected = doc.GetActiveMaterials() if doc else []
        mat = selected[0] if len(selected) == 1 else None
    if not mat or mat.GetName().startswith("[SB Preview] "):
        return None, None
    return mat, metadata(mat)


class MaterialTools:
    def __init__(self):
        self.job = None
        self.previewing = False
        self.status = ""
        self.panel = None
        self.pending = None
        self.result_tag = None
        self.follow_tag = None
        self.follow_target = None

    def begin(self, doc, size=None, automatic=False, image=False):
        if self.previewing:
            self.status = "请先结束连续试材"
            return
        if self.job:
            self.status = "上一项操作尚未完成"
            return
        mat, data = selected_bridge_material(doc)
        if not data:
            self.status = "请在材质管理器中单选一个由 Surface Bridge 关联的材质球"
            return
        root = doc.GetDocumentPath()
        if size is not None and not project_saved(doc):
            self.status = "请先保存工程，再切换贴图分辨率"
            return
        if size is not None and not intact_images(mat, data):
            self.status = "贴图节点已被修改，已停止"
            return
        job = dict(doc=doc, mat=mat, token=data["token"], root=root, size=size, context=object_context(doc),
                   automatic=automatic, progress="正在定位 Eagle…" if size is None else "正在检查贴图…")

        def work():
            try:
                if size is None:
                    job["result"] = eagle_folder_url(data["source"], image)
                else:
                    job["result"] = variant_plan(root, data, size, lambda msg: job.update(progress=msg))
            except Exception as error:
                job["error"] = str(error)
            finally:
                job["done"] = True

        import threading
        self.status = ""
        self.job = job
        threading.Thread(target=work, name="SurfaceBridgeFiles", daemon=True).start()

    def poll(self, doc, preview):
        self.previewing = bool(preview)
        job = self.job
        if not job:
            return
        mat, data = selected_bridge_material(doc)
        if (preview or doc != job["doc"] or object_context(doc) != job["context"]
                or mat != job["mat"] or not data or data["token"] != job["token"]
                or doc.GetDocumentPath() != job["root"]):
            job["cancelled"] = True
        if not job.get("done"):
            return
        self.job = None
        try:
            if job.get("cancelled"):
                raise ValueError("材质或工程已切换，未执行操作")
            if job.get("error"):
                raise ValueError(job["error"])
            if job["size"] is None:
                os.startfile(job["result"])
                self.status = ("已打开 Eagle 图片 " if job["result"].startswith("eagle://item/")
                               else "已打开 Eagle 文件夹 ") + mat.GetName()
            else:
                request, message = job["result"]
                apply_variant(doc, mat, job["token"], job["root"], request)
                self.status = message
        except Exception as error:
            self.status = {"resources.changedCopy":"工程贴图已被改动，请先检查贴图",
                           "resources.stale":"归档记录不完整，请先检查贴图"}.get(str(error), str(error))
            if not job["automatic"] and not job["context"][0] and not (self.panel and self.panel.IsOpen()):
                c4d.gui.MessageDialog(self.status)


TOOLS = MaterialTools()


def scene_materials(tag):
    doc = tag.GetDocument()
    return [m for m in doc.GetMaterials() if not m.GetName().startswith("[SB Preview] ")] if doc else []


def slot_details(tag):
    slots = object_slots(tag.GetObject()) if tag.GetObject() else []
    slot = linked_slot(tag) if slots else None
    mat = slot[c4d.TEXTURETAG_MATERIAL] if slot else None
    data = metadata(mat) if mat and not mat.GetName().startswith("[SB Preview] ") else None
    return slots, slot, mat, data


def tag_view(tag):
    """Read-only snapshot. Never write transient status into the scene."""
    slots, slot, mat, data = slot_details(tag)
    labels = tuple(slot_name(i, t) for i, t in enumerate(slots, 1))
    active = bool(tag.GetDocument() and object_context(tag.GetDocument())[0] == tag)
    current = slots.index(slot) + 1 if slot else 0
    title = "请选择材质槽" if slots else "请给物体分配材质"
    info = ""
    buttons = set()
    local = False
    busy = TOOLS.previewing or TOOLS.job is not None
    if active and not busy and slots:
        buttons.add(SLOT_PICKER)
    if slot:
        title = "材质未关联 Surface Bridge" if mat else "此槽未指定材质"
        if active and not busy:
            buttons.add(MATERIAL_PICKER)
    if data:
        local = bool(data.get("local"))
        size = data["source"].get("size", "")
        proxy = (data.get("proxy") or {}).get("size")
        origin = f"{proxy}K 工程副本" if proxy else ("归档原图" if data.get("archive") else "Eagle 原图")
        title = f"原图 {size or '未标注'}   ·   当前 {origin}"
        intact = intact_images(mat, data)
        if active and not busy:
            buttons.update((ISOLATE, LOCAL, LOCATE, FOLDER, FOLLOW))
            if intact:
                buttons.update(key for key, k in RESIZE.items() if k in smaller_sizes(size))
                if proxy:
                    buttons.add(RESTORE)
        if local:
            title += "   ·   本地版本"
        if not intact:
            info = "贴图路径或节点已改变 · 已暂停换图，仍可定位"
        elif not project_saved(tag.GetDocument()):
            info = "选择分辨率后请先保存工程"
        elif local:
            info = "本地版本 · 重复导入时跳过此材质"
        else:
            info = "切换影响共用该材质的所有槽位"
    if not active:
        info = "请在对象管理器中单选此标签"
    elif TOOLS.previewing:
        info = "请先结束连续试材"
    status = ""
    if active and TOOLS.job and TOOLS.job["context"] == (tag, slot):
        status = TOOLS.job["progress"]
    elif active and TOOLS.result_tag == (tag, slot, mat):
        status = TOOLS.status
    materials = scene_materials(tag) if slot else []
    names = tuple(f"{i:02d}   {m.GetName()}" for i, m in enumerate(materials, 1))
    selected = materials.index(mat) + 1 if mat in materials else 0
    return labels, current, title, info, local, buttons, status, names, selected


def tag_description(description, view):
    if not description.LoadDescription(c4d.Tbase):
        return False
    labels, current, title, info, local, _, status, names, selected = view
    root = c4d.DescID(c4d.DescLevel(c4d.ID_TAGPROPERTIES, c4d.DTYPE_GROUP, c4d.Tbase))

    # Long menu entries can push all columns past the edge of the Attribute Manager.
    def compact(label, budget):
        units = sum(1 if ch.isascii() else 2 for ch in label)
        if units <= budget:
            return label
        left = label[:8]
        remaining = budget - sum(1 if ch.isascii() else 2 for ch in left) - 2
        start = len(label)
        while start and remaining >= (cost := 1 if label[start - 1].isascii() else 2):
            remaining -= cost
            start -= 1
        return left + "…" + label[start:]

    def field(key, dtype, name, parent=root, columns=0, choices=None):
        bc = c4d.GetCustomDataTypeDefault(dtype)
        bc[c4d.DESC_NAME] = name
        bc[c4d.DESC_SHORT_NAME] = name
        bc[c4d.DESC_ANIMATE] = c4d.DESC_ANIMATE_OFF
        bc[c4d.DESC_SCALEH] = True
        if columns:
            # DESC_LAYOUTGROUP hides the dynamic button rows in C4D 2027.
            bc[c4d.DESC_COLUMNS] = columns
            bc[c4d.DESC_DEFAULT] = True
            bc[c4d.DESC_TITLEBAR] = False
        if choices is not None:
            cycle = c4d.BaseContainer()
            if key == MATERIAL_PICKER and not selected:
                cycle.SetString(0, "未指定材质" if current else "请先选择材质槽")
            elif key == SLOT_PICKER and not current:
                cycle.SetString(0, "选择材质槽" if labels else "暂无材质")
            for index, label in enumerate(choices, 1):
                cycle.SetString(index, compact(label, 54))
            bc[c4d.DESC_FITH] = True
            bc[c4d.DESC_CYCLE] = cycle
            bc[c4d.DESC_CUSTOMGUI] = c4d.CUSTOMGUI_CYCLE
        if dtype == c4d.DTYPE_BUTTON:
            bc[c4d.DESC_CUSTOMGUI] = c4d.CUSTOMGUI_BUTTON
        desc = c4d.DescID(c4d.DescLevel(key, dtype, 0))
        if not description.SetParameter(desc, bc, parent):
            raise RuntimeError("无法添加标签属性 " + name)
        return desc

    row = field(9137, c4d.DTYPE_GROUP, "", columns=1)
    field(SLOT_PICKER, c4d.DTYPE_LONG, "材质槽", row, choices=labels)
    field(9130, c4d.DTYPE_STATICTEXT, title)
    row = field(9131, c4d.DTYPE_GROUP, "", columns=4)
    for key, size in RESIZE.items():
        field(key, c4d.DTYPE_BUTTON, f"{size}K", row)
    row = field(9132, c4d.DTYPE_GROUP, "", columns=3)
    field(RESTORE, c4d.DTYPE_BUTTON, "恢复原图", row)
    field(LOCATE, c4d.DTYPE_BUTTON, "定位 Eagle 图片", row)
    field(FOLDER, c4d.DTYPE_BUTTON, "打开文件夹", row)
    if status:
        field(9135, c4d.DTYPE_STATICTEXT, compact(status, 60))
    row = field(9136, c4d.DTYPE_GROUP, "", columns=1)
    field(MATERIAL_PICKER, c4d.DTYPE_LONG, "替换此槽材质", row, choices=names)
    row = field(9133, c4d.DTYPE_GROUP, "", columns=2)
    field(ISOLATE, c4d.DTYPE_BUTTON, "仅此槽独立", row)
    field(LOCAL, c4d.DTYPE_BUTTON, "恢复来源匹配" if local else "设为本地版本", row)
    field(FOLLOW, c4d.DTYPE_BOOL, "随材质槽切换定位 Eagle")
    if info:
        field(9134, c4d.DTYPE_STATICTEXT, info)
    return True



class SurfaceTag(c4d.plugins.TagData):
    def Init(self, node, isCloneInit=False):
        self.slots = None
        self.materials = None
        self.view = None
        return True

    def GetDDescription(self, node, description, flags):
        self.view = tag_view(node)
        self.slots = object_slots(node.GetObject()) if node.GetObject() else []
        self.materials = scene_materials(node)
        if not tag_description(description, self.view):
            return False
        return True, flags | c4d.DESCFLAGS_DESC_LOADED

    def GetDParameter(self, node, id, flags):
        if id[0].id == FOLLOW:
            return True, TOOLS.follow_tag == node, flags | c4d.DESCFLAGS_GET_PARAM_GET
        if id[0].id == MATERIAL_PICKER:
            slot = linked_slot(node)
            mat = slot[c4d.TEXTURETAG_MATERIAL] if slot else None
            mats = scene_materials(node)
            return True, mats.index(mat) + 1 if mat in mats else 0, flags | c4d.DESCFLAGS_GET_PARAM_GET
        if id[0].id == SLOT_PICKER:
            slots, slot, _, _ = slot_details(node)
            value = slots.index(slot) + 1 if slot else 0
            return True, value, flags | c4d.DESCFLAGS_GET_PARAM_GET
        return True, None, flags

    def SetDParameter(self, node, id, t_data, flags):
        key = id[0].id
        if key not in (SLOT_PICKER, MATERIAL_PICKER, FOLLOW):
            return True, flags
        if TOOLS.job or TOOLS.pending or TOOLS.previewing or object_context(node.GetDocument())[0] != node:
            return False
        if key == FOLLOW:
            TOOLS.follow_tag = node if t_data else None
            TOOLS.follow_target = None
            return True, flags | c4d.DESCFLAGS_SET_PARAM_SET
        slots = object_slots(node.GetObject()) if node.GetObject() else []
        if self.slots is not None and slots != self.slots:
            return False
        if key == MATERIAL_PICKER:
            materials = scene_materials(node)
            slot = linked_slot(node)
            if (not slot or not 1 <= t_data <= len(materials) or materials != self.materials
                    or not self.view or self.view[1] != slots.index(slot) + 1):
                return False
            # Defer document undo and texture tag edits until C4D leaves SetDParameter.
            TOOLS.pending = (node, slot, slot[c4d.TEXTURETAG_MATERIAL], materials[t_data - 1], key)
        else:
            if not 1 <= t_data <= len(slots):
                return False
            store_slot(node, slots[t_data - 1])
        TOOLS.result_tag = None
        self.view = None
        return True, flags | c4d.DESCFLAGS_SET_PARAM_SET

    def GetDEnabling(self, node, id, t_data, flags, itemdesc):
        key = id[0].id
        if key in (SLOT_PICKER, MATERIAL_PICKER, FOLLOW) or key in TAG_ACTIONS:
            return key in (self.view or tag_view(node))[5]
        return True

    def Message(self, node, type, data):
        if type == c4d.MSG_DESCRIPTION_COMMAND:
            key = data["id"][0].id
            if key in TAG_ACTIONS and key in tag_view(node)[5]:
                doc = node.GetDocument()
                if doc and doc == c4d.documents.GetActiveDocument():
                    _, slot, mat, record = slot_details(node)
                    if record and not TOOLS.pending:
                        TOOLS.pending = (node, slot, mat, record["token"], key)
        return True


def run_tag_command(doc, pending):
    tag, slot, mat, token, key = pending
    if not tag.IsAlive() or object_context(doc) != (tag, slot) or TOOLS.job or TOOLS.previewing:
        return
    if key == MATERIAL_PICKER:
        replacement = token
        if (slot[c4d.TEXTURETAG_MATERIAL] != mat or not replacement.IsAlive()
                or replacement.GetDocument() != doc or replacement == mat):
            return
        c4d.StopAllThreads()
        doc.StartUndo()
        try:
            doc.AddUndo(c4d.UNDOTYPE_CHANGE, slot)
            slot[c4d.TEXTURETAG_MATERIAL] = replacement
        finally:
            doc.EndUndo()
        c4d.EventAdd()
        return
    current, data = selected_bridge_material(doc)
    if not data or current != mat or token != data["token"] or key not in tag_view(tag)[5]:
        return
    TOOLS.result_tag = (tag, slot, mat)
    try:
        if key in (ISOLATE, LOCAL):
            local_version(doc, mat, slot if key == ISOLATE else None)
            TOOLS.result_tag = (tag, slot, slot[c4d.TEXTURETAG_MATERIAL])
            TOOLS.status = ("此槽已使用独立副本" if key == ISOLATE else
                            "已恢复来源匹配" if data.get("local") else "已设为本地版本")
            return
        if key not in (LOCATE, FOLDER) and not project_saved(doc):
            saved = c4d.CallCommand(SAVE_PROJECT)
            if (not saved or doc != c4d.documents.GetActiveDocument() or not project_saved(doc)
                    or not (Path(doc.GetDocumentPath()) / doc.GetDocumentName()).is_file()):
                TOOLS.status = "工程未保存，未修改贴图"
                return
            if (object_context(doc) != (tag, slot) or selected_bridge_material(doc)[0] != mat
                    or (metadata(mat) or {}).get("token") != token):
                TOOLS.status = "材质已切换，未修改贴图"
                return
        TOOLS.begin(doc, None if key in (LOCATE, FOLDER) else RESIZE.get(key, 0), image=key == LOCATE)
    except Exception as error:
        TOOLS.status = str(error)


def refresh_tag(doc, previous):
    tag, slot = object_context(doc)
    if tag and tag.CheckType(c4d.Tuserdata):
        return refresh_fallback(doc, tag, slot, previous)
    if not TAG_REGISTERED or not tag or not tag.CheckType(OBJECT_TAG):
        TOOLS.follow_target = None
        return None
    if tag == TOOLS.follow_tag and not TOOLS.job and not TOOLS.previewing:
        mat, data = selected_bridge_material(doc)
        if (tag, slot, mat) != TOOLS.follow_target:
            TOOLS.follow_target = (tag, slot, mat)
            if data:
                TOOLS.result_tag = TOOLS.follow_target
                TOOLS.begin(doc, automatic=True, image=True)
    state = tag, tag_view(tag)
    if state != previous:
        tag.SetDirty(c4d.DIRTYFLAGS_DESCRIPTION)
        c4d.EventAdd()
    return state


def tag_icon():
    icon = c4d.bitmaps.BaseBitmap()
    if icon.Init(32, 32, 24) != c4d.IMAGERESULT_OK:
        return None
    for y in range(32):
        for x in range(32):
            dx = abs(x - 15.5)
            color = (28, 36, 68)
            if dx <= 13 and abs(y - 10) <= (13 - dx) * .54:
                color = (165, 209, 255)
            elif dx <= 13 and 18 <= y + dx * .54 < 22:
                color = (81, 155, 255)
            elif dx <= 13 and 24 <= y + dx * .54 < 28:
                color = (91, 88, 255)
            icon.SetPixel(x, y, *color)
    return icon


class MaterialPanel(c4d.gui.GeDialog):
    def __init__(self):
        super().__init__()
        self.last = None
        self.follow_at = None
        self.shown = None
        self.slot_state = None

    def CreateLayout(self):
        self.SetTitle("Surface Bridge  " + RECEIVER_VERSION)
        self.GroupBorderSpace(10, 8, 10, 8)
        wide = c4d.BFH_SCALEFIT
        self.GroupBegin(119, wide, 2, 1)
        self.AddComboBox(121, wide, 180, 0)
        self.AddButton(120, c4d.BFH_RIGHT, name="添加物体标签")
        self.GroupEnd()
        self.AddStaticText(101, wide, name="在材质管理器中选择材质球")
        self.AddStaticText(102, wide, name="")
        self.GroupBegin(103, wide, 2, 1)
        self.AddButton(104, wide, name="在 Eagle 中定位")
        self.AddCheckbox(105, wide, 0, 0, "跟随材质选择")
        self.GroupEnd()
        self.AddSeparatorH(0)
        self.GroupBegin(110, wide, 2, 1)
        self.AddStaticText(106, wide, name="工程贴图")
        self.AddButton(111, c4d.BFH_RIGHT, name="保存工程…")
        self.GroupEnd()
        self.GroupBegin(107, wide, 5, 1)
        for size in PROXY_SIZES:
            self.AddButton(200 + size, wide, name=str(size) + "K")
        self.AddButton(200, wide, name="恢复原图")
        self.GroupEnd()
        self.GroupBegin(124, wide, 2, 1)
        self.AddButton(122, wide, name="仅此槽独立")
        self.AddCheckbox(123, wide, 0, 0, "本地版本 · 跳过重复导入匹配")
        self.GroupEnd()
        self.AddStaticText(108, wide, name="只更换此材质的贴图，影响所有使用它的物体")
        self.AddStaticText(109, wide, name="")
        return True

    def InitValues(self):
        self.SetBool(105, False)
        self.shown = self.last = self.follow_at = self.slot_state = None
        self.SetTimer(300)
        self.Timer(None)
        return True

    def refresh_slots(self, doc):
        tag, slot = object_context(doc)
        slots = object_slots(tag.GetObject()) if tag else []
        labels = [slot_name(i, t) for i, t in enumerate(slots, 1)]
        signature = (tag, slot, slots, labels, tag.GetObject().GetName() if tag else "")
        if signature == self.slot_state:
            return tag, slot
        self.slot_state = signature
        self.FreeChildren(121)
        if tag:
            obj_name = tag.GetObject().GetName()
            if not slot:
                hint = "选择材质槽" if slots else "物体尚未分配材质"
                self.AddChild(121, 0, obj_name + "  ·  " + hint)
            for i, label in enumerate(labels, 1):
                self.AddChild(121, i, label + "   ·   " + obj_name)
            self.AddChild(121, len(slots) + 1, "返回材质管理器")
        else:
            self.AddChild(121, 0, "材质管理器")
        self.SetInt32(121, slots.index(slot) + 1 if slot else 0)
        self.shown = None
        return tag, slot

    def slot_command(self, doc, cid):
        if TOOLS.job or TOOLS.previewing:
            return
        tag, slot = object_context(doc)
        if cid == 120:
            add_selected_object(doc)
        elif cid == 121:
            i = self.GetInt32(121)
            if tag and self.slot_state and tag == self.slot_state[0]:
                shown = self.slot_state[2]
                if i == len(shown) + 1:
                    # C4D retains tag selections when selecting a material.
                    doc.SetActiveTag(tag, c4d.SELECTION_SUB)
                    c4d.EventAdd()
                elif 1 <= i <= len(shown) and shown == object_slots(tag.GetObject()):
                    chosen = shown[i - 1]
                    if slot_name(i, chosen) == self.slot_state[3][i - 1]:
                        select_slot(doc, tag, chosen)
            self.slot_state = None
        elif cid in (122, 123):
            mat, data = selected_bridge_material(doc)
            if data and self.last == (doc, mat) and self.slot_state and (tag, slot) == self.slot_state[:2]:
                if cid == 122 and not slot:
                    return
                local_version(doc, mat, slot if cid == 122 else None)
                self.Timer(None)
                TOOLS.status = ("此槽已使用独立副本" if cid == 122 else
                                "已恢复来源匹配" if data.get("local") else "本地版本会跳过 Eagle 重复导入匹配")

    def Timer(self, msg):
        doc = c4d.documents.GetActiveDocument()
        tag, slot = self.refresh_slots(doc)
        mat, data = selected_bridge_material(doc)
        key = (doc, mat) if mat else None
        if self.last != key:
            self.last = key
            self.follow_at = time.monotonic() + .35 if data and self.GetBool(105) else None
            if not TOOLS.job:
                TOOLS.status = ""
        if self.follow_at and time.monotonic() >= self.follow_at and not TOOLS.job:
            self.follow_at = None
            if data and self.GetBool(105) and not tag:
                TOOLS.begin(doc, automatic=True)
        name = mat.GetName() if mat else "在材质管理器中单选一个材质球"
        if tag and not mat:
            name = "请选择上方材质槽" if not slot else "此槽未指定材质"
        info = "未关联 Surface Bridge" if mat else ""
        saved = project_saved(doc)
        proxy = 0
        sizes = ()
        if data:
            proxy = (data.get("proxy") or {}).get("size", 0)
            original = data["source"].get("size") or "未标注"
            sizes = smaller_sizes(original)
            current = f"{proxy}K 工程副本" if proxy else ("归档原图" if data.get("archive") else "Eagle 原图")
            info = f"原图 {original}    ·    当前 {current}"
        status = TOOLS.job["progress"] if TOOLS.job else TOOLS.status
        hint = "工程贴图  ·  仅生成比原图小的尺寸"
        needs_save = bool(data and not saved and (sizes or proxy))
        if data and not sizes and not proxy:
            hint = "原图不超过 1K，无需缩小"
        elif needs_save:
            hint = "工程未保存  ·  点击尺寸后先选择保存位置"
        if TOOLS.previewing:
            status = "请先保留或还原当前试材"
        ready = bool(data and not TOOLS.job and not TOOLS.previewing)
        intact = bool(data and intact_images(mat, data))
        local = bool(data and data.get("local"))
        note = "切换影响共享此材质的所有槽位"
        if data and not intact:
            note = "贴图或节点已手改，已暂停换图，仍可定位"
        elif local:
            note = "本地版本 · 从 Eagle 发送时跳过此材质，换图仍影响共用槽位"
        elif data and slot and not local:
            note = "默认影响所有共用槽位，单独修改请先点「仅此槽独立」"
        state = name, info, status, ready, needs_save, proxy, sizes, intact, local, note, bool(TOOLS.job or TOOLS.previewing)
        if state == self.shown:
            return
        update_layout = self.shown is None or self.shown[4] != needs_save
        self.shown = state
        if update_layout:
            self.HideElement(111, not needs_save)
            self.LayoutChanged(110)
        for field, value in ((101, name), (102, info), (106, hint), (109, status)):
            self.SetString(field, value)
        self.Enable(104, ready)
        self.SetString(108, note)
        self.SetBool(123, local)
        self.Enable(120, not TOOLS.job and not TOOLS.previewing)
        self.Enable(121, bool(tag) and not TOOLS.job and not TOOLS.previewing)
        self.Enable(122, ready and bool(slot))
        self.Enable(123, ready)
        self.Enable(111, ready and intact and needs_save)
        self.Enable(200, ready and intact and bool(proxy))
        for size in PROXY_SIZES:
            self.Enable(200 + size, ready and intact and size in sizes)

    def Command(self, cid, msg):
        doc = c4d.documents.GetActiveDocument()
        if cid in (120, 121, 122, 123):
            try:
                self.slot_command(doc, cid)
            except Exception as error:
                TOOLS.status = str(error)
                self.shown = None
        elif cid == 105:
            self.follow_at = time.monotonic() if self.GetBool(105) else None
        elif cid in (104, 111, 200, 201, 202, 204, 206):
            mat, data = selected_bridge_material(doc)
            self.follow_at = None
            if not data or self.last != (doc, mat) or TOOLS.job or TOOLS.previewing:
                self.Timer(None)
                return True
            if self.slot_state and self.slot_state[:2] != object_context(doc):
                self.Timer(None)
                return True
            if cid != 104 and not project_saved(doc):
                # Only an explicit click can open the native Save dialog. The user
                # chooses the path, and cancelling must never launch a file job.
                token = data["token"]
                saved = c4d.CallCommand(SAVE_PROJECT)
                active = c4d.documents.GetActiveDocument()
                selected, latest = selected_bridge_material(active)
                if active != doc or selected != mat or not latest or latest["token"] != token:
                    TOOLS.status = "工程或材质已切换，未修改贴图"
                elif (not saved or not project_saved(active) or
                      not (Path(active.GetDocumentPath()) / active.GetDocumentName()).is_file()):
                    TOOLS.status = "工程未保存，未修改贴图"
                elif cid == 111:
                    TOOLS.status = "工程已保存，请选择贴图尺寸"
                else:
                    TOOLS.begin(active, cid - 200)
                self.Timer(None)
                return True
            if cid == 111:
                self.Timer(None)
                return True
            TOOLS.begin(doc, None if cid == 104 else cid - 200)
        self.Timer(None)
        return True


def open_panel():
    if TOOLS.panel is None:
        TOOLS.panel = MaterialPanel()
    if TOOLS.panel.IsOpen():
        TOOLS.panel.Timer(None)
        return True
    return TOOLS.panel.Open(c4d.DLG_TYPE_ASYNC, PANEL_ID, defaultw=460, defaulth=254)


def add_selected_object(doc):
    if TOOLS.job or TOOLS.previewing:
        raise ValueError("请先完成当前转换或试材")
    legacy, _ = object_context(doc)
    objects = [legacy.GetObject()] if legacy else doc.GetActiveObjects(c4d.GETACTIVEOBJECTFLAGS_CHILDREN)
    if len(objects) != 1:
        raise ValueError("请在对象管理器中单选一个物体")
    attach_object_tag(doc, objects[0])
    return True


class ObjectCommand(c4d.plugins.CommandData):
    def Execute(self, doc):
        try:
            return add_selected_object(doc)
        except Exception as error:
            c4d.gui.MessageDialog(str(error))
            return True


class PanelCommand(c4d.plugins.CommandData):
    def panel(self):
        if TOOLS.panel is None:
            TOOLS.panel = MaterialPanel()
        return TOOLS.panel

    def Execute(self, doc):
        return open_panel()

    def RestoreLayout(self, sec_ref):
        return self.panel().Restore(PANEL_ID, sec_ref)


class LocateCommand(c4d.plugins.CommandData):
    def Execute(self, doc):
        if TOOLS.previewing:
            c4d.gui.MessageDialog("请先结束连续试材")
            return True
        if not selected_bridge_material(doc)[1]:
            c4d.gui.MessageDialog("请在材质管理器中单选一个由 Surface Bridge 关联的材质球")
            return True
        TOOLS.begin(doc)
        return True


def register_commands():
    commands = ((PANEL_ID, "Surface Bridge - 材质面板", PanelCommand),
                (OBJECT_COMMAND, "Surface Bridge - 添加物体标签", ObjectCommand),
                (FIND_ID, "Surface Bridge - 在 Eagle 中定位", LocateCommand))
    for pid, name, command in commands:
        if c4d.plugins.FindPlugin(pid, c4d.PLUGINTYPE_ANY):
            print(f"[Surface Bridge] {name} ID {pid} 已占用，跳过该命令")
            continue
        if not c4d.plugins.RegisterCommandPlugin(id=pid, str=name, info=0, icon=None, help=name, dat=command()):
            print("[Surface Bridge] 注册命令失败", name)


class EagleReceiver(c4d.plugins.MessageData):
    def __init__(self):
        self.tag_state = None
        self.directory = BASE / uuid.uuid4().hex
        self.directory.mkdir(parents=True)
        self.active_doc = None
        self.doc_key = ""
        self.next_heartbeat = 0
        self.selection = None
        self.preview = None
        self.saved_trial = False

    def receive(self, doc, request):
        key = request.get("preview")
        step = request.get("step")
        if not key and not self.preview:
            if request.get("resourceAction") in ("scan", "apply", "recover"):
                result = resource_command(doc, request)
                if request["resourceAction"] in ("scan", "recover"):
                    self.saved_trial = bool(result["savedTrials"] if "savedTrials" in result else saved_trials(doc))
                    self.next_heartbeat = 0
                return result
            return import_material(doc, request)
        if self.preview and self.preview.key != key:
            raise ValueError("preview.inUse")
        if step == "cancel" and self.preview:
            preview, self.preview = self.preview, None
            if not preview.cancel():
                raise ValueError("preview.changed")
            return {"restored": True}
        if not preview_alive(self.directory, key):
            raise ValueError("preview.expired")
        if step == "begin" and not self.preview:
            preview = MaterialPreview(doc, request)
            result = preview.step(request)
            self.preview = preview
            return result
        if not self.preview or step == "begin":
            raise ValueError("preview.expired")
        try:
            result = self.preview.step(request)
        except ValueError as error:
            if str(error) == "preview.keepFailed":
                self.preview = None
            raise
        if step == "keep":
            self.preview = None
        return result

    def GetTimer(self):
        return 450

    def CoreMessage(self, message, data):
        if message != c4d.MSG_TIMER:
            return True
        doc = c4d.documents.GetActiveDocument()
        # C4D can free the previous document before the next timer tick.
        previous = self.active_doc() if self.active_doc is not None else None
        if self.preview and (doc != previous or effective_engine(doc) != self.preview.engine
                             or not preview_alive(self.directory, self.preview.key)):
            preview, self.preview = self.preview, None
            preview.cancel()
        if doc != previous:
            self.active_doc = doc
            self.saved_trial = bool(doc and any(m.GetName().startswith("[SB Preview] ") and trial_record(m)
                                                 for m in doc.GetMaterials()) and saved_trials(doc))
            self.doc_key = uuid.uuid4().hex
            self.next_heartbeat = 0
        TOOLS.poll(doc, self.preview)
        try:
            ASSIGNMENTS.poll(doc)
            if TOOLS.pending:
                pending, TOOLS.pending = TOOLS.pending, None
                run_tag_command(doc, pending)
            self.tag_state = refresh_tag(doc, self.tag_state)
        except Exception as error:
            TOOLS.status = str(error)
            print("[Surface Bridge] 标签操作失败", error)
        target = assignment_target(doc)
        selection = target[0] if target else None
        active = active_source(current_material(doc))
        if (selection, active) != self.selection or time.monotonic() >= self.next_heartbeat:
            self.selection = (selection, active)
            engine = effective_engine(doc) if doc else None
            capabilities = {}
            if engine == 1036219:
                capabilities = RS_CAPABILITIES
            elif engine == 1029525:
                capabilities = {role: ["", "R", "G", "B", "invert", "flipY"] for role in (*SLOTS, "ao")}
            write_json(self.directory / "session.json", {
                "version": 2, "originalPathsOnly": True, "engine": engine, "capabilities": capabilities, "mappingVersion": 2, "doc": self.doc_key, "project": doc.GetDocumentName() if doc else "",
                "host": "Cinema 4D " + str(c4d.GetC4DVersion() // 1000),
                "receiverPath": __file__, "pid": os.getpid(), "updated": time.time(),
                "selection": selection, "tracking": 1, "activeSource": active, "resourceVersion": 1,
                "supportsDisplacementToggle": True, "receiverVersion": RECEIVER_VERSION, "tagReady": TAG_REGISTERED, "tagError": TAG_ERROR,
                "previewVersion": 1, "savedTrial": self.saved_trial, "selectionName": target[1].GetName() if target else "",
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
                result = {"ok": True, **self.receive(doc, request)}
            except Exception as error:
                result = {"ok": False, "error": str(error)}
            write_json(job.with_suffix(".result"), result)
            working.unlink()
            break
        return True


if __name__ == "__main__":
    registered = c4d.plugins.RegisterMessagePlugin(id=PLUGIN_ID, str="Eagle Material Bridge",
                                      info=0, dat=EagleReceiver())
    if registered:
        try:
            if c4d.plugins.FindPlugin(OBJECT_TAG, c4d.PLUGINTYPE_ANY):
                raise RuntimeError("标签 ID 已占用 " + str(OBJECT_TAG))
            if not isinstance(globals().get("__res__"), c4d.plugins.GeResource):
                __res__ = c4d.plugins.GeResource()
                if not __res__.Init(str(Path(__file__).parent / "res")):
                    raise RuntimeError("缺少 Surface Bridge 标签资源，请重新安装接收端")
            TAG_REGISTERED = c4d.plugins.RegisterTagPlugin(
                OBJECT_TAG, "Surface Bridge", c4d.TAG_VISIBLE, SurfaceTag, "Tsurfacebridge", tag_icon())
            if not TAG_REGISTERED:
                raise RuntimeError("C4D 未能注册物体标签")
        except Exception as error:
            TAG_ERROR = str(error)
            print("[Surface Bridge] 物体标签注册失败", error)
        register_commands()
    print("[Surface Bridge] {} | C4D {} | {}".format("registered" if registered else "registration failed", c4d.GetC4DVersion(), __file__))
