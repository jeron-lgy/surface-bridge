"""Run inside Cinema 4D with __file__ set to this script. Uses detached documents."""
from pathlib import Path
import c4d
import maxon
import tempfile
import hashlib

root = Path(__file__).resolve().parents[1]
receiver = root / "c4d/EagleOctane/EagleOctane.pyp"
bridge = {"__file__": str(receiver), "__name__": "test"}
exec(receiver.read_text(encoding="utf8"), bridge)
bridge["TAG_REGISTERED"] = bool(c4d.plugins.FindPlugin(bridge["OBJECT_TAG"], c4d.PLUGINTYPE_TAG))
target = bridge["assignment_target"]
send = bridge["import_material"]


def check(engine):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    obj = c4d.BaseObject(c4d.Ocube)
    doc.InsertObject(obj)
    doc.SetActiveObject(obj)
    texture = str(root / "eagle/logo.png")
    request = dict(name="SB test", applyTo=target(doc)[0],
                   maps=dict.fromkeys(["albedo", "normal", "ao", "roughness", "metallic",
                                       "displacement", "opacity"], texture),
                   options=dict(normal="flipY", ao="R", roughness="G", metallic="B", opacity="invert", connectDisplacement=True))
    assert send(doc, request)["applied"] == obj.GetName()
    tag = obj.GetTag(c4d.Ttexture)
    mat = doc.GetFirstMaterial()
    assert tag[c4d.TEXTURETAG_MATERIAL] == mat
    assert tag[c4d.TEXTURETAG_PROJECTION] == c4d.TEXTURETAG_PROJECTION_UVW
    if engine == 1036219:
        graph = mat.GetNodeMaterialReference().GetGraph(maxon.Id("com.redshift3d.redshift4c4d.class.nodespace"))
        core = "com.redshift3d.redshift4c4d.nodes.core."
        for kind in ("rscolorsplitter", "rsmathmulvector", "rsmathsub", "displacement", "bumpmap"):
            nodes = maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(core + kind), True)
            assert len(nodes) == 1, kind
    assert doc.DoUndo() and not obj.GetTag(c4d.Ttexture) and not doc.GetFirstMaterial()
    original = c4d.BaseMaterial(c4d.Mmaterial)
    doc.InsertMaterial(original)
    tag = obj.MakeTag(c4d.Ttexture)
    tag[c4d.TEXTURETAG_PROJECTION] = c4d.TEXTURETAG_PROJECTION_UVW
    tag[c4d.TEXTURETAG_MATERIAL] = original
    assert send(doc, request)["applied"] is None
    assert tag[c4d.TEXTURETAG_MATERIAL] == original
    request["applyTo"] = target(doc)[0]
    assert send(doc, request)["applied"] == obj.GetName()
    assert tag[c4d.TEXTURETAG_MATERIAL] != original
    assert doc.DoUndo()
    tag = obj.GetTag(c4d.Ttexture)
    assert tag[c4d.TEXTURETAG_MATERIAL] == original
    tag[c4d.TEXTURETAG_RESTRICTION] = "Faces"
    assert target(doc) is None
    print("PASS", engine, "assignment, undo, stale target, selection restriction")


def check_displacement(engine, folder):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    req = dict(name="Height", engine=engine, source=dict(library="A", folder="test"),
               maps=dict(albedo=str(root/"eagle/logo.png"), displacement=str(root/"eagle/logo.png")))
    def verify(mat, enabled):
        data = bridge["metadata"](mat)
        assert "displacement" in data["handles"] and bridge["intact_images"](mat, data)
        if engine == 1029525:
            node = mat[c4d.OCT_MATERIAL_DISPLACEMENT_LINK]
            assert bool(node) == enabled
            if enabled:
                assert node[c4d.DISPLACEMENT_TEXTURE].GetName() == "displacement"
        else:
            graph = mat.GetNodeMaterialReference().GetGraph(maxon.Id("com.redshift3d.redshift4c4d.class.nodespace"))
            output = "com.redshift3d.redshift4c4d.node.output"
            node, = maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(output), True)
            port = node.GetInputs().FindChild(output + ".displacement")
            assert bool(port.GetConnections(maxon.PORT_DIR.INPUT)) == enabled
    for enabled in (False, True):
        request = dict(req, options={"connectDisplacement":True}) if enabled else req
        assert send(doc, request)["action"] == "created"
        mat = next(m for m in doc.GetMaterials() if bridge["metadata"](m)["options"]["connectDisplacement"] == enabled)
        verify(mat, enabled)
        assert send(doc, request)["action"] == "reused"
    assert send(doc, req)["action"] == "reused" and len(doc.GetMaterials()) == 2
    saved = str(Path(folder)/"displacement.c4d")
    assert c4d.documents.SaveDocument(doc,saved,c4d.SAVEDOCUMENTFLAGS_DONTADDTORECENTLIST,c4d.FORMAT_C4DEXPORT)
    reopened = c4d.documents.LoadDocument(saved,c4d.SCENEFILTER_OBJECTS|c4d.SCENEFILTER_MATERIALS)
    assert len(reopened.GetMaterials()) == 2
    for mat in reopened.GetMaterials():
        verify(mat, bridge["metadata"](mat)["options"]["connectDisplacement"])
    print("PASS",engine,"displacement on/off, reuse, save and reopen")


def check_disconnected(engine):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    req = dict(name="Disconnected", engine=engine, source=dict(library="A", folder="edits"),
               maps=dict(albedo=str(root/"eagle/logo.png"),displacement=str(root/"eagle/logo.png")),
               options=dict(connectDisplacement=True))
    for role in ("albedo","displacement"):
        before = doc.GetMaterials()
        send(doc,dict(req,action="copy"))
        mat, = [m for m in doc.GetMaterials() if m not in before]
        doc.SetActiveMaterial(mat)
        assert not bridge["active_source"](mat)["edited"]
        if engine == 1029525:
            mat[getattr(c4d,bridge["SLOTS"][role])] = None
        else:
            graph = mat.GetNodeMaterialReference().GetGraph(maxon.Id("com.redshift3d.redshift4c4d.class.nodespace"))
            if role == "albedo":
                asset = "com.redshift3d.redshift4c4d.nodes.core.standardmaterial"
                socket = ".base_color"
            else:
                asset = "com.redshift3d.redshift4c4d.node.output"
                socket = ".displacement"
            node, = maxon.GraphModelHelper.FindNodesByAssetId(graph, maxon.Id(asset), True)
            port = node.GetInputs().FindChild(asset + socket)
            with graph.BeginTransaction() as transaction:
                port.RemoveConnections(maxon.PORT_DIR.INPUT,maxon.Wires(maxon.WIRE_MODE.ALL))
                transaction.Commit()
        assert bridge["active_source"](mat)["edited"]
        assert send(doc,req)["choice"]["reason"] == "changed"
        assert all(r["blocked"] for r in bridge["resource_command"](doc,dict(resourceAction="scan"))["materials"])
    print("PASS",engine,"disconnected albedo and displacement protected")


def check_rewired(engine):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    req = dict(name="Rewired", engine=engine, source=dict(library="A", folder="wire"),
               maps=dict(albedo=str(root/"eagle/logo.png")), options={})
    send(doc,req)
    mat = doc.GetFirstMaterial()
    data = bridge["metadata"](mat)
    def protected():
        assert not bridge["intact_images"](mat,data)
        assert send(doc,req)["choice"]["reason"] == "changed"
        assert bridge["resource_command"](doc,dict(resourceAction="scan"))["materials"][0]["blocked"]
    if engine == 1029525:
        slot = c4d.OCT_MATERIAL_DIFFUSE_LINK
        image = mat[slot]
        adjust = bridge["make_shader"](mat,1029516,"Inline multiply")
        adjust[c4d.MULTIPLY_TEXTURE1] = image
        mat[slot] = adjust
        assert send(doc,req)["action"] == "reused"
        replacement = bridge["make_shader"](mat,bridge["IMAGE_TEXTURE"],"Untracked")
        replacement[c4d.IMAGETEXTURE_FILE] = req["maps"]["albedo"]
        adjust[c4d.MULTIPLY_TEXTURE1] = replacement
        protected()
        mat[slot] = replacement
        protected()
    else:
        graph = mat.GetNodeMaterialReference().GetGraph(maxon.Id("com.redshift3d.redshift4c4d.class.nodespace"))
        core = "com.redshift3d.redshift4c4d.nodes.core."
        def input_port(asset, name):
            node, = maxon.GraphModelHelper.FindNodesByAssetId(graph,maxon.Id(asset),True)
            return node.GetInputs().FindChild(asset+"."+name)
        def disconnect(port):
            port.RemoveConnections(maxon.PORT_DIR.INPUT,maxon.Wires(maxon.WIRE_MODE.ALL))
        port = input_port(core+"standardmaterial","base_color")
        final = input_port("com.redshift3d.redshift4c4d.node.output","surface")
        surface = final.GetConnections(maxon.PORT_DIR.INPUT)[0][0]
        image = port.GetConnections(maxon.PORT_DIR.INPUT)[0][0]
        with graph.BeginTransaction() as txn:
            adjust = graph.AddChild("",maxon.Id(core+"rsmathmulvector"),maxon.DataDictionary())
            adjust_input = adjust.GetInputs().FindChild(core+"rsmathmulvector.input1")
            disconnect(port)
            image.Connect(adjust_input)
            adjust.GetOutputs().FindChild(core+"rsmathmulvector.out").Connect(port)
            txn.Commit()
        assert send(doc,req)["action"] == "reused"
        with graph.BeginTransaction() as txn:
            disconnect(final)
            txn.Commit()
        protected()
        with graph.BeginTransaction() as txn:
            surface.Connect(final)
            disconnect(adjust_input)
            replacement = graph.AddChild("",maxon.Id(core+"texturesampler"),maxon.DataDictionary())
            replacement.GetOutputs().FindChild(core+"texturesampler.outcolor").Connect(adjust_input)
            txn.Commit()
        protected()
    print("PASS",engine,"inline processing allowed, disconnected output or substituted source protected")


def expect_rollback(doc, operation, fail_at=1):
    # record_for is called after shader/graph changes, before metadata is written.
    previous = {bridge["metadata"](m)["token"]:bridge["metadata"](m) for m in doc.GetMaterials()}
    original = bridge["record_for"]
    calls = 0
    def fail(request,handles):
        nonlocal calls
        calls += 1
        if calls == fail_at:
            raise RuntimeError("after path write")
        return original(request,handles)
    bridge["record_for"] = fail
    try:
        operation()
        assert False, "expected injected error"
    except RuntimeError as exc:
        assert str(exc) == "after path write", str(exc)
    finally:
        bridge["record_for"] = original
    assert calls == fail_at and len(doc.GetMaterials()) == len(previous)
    for mat in doc.GetMaterials():
        after = bridge["metadata"](mat)
        assert previous[after["token"]] == after and bridge["intact_images"](mat,after)


def check_archive_guard(engine, folder):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    doc.SetDocumentPath(folder)
    directory = bridge["tex_dir"](folder)
    content = (root/"eagle/logo.png").read_bytes()
    digest = hashlib.sha256(content).hexdigest()
    changes = []
    for index in range(2):
        maps = {"albedo":str(root/"eagle/logo.png")}
        source = dict(library="A",folder=str(index))
        send(doc,dict(name="Archive"+str(index),engine=engine,maps=maps,source=source,options={}))
        data, = [bridge["metadata"](m) for m in doc.GetMaterials() if m.GetName()=="Archive"+str(index)]
        file = directory/("color"+str(index)+".png")
        file.write_bytes(content)
        changes.append(dict(token=data["token"],maps=maps,source=source,archive={"albedo":file.name},
                            archiveHashes={"albedo":digest}))
    def apply():
        return bridge["resource_command"](doc,dict(resourceAction="apply",root=folder,changes=changes))
    # Same size, different content. Reject the entire batch before touching the first mat.
    file.write_bytes(content[:-1]+bytes([content[-1]^1]))
    try:
        apply()
        assert False, "accepted a changed archive"
    except ValueError as exc:
        assert str(exc)=="resources.changedCopy"
    assert all(not bridge["metadata"](m).get("archive") for m in doc.GetMaterials())
    file.write_bytes(content)
    expect_rollback(doc,apply)
    expect_rollback(doc,apply,2)
    assert apply()["changed"] == 2
    assert doc.DoUndo()
    assert all(not bridge["metadata"](m).get("archive") for m in doc.GetMaterials())
    print("PASS",engine,"reject tampered archive, rollback first and second writes, retry and undo")


def check_links(engine, folder):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    source = dict(library="A", folder="id", size="2K")
    texture = root / "eagle/logo.png"
    other = Path(folder) / "4k.png"
    other.write_bytes(texture.read_bytes())
    req = dict(name="Steel", source=source, engine=engine,
               maps=dict.fromkeys(["albedo","normal","roughness","metallic","ao"],str(texture)),
               options=dict(normal="flipY",roughness="G",metallic="B",ao="R"))
    assert send(doc,req)["action"] == "created"
    mat = doc.GetFirstMaterial()
    mat.SetName("Renamed")
    doc.SetActiveMaterial(mat)
    assert bridge["active_source"](bridge["current_material"](doc))["folder"] == "id"
    for _ in range(5):
        assert send(doc,req)["action"] == "reused"
    assert len(doc.GetMaterials()) == 1
    modified = dict(req, source=dict(source,size="4K"), maps=dict.fromkeys(req["maps"],str(other)))
    choice = send(doc,modified)["choice"]
    assert not choice["exact"] and choice["name"] == "Renamed"
    update = dict(modified,action="update",expected=choice["token"])
    assert send(doc,update)["action"] == "updated"
    assert send(doc,update)["choice"]["reason"] == "stale"
    assert send(doc,modified)["action"] == "reused"
    assert doc.DoUndo()
    assert send(doc,req)["action"] == "reused"
    assert send(doc,update)["action"] == "updated"
    saved = str(Path(folder)/"test.c4d")
    assert c4d.documents.SaveDocument(doc,saved,c4d.SAVEDOCUMENTFLAGS_DONTADDTORECENTLIST,c4d.FORMAT_C4DEXPORT)
    reopened = c4d.documents.LoadDocument(saved,c4d.SCENEFILTER_OBJECTS|c4d.SCENEFILTER_MATERIALS)
    assert reopened is not None
    reopened.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    result = send(reopened,modified)
    assert result.get("action") == "reused",result
    assert send(reopened,dict(modified, action="copy"))["action"] == "copy"
    assert len(reopened.GetMaterials()) == 2
    print("PASS",engine,"reuse, update, undo, save, reopen, copy")


def check_resources(engine, folder):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    doc.SetDocumentPath(folder)
    doc.SetDocumentName("archive.c4d")
    content = (root / "eagle/logo.png").read_bytes()
    original = Path(folder) / "color.png"
    original.write_bytes(content)
    source = dict(library="A", folder="id", items=dict(albedo=["item", len(content), 0]))
    request = dict(name="Archive", source=source, engine=engine, maps=dict(albedo=str(original)), options={})
    assert send(doc, request)["action"] == "created"
    command = bridge["resource_command"]
    scan = dict(resourceAction="scan")
    row, = command(doc, scan)["materials"]
    assert not row["blocked"]
    moved = Path(folder) / "moved.png"
    original.rename(moved)
    change = dict(token=row["token"], maps=dict(albedo=str(moved)), source=source, archive=None)
    apply = dict(resourceAction="apply", root=folder, changes=[change])
    expect_rollback(doc,lambda:command(doc, apply))
    print("PASS",engine,"relink rollback")
    assert command(doc, apply)["changed"] == 1
    row, = command(doc, scan)["materials"]
    assert row["maps"] == change["maps"] and not row["blocked"]
    name = "sb_" + hashlib.sha256(content).hexdigest() + ".png"
    local = Path(folder) / "tex" / name
    local.parent.mkdir()
    local.write_bytes(content)
    change.update(token=row["token"], archive=dict(albedo=name))
    assert command(doc, apply)["changed"] == 1
    archived, = command(doc, scan)["materials"]
    assert archived["archive"] == change["archive"] and not archived["blocked"]
    assert doc.DoUndo()
    assert command(doc, scan)["materials"] == [row]
    assert local.is_file()
    print("PASS", engine, "relink, archive, undo")


def check_variants(engine, folder):
    doc = c4d.documents.BaseDocument()
    doc.SetDocumentPath(folder)
    doc.SetDocumentName("variants.c4d")
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    tool = bridge["oiio_binary"]()
    tex = Path(folder) / "base.jpg"
    rough = Path(folder) / "rough.png"
    image = root / "eagle/logo.png"
    bridge["oiio"](tool, image, "--resize", "2048x1280", "-o", tex)
    bridge["oiio"](tool, image, "--resize", "1600x1600", "-d", "uint16", "-o", rough)
    source = dict(library="A", folder="id", size="2K")
    req = dict(name="Test", source=source, engine=engine,
               maps={"albedo":str(tex), "roughness":str(rough)}, options={})
    assert send(doc, req)["action"] == "created"
    mat = doc.GetFirstMaterial()
    doc.SetActiveMaterial(mat)
    assert bridge["selected_bridge_material"](doc)[0] == mat
    data = bridge["metadata"](mat)
    request, _ = bridge["variant_plan"](folder, data, 1)
    expect_rollback(doc,lambda:bridge["apply_variant"](doc,mat,data["token"],folder,request))
    mat = doc.GetFirstMaterial()
    bridge["apply_variant"](doc, mat, data["token"], folder, request)
    proxy = bridge["metadata"](mat)
    assert bridge["bindings"](mat, proxy, proxy["maps"])
    for role, name in proxy["archive"].items():
        assert name == Path(req["maps"][role]).stem + "_1K.png"
        assert Path(proxy["absolute"][role]) == Path(folder) / "tex" / name
        file = Path(c4d.GenerateTexturePath(folder, name, ""))
        assert file == Path(folder) / "tex" / name
        expected = (1024, 640, "uint8") if role == "albedo" else (1024, 1024, "uint16")
        assert bridge["image_spec"](tool, file)[:3] == expected
    assert send(doc, req)["proxySize"] == 1
    assert "复用 2" in bridge["variant_plan"](folder, proxy, 1)[1]
    restore, _ = bridge["variant_plan"](folder, proxy, 0)
    expect_rollback(doc,lambda:bridge["apply_variant"](doc,mat,proxy["token"],folder,restore))
    print("PASS",engine,"resize and restore rollback")
    mat = doc.GetFirstMaterial()
    bridge["apply_variant"](doc, mat, proxy["token"], folder, restore)
    original = bridge["metadata"](mat)
    assert not original.get("archive") and bridge["bindings"](mat, original, original["maps"])
    assert doc.DoUndo()
    mat = doc.GetFirstMaterial()
    assert bridge["metadata"](mat) == proxy and bridge["bindings"](mat, proxy, proxy["maps"])
    import shutil
    with tempfile.TemporaryDirectory() as moved:
        shutil.copytree(Path(folder)/"tex", Path(moved)/"tex")
        doc.SetDocumentPath(moved)
        command = bridge["resource_command"]
        row = command(doc,dict(resourceAction="scan"))["materials"][0]
        change = dict(token=row["token"], source=row["source"], maps=row["maps"],
                      archive=row["archive"], archiveHashes=row["proxyHashes"], relinkProxy=True)
        assert command(doc,dict(resourceAction="apply",root=moved,changes=[change]))["changed"] == 1
        after = bridge["metadata"](mat)
        assert after["proxy"] == proxy["proxy"] and bridge["bindings"](mat,after,after["maps"])
        assert all(Path(path).parent == Path(moved)/"tex" for path in after["absolute"].values())
        assert doc.DoUndo() and bridge["metadata"](doc.GetFirstMaterial()) == proxy
        print("PASS",engine,"project proxy migration, bindings and undo")
    print("PASS", engine, "1K, cache, binding, resolution, restore, undo")


def check_slots(engine, folder):
    doc = c4d.documents.BaseDocument()
    doc.SetDocumentPath(folder)
    doc.SetDocumentName("slots.c4d")
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    obj = c4d.BaseObject(c4d.Ocube)
    doc.InsertObject(obj)
    req = dict(name="Steel", source=dict(library="A", folder="id", size="4K"), engine=engine,
               maps=dict(albedo=str(root / "eagle/logo.png")), options={})
    send(doc, req)
    mat = doc.GetFirstMaterial()
    sides = []
    for name in ("Top", "Side"):
        tag = obj.MakeTag(c4d.Ttexture)
        tag[c4d.TEXTURETAG_PROJECTION] = c4d.TEXTURETAG_PROJECTION_UVW
        tag[c4d.TEXTURETAG_MATERIAL] = mat
        tag[c4d.TEXTURETAG_RESTRICTION] = name
        sides.append(tag)
    control = bridge["attach_object_tag"](doc, obj)
    assert bridge["attach_object_tag"](doc, obj) == control
    assert bridge["object_context"](doc) == (control, None)
    top, side = sides
    ui = bridge["SurfaceTag"]()
    ui.Init(control)
    def rebuild():
        desc = c4d.Description()
        assert ui.GetDDescription(control, desc, 0)[0]
        # C4D reports hidden buttons in the description too. Verify their
        # parent groups use the layout that actually draws in the inspector.
        groups = {key[0].id:bc for bc, key, _ in desc if key[0].dtype == c4d.DTYPE_GROUP}
        for _, key, parent in desc:
            if key[0].id in bridge["TAG_ACTIONS"]:
                group = groups[parent[0].id]
                assert group[c4d.DESC_DEFAULT] and not group[c4d.DESC_LAYOUTGROUP]
                assert not group[c4d.DESC_TITLEBAR]
        return {key[0].id:bc[c4d.DESC_NAME] for bc, key, _ in desc}
    def field(name):
        return c4d.DescID(c4d.DescLevel(bridge[name], c4d.DTYPE_LONG, 0))
    assert set(bridge["TAG_ACTIONS"]) <= rebuild().keys()
    index = bridge["object_slots"](obj).index(side) + 1
    assert ui.SetDParameter(control, field("SLOT_PICKER"), index, 0)[0]
    assert ui.GetDParameter(control, field("SLOT_PICKER"), 0)[1] == index
    rebuild()
    assert [k for key,k in bridge["RESIZE"].items() if key in ui.view[5]] == [1,2]
    assert bridge["RESTORE"] not in ui.view[5]
    assert bridge["selected_bridge_material"](doc)[0] == mat
    bridge["local_version"](doc, mat, side)
    clone = side[c4d.TEXTURETAG_MATERIAL]
    assert top[c4d.TEXTURETAG_MATERIAL] == mat and clone != mat
    assert side[c4d.TEXTURETAG_RESTRICTION] == "Side"
    data = bridge["metadata"](clone)
    assert data["local"] and bridge["intact_images"](clone, data)
    assert bridge["active_source"](clone)["local"]
    assert send(doc,req)["localSkipped"]
    assert bridge["match_material"](req, doc.GetMaterials(), clone)[1] == mat
    rebuild()
    index = bridge["scene_materials"](control).index(mat) + 1
    assert ui.SetDParameter(control, field("MATERIAL_PICKER"), index, 0)[0]
    pending, bridge["TOOLS"].pending = bridge["TOOLS"].pending, None
    bridge["run_tag_command"](doc, pending)
    assert side[c4d.TEXTURETAG_MATERIAL] == mat and side[c4d.TEXTURETAG_RESTRICTION] == "Side"
    assert doc.DoUndo() and bridge["linked_slot"](control)[c4d.TEXTURETAG_MATERIAL] == clone
    saved = str(Path(folder) / "slots.c4d")
    assert c4d.documents.SaveDocument(doc, saved, c4d.SAVEDOCUMENTFLAGS_DONTADDTORECENTLIST, c4d.FORMAT_C4DEXPORT)
    reopened = c4d.documents.LoadDocument(saved, c4d.SCENEFILTER_OBJECTS | c4d.SCENEFILTER_MATERIALS)
    reopened.SetActiveTag(bridge["controller_for"](reopened.GetFirstObject()))
    assert bridge["object_context"](reopened)[1][c4d.TEXTURETAG_RESTRICTION] == "Side"
    graph, plan = bridge["bindings"](clone, data, data["maps"])
    node, _ = plan[0]
    if graph is None:
        node[c4d.IMAGETEXTURE_FILE] = str(Path(folder) / "custom.png")
    else:
        with graph.BeginTransaction() as tx:
            node.SetPortValue(maxon.Url(str(Path(folder) / "custom.png")))
            tx.Commit()
    assert not bridge["intact_images"](clone, data)
    assert not set(bridge["RESIZE"]).intersection(bridge["tag_view"](control)[5])
    assert bridge["selected_bridge_material"](doc)[1]["source"]["folder"] == "id"
    print("PASS", engine, "slot, selection, independent material, persistence, edited image protection")


def check_auto_tags(engine, folder):
    doc = c4d.documents.BaseDocument()
    doc.SetDocumentPath(folder)
    doc.SetDocumentName("auto.c4d")
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    obj = c4d.BaseObject(c4d.Ocube)
    doc.InsertObject(obj)
    doc.SetActiveObject(obj)
    req = dict(name="Metal", engine=engine, source=dict(library="A",folder="metal",size="4K"),
               maps=dict(albedo=str(root/"eagle/logo.png")), options={})
    def controls():
        return [t for t in obj.GetTags() if bridge["link_field"](t)]
    original = bridge["ensure_controller"]
    def fail_after_tag(*args):
        original(*args)
        raise RuntimeError("injected")
    bridge["ensure_controller"] = fail_after_tag
    try:
        send(doc,dict(req,applyTo=target(doc)[0]))
        raise AssertionError("expected failure")
    except RuntimeError as exc:
        assert str(exc) == "injected", str(exc)
    finally:
        bridge["ensure_controller"] = original
    assert not doc.GetMaterials() and not obj.GetTags()
    print("PASS",engine,"rollback after controller creation")
    assert send(doc,dict(req,applyTo=target(doc)[0]))["applied"]
    control, = controls()
    slot = obj.GetTag(c4d.Ttexture)
    assert bridge["linked_slot"](control) == slot and not doc.GetActiveTags()
    assert doc.DoUndo() and not controls() and not obj.GetTag(c4d.Ttexture)
    assert send(doc, req)["action"] == "created"
    assert not controls()
    mat = doc.GetFirstMaterial()
    slot = obj.MakeTag(c4d.Ttexture)
    slot[c4d.TEXTURETAG_RESTRICTION] = "Top"
    slot[c4d.TEXTURETAG_MATERIAL] = mat
    bridge["ASSIGNMENTS"].poll(doc)
    control, = controls()
    assert bridge["linked_slot"](control) == slot and slot[c4d.TEXTURETAG_RESTRICTION] == "Top"
    assert doc.DoUndo() and not controls()
    bridge["ASSIGNMENTS"].poll(doc)
    assert not controls()
    slot[c4d.TEXTURETAG_RESTRICTION] = ""
    for _ in range(2):
        assert send(doc,dict(req,applyTo=target(doc)[0]))["action"] == "reused"
        assert len(controls()) == 1
    print("PASS", engine, "automatic tag, drag, undo, repeat")



def check_preview(engine, with_tag):
    doc = c4d.documents.BaseDocument()
    doc.GetActiveRenderData()[c4d.RDATA_RENDERENGINE] = engine
    obj = c4d.BaseObject(c4d.Ocube)
    doc.InsertObject(obj)
    doc.SetActiveObject(obj)
    old = c4d.BaseMaterial(c4d.Mmaterial)
    doc.InsertMaterial(old)
    if with_tag:
        tag = obj.MakeTag(c4d.Ttexture)
        tag[c4d.TEXTURETAG_PROJECTION] = c4d.TEXTURETAG_PROJECTION_UVW
        tag[c4d.TEXTURETAG_MATERIAL] = old
    def original():
        tags = [t for t in obj.GetTags() if t.CheckType(c4d.Ttexture)]
        return (len(tags) == 1 and tags[0][c4d.TEXTURETAG_MATERIAL] == old) if with_tag else not tags
    req = dict(name="Steel", source=dict(library="A",folder="id",size="2K"), engine=engine,
               maps={"albedo":str(root/"eagle/logo.png")}, preview="0"*32, step="begin",
               applyTo=target(doc)[0])
    trial = bridge["MaterialPreview"](doc,req)
    trial.step(req)
    assert not bridge["controller_for"](obj)
    assert trial.mat.GetName().startswith("[SB Preview]")
    if with_tag:
        assert tag[c4d.TEXTURETAG_MATERIAL] == old
        assert tag.GetNext() == trial.tag
    with tempfile.TemporaryDirectory() as temp:
        snapshot = str(Path(temp) / "mid-preview.c4d")
        assert c4d.documents.SaveDocument(doc, snapshot, c4d.SAVEDOCUMENTFLAGS_DONTADDTORECENTLIST, c4d.FORMAT_C4DEXPORT)
        opened = c4d.documents.LoadDocument(snapshot, c4d.SCENEFILTER_OBJECTS | c4d.SCENEFILTER_MATERIALS)
        tags = [t for t in opened.GetFirstObject().GetTags() if t.CheckType(c4d.Ttexture)]
        assert len(tags) == 1+int(with_tag)
        saved_mat = tags[-1][c4d.TEXTURETAG_MATERIAL]
        assert not bridge["metadata"](saved_mat)
        command = bridge["resource_command"]
        scan = dict(resourceAction="scan")
        report = command(opened,scan)
        row, = report["savedTrials"]
        recover = dict(row,resourceAction="recover",root=report["root"])
        try:
            command(opened,dict(recover,trialId="invalid"))
            assert False
        except ValueError:
            pass
        assert command(opened,recover)["changed"] == 1
        assert bridge["metadata"](saved_mat)["local"]
        assert not command(opened,scan)["savedTrials"]
        remaining = [t for t in opened.GetFirstObject().GetTags() if t.CheckType(c4d.Ttexture)]
        assert len(remaining)==int(with_tag)
        if with_tag:
            assert remaining[0][c4d.TEXTURETAG_MATERIAL].GetName() == old.GetName()
        assert opened.DoUndo()
        assert command(opened,scan)["savedTrials"] == [row]
        print("PASS saved preview recovery and undo",engine,with_tag)
    for i in range(4):
        trial.step(dict(req,step="show",name=str(i)))
        assert len(doc.GetMaterials()) == 2
        trial.step(dict(req,step="original"))
        assert original()
        trial.step(dict(req,step="resume"))
        assert not original()
    try:
        trial.step(dict(req,step="show",maps={"albedo":"bad.png"}))
        assert False
    except ValueError:
        assert trial.intact()
    assert trial.cancel() and original()
    assert len(doc.GetMaterials()) == 1
    trial = bridge["MaterialPreview"](doc,req)
    trial.step(req)
    controller = bridge["ensure_controller"]
    def crash(*args):
        controller(*args)
        raise RuntimeError("injected keep failure")
    bridge["ensure_controller"] = crash
    try:
        trial.step(dict(req,step="keep"))
        assert False
    except ValueError as error:
        assert str(error) == "preview.keepFailed"
    finally:
        bridge["ensure_controller"] = controller
    assert original() and len(doc.GetMaterials()) == 1 and not bridge["controller_for"](obj)
    print("PASS keep failure rollback",engine,with_tag)
    req["applyTo"] = target(doc)[0]
    trial = bridge["MaterialPreview"](doc,req)
    trial.step(req)
    trial.step(dict(req,step="keep"))
    assert bridge["linked_slot"](bridge["controller_for"](obj)) == obj.GetTag(c4d.Ttexture)
    assert obj.GetTag(c4d.Ttexture)[c4d.TEXTURETAG_MATERIAL] == trial.mat
    assert trial.mat.GetName() == "Steel"
    assert len(doc.GetMaterials()) == 2 and not original()
    assert doc.DoUndo() and original() and len(doc.GetMaterials()) == 1
    req["applyTo"] = target(doc)[0]
    trial = bridge["MaterialPreview"](doc,req)
    trial.step(req)
    other = c4d.BaseObject(c4d.Osphere)
    doc.InsertObject(other)
    other_tag = other.MakeTag(c4d.Ttexture)
    other_tag[c4d.TEXTURETAG_PROJECTION] = c4d.TEXTURETAG_PROJECTION_UVW
    other_tag[c4d.TEXTURETAG_MATERIAL] = trial.mat
    doc.SetActiveObject(other)
    assert trial.cancel() and original()
    assert other_tag[c4d.TEXTURETAG_MATERIAL] == trial.mat and len(doc.GetMaterials()) == 2
    doc.SetActiveObject(obj)
    req["applyTo"] = target(doc)[0]
    for inject in (True,False):
        trial = bridge["MaterialPreview"](doc,req)
        trial.step(req)
        other_tag[c4d.TEXTURETAG_MATERIAL] = trial.mat
        shared = trial.mat
        shared_token = bridge["trial_record"](shared)["token"]
        if inject:
            bridge["ensure_controller"] = crash
            try:
                trial.step(dict(req,step="keep"))
                assert False
            except ValueError as error:
                assert str(error) == "preview.keepFailed"
            finally:
                bridge["ensure_controller"] = controller
        else:
            trial.step(dict(req,step="keep"))
            assert not bridge["metadata"](shared).get("local")
            assert doc.DoUndo()
        assert original() and not bridge["controller_for"](obj)
        # C4D can replace wrappers on undo. Check the actual slot and persistent identity.
        shared = other.GetTag(c4d.Ttexture)[c4d.TEXTURETAG_MATERIAL]
        assert shared and shared.GetDocument() == doc and bridge["metadata"](shared)["token"] == shared_token
        assert shared.GetName() == "Steel" and bridge["metadata"](shared)["local"]
        assert bridge["intact_images"](shared,bridge["metadata"](shared))
        req["applyTo"] = target(doc)[0]
    print("PASS shared preview undo and failure retain other slot",engine,with_tag)
    print("PASS preview",engine,with_tag,"5 switches, compare, failure, restore, keep, undo, shared")


for renderer in (1036219, 1029525):
    if c4d.plugins.FindPlugin(renderer, c4d.PLUGINTYPE_ANY):
        check(renderer)
        check_disconnected(renderer)
        check_rewired(renderer)
        check_preview(renderer, True)
        check_preview(renderer, False)
        with tempfile.TemporaryDirectory() as folder:
            check_links(renderer, folder)
            check_displacement(renderer, folder)
            check_resources(renderer, folder)
            check_archive_guard(renderer, folder)
            check_variants(renderer, folder)
            check_auto_tags(renderer, folder)
            check_slots(renderer, folder)
