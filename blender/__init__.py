import json
import os
import re
from pathlib import Path
import time
import uuid

import bpy

BASE = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "EagleMaterialBridgeV2"
PORTS = {"albedo": "Base Color", "roughness": "Roughness", "metallic": "Metallic",
         "normal": "Normal", "anisotropy": "Anisotropic IOR Level",
         "rotation": "Anisotropic Rotation", "opacity": "Alpha", "ao": None,
         "displacement": None}
CAPABILITIES = {role: [""] for role in PORTS}
CAPABILITIES.update(normal=["", "flipY"], ao=["", "R", "G", "B"],
                    metallic=["", "R", "G", "B"], roughness=["", "R", "G", "B", "invert"],
                    opacity=["", "invert"])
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


def selection():
    obj = bpy.context.view_layer.objects.active
    if (obj is None or not obj.select_get() or len(bpy.context.selected_objects) != 1
            or obj.type != "MESH" or obj.mode != "OBJECT" or len(obj.material_slots) > 1
            or obj.data.users != 1 or not obj.is_editable or not obj.data.is_editable):
        return None
    material = obj.active_material
    return f"{obj.session_uid}/{obj.data.session_uid}/{len(obj.material_slots)}/{material.session_uid if material else 0}"


KEY = "surface_bridge_v1"


def metadata(mat):
    if mat is None:
        return None
    try:
        data = json.loads(mat.get(KEY, "null"))
        if (isinstance(data, dict) and all(isinstance(data.get(k), dict) for k in ("source", "handles", "maps", "options"))
                and data.get("token") and data.get("engine") and data["source"].get("library") and data["source"].get("folder")):
            return data
    except (TypeError, ValueError):
        pass
    return None


def material_name(mat):
    return mat.name


def bindings(mat, data, maps):
    if not mat.is_editable or not mat.node_tree:
        return None
    textures = {}
    for node in mat.node_tree.nodes:
        key = node.get(KEY)
        if key and node.type == "TEX_IMAGE":
            if key in textures:
                return None
            textures[key] = node
    plan = {}
    for role, handle in data["handles"].items():
        node = textures.get(handle)
        if not node or not node.image or node.image.packed_file or node.image.is_dirty:
            return None
        expected = (Path(project_root()) / "tex" / data["archive"][role]
                    if data.get("archive") else Path(data["maps"][role]))
        if Path(os.path.normpath(bpy.path.abspath(node.image.filepath))) != expected:
            return None
        if handle in plan and plan[handle][1] != maps[role]:
            return None
        plan[handle] = (node, maps[role])
    return list(plan.values()) if data["handles"].keys() == maps.keys() else None


def update_images(mat, request):
    data = metadata(mat)
    targets = request.get("archive") or request["maps"]
    plan = bindings(mat, data, targets)
    if not plan:
        raise ValueError("贴图节点已变化，请另建副本")
    loaded, originals = [], []
    try:
        for node, path in plan:
            absolute = str(Path(project_root()) / "tex" / path) if request.get("archive") else path
            image = bpy.data.images.load(absolute, check_existing=False)
            loaded.append(image)
            if request.get("archive"):
                image.filepath_raw = "//tex/" + path
            image.colorspace_settings.name = node.image.colorspace_settings.name
            originals.append((node, node.image))
        for (node, _), image in zip(originals, loaded):
            node.image = image
        record = record_for(request, data["handles"])
        if request.get("archive"):
            record["archive"] = targets
        mat[KEY] = json.dumps(record)
    except Exception:
        for node, original in originals:
            node.image = original
        for image in loaded:
            if not image.users:
                bpy.data.images.remove(image)
        raise

def inventory(materials, root):
    """Only tagged materials with intact original graph bindings are eligible."""
    rows = []
    seen = {}
    for mat in materials:
        data = metadata(mat)
        if not data:
            continue
        token = data["token"]
        row = dict(name=material_name(mat), token=token, source=data["source"],
                   maps=data["maps"], archive=data.get("archive"), blocked=False)
        try:
            row["blocked"] = not bool(bindings(mat, data, data["maps"]))
        except Exception:
            row["blocked"] = True
        if token in seen:
            seen[token]["blocked"] = row["blocked"] = True
        seen[token] = row
        rows.append(row)
    return dict(ok=True, root=root, materials=rows)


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
    for change in request["changes"]:
        pair = candidates.pop(change["token"], None)
        if not pair:
            raise ValueError("resources.stale")
        mat, data = pair
        source, maps, archive = change["source"], change["maps"], change["archive"]
        if (not maps or maps.keys() != data["maps"].keys() or source["folder"] != data["source"]["folder"]
                or not bindings(mat, data, maps)):
            raise ValueError("resources.stale")
        if archive:
            if not root or archive.keys() != maps.keys() or maps != data["maps"] or source != data["source"]:
                raise ValueError("resources.stale")
            for role, name in archive.items():
                if (not re.fullmatch(r"sb_[a-f0-9]{64}\.(?:png|jpe?g|exr|tiff?|bmp|tga)", name)
                        or Path(name).suffix != Path(maps[role]).suffix.lower()
                        or not (Path(root) / "tex" / name).is_file()):
                    raise ValueError("resources.stale")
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
                                   engine=data["engine"], archive=archive)))
    if not prepared:
        raise ValueError("resources.noAction")
    return prepared

def project_root():
    return str(Path(bpy.data.filepath).parent) if bpy.data.filepath else ""


def resource_command(request):
    root = project_root()
    if request["resourceAction"] == "scan":
        return inventory(bpy.data.materials, root)
    prepared = prepare_resources(bpy.data.materials, root, request)
    previous = []
    try:
        for mat, change in prepared:
            old = [(node, node.image) for node, _ in bindings(mat, metadata(mat), change["maps"])]
            previous.append((mat, mat[KEY], old))
            update_images(mat, change)
    except Exception:
        for mat, raw, old in reversed(previous):
            for node, original in old:
                replacement = node.image
                node.image = original
                if replacement and replacement != original and not replacement.users:
                    bpy.data.images.remove(replacement)
            mat[KEY] = raw
        raise
    return dict(ok=True, changed=len(prepared))


def record_for(request, handles):
    return dict(source=request["source"], maps=request["maps"], options=request.get("options", {}),
                engine=request["engine"], token=uuid.uuid4().hex, handles=handles)


def active_source(mat):
    data = metadata(mat)
    if not data:
        return None
    return dict(library=data["source"]["library"], folder=data["source"]["folder"],
                name=material_name(mat), token=data["token"])


def match_material(request, materials, active):
    """Return an action, target material, and optional read-only choice for Eagle."""
    source = request.get("source")
    action = request.get("action", "auto")
    if not source or action == "copy":
        return ("copy" if source else "created"), None, None
    matches = []
    for mat in materials:
        data = metadata(mat)
        if not data or data["engine"] != request["engine"]:
            continue
        origin = data["source"]
        if any(origin[k] != source[k] for k in ("library", "folder")):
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


def create_material(request, images=None):
    if images is None:
        images = []
    mat = bpy.data.materials.new(request["name"])
    try:
        mat.use_nodes = True
        mat.use_fake_user = True
        tree = mat.node_tree
        shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
        signals, textures, splits, handles = {}, {}, {}, {}

        def node(kind, x, y):
            item = tree.nodes.new("ShaderNode" + kind)
            item.location = (x, y)
            return item

        for role, filename in request["maps"].items():
            op = request.get("options", {}).get(role, "")
            if op not in CAPABILITIES.get(role, ()):
                raise ValueError(f"Blender 尚未支持此映射：{role}")
            color_space = "Non-Color" if role != "albedo" else (
                "Linear Rec.709" if Path(filename).suffix.lower() == ".exr" else "sRGB")
            key = (filename, color_space)
            if key not in textures:
                image = bpy.data.images.load(filename, check_existing=False)
                images.append(image)
                image.colorspace_settings.name = color_space
                tex = node("TexImage", -1480, 360 - len(textures) * 430)
                tex.image = image
                if request.get("source"):
                    tex[KEY] = uuid.uuid4().hex
                tex.label = Path(filename).stem if op in ("R", "G", "B") else role
                textures[key] = tex
            tex = textures[key]
            if request.get("source"):
                handles[role] = tex[KEY]
            y = tex.location.y
            signal = tex.outputs["Color"]
            if op in ("R", "G", "B", "flipY"):
                if key not in splits:
                    split = node("SeparateXYZ", -1120, y)
                    tree.links.new(signal, split.inputs[0])
                    splits[key] = split
                channels = splits[key].outputs
                signal = channels[1 if op == "flipY" else "RGB".index(op)]
            if op in ("invert", "flipY"):
                inverse = node("Math", -910, y)
                inverse.operation = "SUBTRACT"
                inverse.inputs[0].default_value = 1.0
                tree.links.new(signal, inverse.inputs[1])
                signal = inverse.outputs[0]
            if op == "flipY":
                combine = node("CombineXYZ", -700, y)
                for index, src in enumerate((channels[0], signal, channels[2])):
                    tree.links.new(src, combine.inputs[index])
                signal = combine.outputs[0]
            if role == "normal":
                normal = node("NormalMap", -460, y)
                tree.links.new(signal, normal.inputs["Color"])
                signal = normal.outputs["Normal"]
            signals[role] = signal
        if "ao" in signals:
            multiply = node("MixRGB", -470, signals["albedo"].node.location.y)
            multiply.blend_type = "MULTIPLY"
            multiply.inputs[0].default_value = 1.0
            tree.links.new(signals["albedo"], multiply.inputs[1])
            tree.links.new(signals.pop("ao"), multiply.inputs[2])
            signals["albedo"] = multiply.outputs[0]
        if "displacement" in signals:
            height = signals.pop("displacement")
            bump = node("Bump", -240, height.node.location.y)
            tree.links.new(height, bump.inputs["Height"])
            if "normal" in signals:
                tree.links.new(signals["normal"], bump.inputs["Normal"])
            signals["normal"] = bump.outputs["Normal"]
        for role, signal in signals.items():
            socket = PORTS[role]
            if role == "anisotropy" and socket not in shader.inputs:
                socket = "Anisotropic"
            tree.links.new(signal, shader.inputs[socket])
        if request.get("source"):
            mat[KEY] = json.dumps(record_for(request, handles))
        return mat
    except Exception:
        bpy.data.materials.remove(mat)
        for image in images:
            if not image.users:
                bpy.data.images.remove(image)
        raise


def show_material(mat):
    obj = bpy.context.view_layer.objects.active
    if (obj is None or not obj.select_get() or obj.type != "MESH" or obj.mode != "OBJECT"
            or obj.data.users != 1 or not obj.is_editable or not obj.data.is_editable):
        return "已保存在材质列表，可在材质下拉框选择"
    # Preserve existing slots and polygon assignments when exposing the graph.
    obj.data.materials.append(mat)
    obj.active_material_index = len(obj.material_slots) - 1
    return f"已切到 {obj.name} 的新材质槽"


def preview_alive(directory, key):
    if not isinstance(key, str) or len(key) != 32 or any(ch not in "0123456789abcdef" for ch in key):
        return False
    try:
        return time.time() - (directory / (key + ".preview")).stat().st_mtime < 20
    except OSError:
        return False


class MaterialPreview:
    def __init__(self, request):
        if not request.get("applyTo") or request["applyTo"] != selection():
            raise ValueError("preview.selection")
        self.obj = bpy.context.view_layer.objects.active
        self.mesh = self.obj.data
        self.added = not self.obj.material_slots
        self.link = None if self.added else self.obj.material_slots[0].link
        self.original = self.obj.active_material
        self.key = request["preview"]
        self.doc = request["doc"]
        self.engine = request["engine"]
        self.comparing = True
        self.mat = None
        self.images = []

    def intact(self):
        try:
            obj = self.obj
            if (obj.data != self.mesh or obj.mode != "OBJECT" or obj.data.users != 1
                    or not obj.is_editable or not obj.data.is_editable):
                return False
            if self.added and self.comparing:
                return not obj.material_slots
            expected = self.original if self.comparing else self.mat
            return (len(obj.material_slots) == 1 and obj.active_material == expected
                    and obj.material_slots[0].link == (self.link or "DATA"))
        except ReferenceError:
            return False

    def original_view(self):
        if self.comparing:
            return
        if self.added:
            # pop(0) can leave a ghost slot on the object until the next update.
            # intact() verified that the preview owns the sole slot.
            self.mesh.materials.clear()
        else:
            self.obj.active_material = self.original
        self.comparing = True

    @staticmethod
    def discard(mat, images):
        try:
            if mat is None or mat.users:
                return
            bpy.data.materials.remove(mat)
            for image in images:
                if not image.users and not image.is_dirty:
                    bpy.data.images.remove(image)
        except ReferenceError:
            pass

    def cancel(self):
        valid = self.intact()
        if valid:
            self.original_view()
        self.discard(self.mat, self.images)
        return valid

    def show(self, mat):
        if self.added and self.comparing:
            self.mesh.materials.append(mat)
        else:
            self.obj.active_material = mat
        self.comparing = False

    def step(self, request):
        action = request["step"]
        if request["preview"] != self.key or not self.intact():
            raise ValueError("preview.changed")
        if action in ("begin", "show"):
            images = []
            mat = create_material(request, images)
            mat.use_fake_user = False
            try:
                self.show(mat)
            except Exception:
                self.discard(mat, images)
                raise
            self.discard(self.mat, self.images)
            self.mat, self.images = mat, images
        elif action == "original":
            self.original_view()
        elif action == "resume":
            self.show(self.mat)
        elif action == "keep" and not self.comparing:
            self.mat.use_fake_user = True
        else:
            raise ValueError("preview.changed")
        return dict(ok=True, name=self.mat.name, applied=self.obj.name, original=self.comparing)


preview = None


@bpy.app.handlers.persistent
def stop_preview(*_):
    global preview
    if preview:
        previous, preview = preview, None
        return previous.cancel()


def preview_command(request):
    global preview
    key = request["preview"]
    step = request["step"]
    if preview and preview.key != key:
        raise ValueError("preview.inUse")
    if step == "cancel" and preview:
        if not stop_preview():
            raise ValueError("preview.changed")
        return dict(ok=True, restored=True)
    if not preview_alive(directory, key):
        raise ValueError("preview.expired")
    if step == "begin" and not preview:
        candidate = MaterialPreview(request)
        result = candidate.step(request)
        preview = candidate
        return result
    if not preview or step == "begin":
        raise ValueError("preview.expired")
    result = preview.step(request)
    if step == "keep":
        preview = None
    return result


class SURFACEBRIDGE_OT_import(bpy.types.Operator):
    bl_idname = "surface_bridge.import_material"
    bl_label = "Surface Bridge"
    bl_options = {"UNDO", "INTERNAL"}

    def execute(self, context):
        if "request" not in job_state:
            return {"CANCELLED"}
        request = job_state["request"]
        try:
            if request.get("resourceAction") == "apply":
                job_state["result"] = resource_command(request)
                return {"FINISHED"}
            if "preview" in request:
                job_state["result"] = preview_command(request)
                return {"FINISHED"}
            action, mat, choice = match_material(request, bpy.data.materials,
                                                  getattr(context.active_object, "active_material", None))
            if choice:
                job_state["result"] = dict(ok=True, choice=choice)
                return {"CANCELLED"}
            if mat is None:
                mat = create_material(request)
            elif action == "updated":
                update_images(mat, request)
            applied = None
            modified = action != "reused"
            visibility = ""
            try:
                if request.get("applyTo") and selection() == request["applyTo"]:
                    obj = context.view_layer.objects.active
                    if obj.active_material == mat:
                        pass
                    elif obj.material_slots:
                        obj.active_material = mat
                        modified = True
                    else:
                        obj.data.materials.append(mat)
                        modified = True
                    applied = obj.name
                elif "applyTo" not in request and action in ("created", "copy"):
                    visibility = show_material(mat)
            except RuntimeError:
                visibility = "已保存在材质列表，可在材质下拉框选择"
            job_state["result"] = dict(ok=True, action=action, name=mat.name, visibility=visibility, applied=applied,
                                       archived=bool((metadata(mat) or {}).get("archive")),
                                       channels=list(request["maps"]), project=target()["project"], copied=False,
                                       heightAsBump="displacement" in request["maps"])
            return {"FINISHED"} if modified else {"CANCELLED"}
        except Exception as error:
            job_state["result"] = dict(ok=False, error=str(error))
            return {"CANCELLED"}


job_state = {}
last_selection = None


def tick():
    global last_beat, last_selection
    current = target()
    if preview and (preview.doc != current["doc"] or preview.engine != current["engine"]
                    or not preview_alive(directory, preview.key)):
        stop_preview()
    selected = selection()
    active = active_source(getattr(bpy.context.view_layer.objects.active, "active_material", None))
    if time.monotonic() - last_beat > 2 or (selected, active) != last_selection:
        write(directory / "session.json", dict(current, version=2, mappingVersion=2,
              host="Blender " + bpy.app.version_string, capabilities=CAPABILITIES, selection=selected,
              receiverPath=__file__, updated=time.time(), tracking=1, activeSource=active, resourceVersion=1,
              previewVersion=1, selectionName=bpy.context.view_layer.objects.active.name if selected else ""))
        last_selection = (selected, active)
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
            if preview and "preview" not in request:
                raise ValueError("preview.inUse")
            if request.get("resourceAction") == "scan":
                result = resource_command(request)
            elif "preview" in request and request.get("step") != "keep":
                result = preview_command(request)
            else:
                job_state["request"] = request
                try:
                    # Only the final choice belongs in the host undo history.
                    bpy.ops.surface_bridge.import_material("EXEC_DEFAULT", True)
                    result = job_state["result"]
                finally:
                    job_state.clear()
        except Exception as error:
            result = dict(ok=False, error=str(error))
        write(job.with_suffix(".result"), result)
        working.unlink()
        write(directory / "last-result.json", dict(result, updated=time.time(), requestId=job.stem))
        break
    return 0.45


def register():
    global directory, last_beat
    directory = BASE / uuid.uuid4().hex
    directory.mkdir(parents=True)
    last_beat = 0
    reset_target(None)
    bpy.utils.register_class(SURFACEBRIDGE_OT_import)
    bpy.app.handlers.load_post.append(reset_target)
    for handlers in (bpy.app.handlers.save_pre, bpy.app.handlers.load_pre, bpy.app.handlers.undo_pre):
        handlers.append(stop_preview)
    bpy.app.timers.register(tick, persistent=True)


def unregister():
    stop_preview()
    for handlers in (bpy.app.handlers.save_pre, bpy.app.handlers.load_pre, bpy.app.handlers.undo_pre):
        handlers.remove(stop_preview)
    bpy.utils.unregister_class(SURFACEBRIDGE_OT_import)
    if bpy.app.timers.is_registered(tick):
        bpy.app.timers.unregister(tick)
    bpy.app.handlers.load_post.remove(reset_target)
    (directory / "session.json").unlink(missing_ok=True)
