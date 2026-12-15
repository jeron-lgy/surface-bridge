"""Exercise the shipped receiver's file worker outside Cinema 4D (Windows, OpenImageIO)."""
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
with patch.dict(sys.modules, c4d=MagicMock()):
    mock = sys.modules["c4d"]
    mock.gui.GeDialog = mock.plugins.CommandData = mock.plugins.MessageData = mock.plugins.TagData = object
    bridge = runpy.run_path(str(ROOT / "c4d/EagleOctane/EagleOctane.pyp"))


class FileWorker(unittest.TestCase):
    def test_restore_checks_named_and_legacy_archive_again_at_commit(self):
        for legacy in (False, True):
            with self.subTest(legacy=legacy), tempfile.TemporaryDirectory() as root:
                directory = bridge["tex_dir"](root)
                digest = bridge["hashlib"].sha256(b"good").hexdigest()
                name = "sb_" + digest + ".png" if legacy else "color.png"
                file = directory / name
                file.write_bytes(b"good")
                data = dict(token="a", maps={"albedo":"color.png"}, options={}, engine=1, source={},
                            proxy=dict(base={"albedo":name},baseHashes=None if legacy else {"albedo":digest}))
                plan = bridge["variant_plan"]
                request, _ = plan(root,data,0)
                file.write_bytes(b"evil")
                with self.assertRaises(ValueError):
                    plan(root,data,0)
                doc = MagicMock()
                doc.GetDocumentPath.return_value = root
                apply = bridge["apply_variant"]
                with patch.dict(apply.__globals__,metadata=lambda _:data,bindings=lambda *_:True):
                    with self.assertRaises(ValueError):
                        apply(doc,MagicMock(),"a",root,request)
                doc.StartUndo.assert_not_called()

    def test_proxy_relink_preserves_base_and_rejects_changed_copy(self):
        with tempfile.TemporaryDirectory() as root:
            directory = bridge["tex_dir"](root)
            file = directory / "stone_2K.png"
            file.write_bytes(b"small")
            digest = bridge["file_hash"](file)
            index = directory / ".SurfaceBridge"
            index.mkdir()
            (index/"old.json").write_text(json.dumps(dict(name=file.name,sha256=digest)))
            data = dict(token="a",source=dict(folder="f"),engine=1,options={},maps=dict(albedo="stone.jpg"),
                        archive=dict(albedo=file.name),absolute=dict(albedo="old/tex/"+file.name),
                        proxy=dict(size=2,base=dict(albedo="stone.jpg")))
            prepare = bridge["prepare_resources"]
            mat = MagicMock()
            with patch.dict(prepare.__globals__,metadata=lambda _:data,bindings=lambda *_:True,material_name=lambda _:"stone"):
                snapshot = bridge["inventory"]([mat],root)
                hashes = snapshot["materials"][0]["proxyHashes"]
                self.assertEqual(hashes,dict(albedo=digest))
                change = dict(token="a",source=data["source"],maps=data["maps"],archive=data["archive"],
                              archiveHashes=hashes,relinkProxy=True)
                req = dict(root=root,changes=[change])
                self.assertEqual(prepare([mat],root,req)[0][1]["proxy"],data["proxy"])
                data["archiveHashes"] = hashes
                file.write_bytes(b"wrong")
                with self.assertRaises(ValueError):
                    prepare([mat],root,req)
                change["archiveHashes"] = dict(albedo=bridge["file_hash"](file))
                with self.assertRaises(ValueError):
                    prepare([mat],root,req)

    def test_shared_file_is_hashed_once_but_checked_for_each_role(self):
        verify = bridge["verify_archive"]
        with tempfile.TemporaryDirectory() as root:
            file = Path(root)/"orm.png"
            file.write_bytes(b"orm")
            digest = bridge["file_hash"](file)
            files = dict(roughness=file, metallic=file)
            hashes = dict.fromkeys(files, digest)
            cache = {}
            counter = MagicMock(wraps=bridge["file_hash"])
            with patch.dict(verify.__globals__, file_hash=counter):
                self.assertEqual(verify(files, hashes, cache), {file:digest})
                with self.assertRaisesRegex(ValueError, "resources.changedCopy"):
                    verify(files, dict(hashes, metallic="0"*64), cache)
            counter.assert_called_once_with(file)

    def test_archive_replaced_after_preflight_stops_before_write(self):
        prepare = bridge["prepare_resources"]
        for legacy in (False, True):
            with self.subTest(legacy=legacy), tempfile.TemporaryDirectory() as root:
                digest = bridge["hashlib"].sha256(b"good").hexdigest()
                name = "sb_" + digest + ".png" if legacy else "color.png"
                file = bridge["tex_dir"](root)/name
                file.write_bytes(b"good")
                data = dict(token="a", source=dict(folder="f"), engine=1, options={}, maps=dict(albedo="color.png"))
                change = dict(token="a", source=data["source"], maps=data["maps"], archive=dict(albedo=name),
                              archiveHashes=None if legacy else dict(albedo=digest))
                doc, mat = MagicMock(), MagicMock()
                doc.GetDocumentPath.return_value = root
                with patch.dict(prepare.__globals__, metadata=lambda _:data, bindings=lambda *_:(None, [])), \
                        patch.dict(sys.modules, maxon=MagicMock()):
                    request = dict(root=root, changes=[change])
                    _, prepared = prepare([mat], root, request)[0]
                    file.write_bytes(b"replaced")
                    with self.assertRaisesRegex(ValueError, "resources.changedCopy"):
                        bridge["update_images"](doc, mat, prepared)
                    doc.AddUndo.assert_not_called()
                    with self.assertRaisesRegex(ValueError, "resources.changedCopy"):
                        prepare([mat], root, request)

    def test_variant_replaced_during_final_binding_check(self):
        apply = bridge["apply_variant"]
        with tempfile.TemporaryDirectory() as root:
            file = bridge["tex_dir"](root)/"rock_1K.png"
            file.write_bytes(b"good")
            req = dict(maps=dict(albedo="rock.png"), archive=dict(albedo=file.name),
                       archiveHashes=dict(albedo=bridge["file_hash"](file)))
            doc = MagicMock()
            doc.GetDocumentPath.return_value = root
            def bindings(*args):
                if doc.StartUndo.called:
                    file.write_bytes(b"changed")
                return None, []
            with patch.dict(apply.__globals__, metadata=lambda _:dict(token="a"), bindings=bindings), \
                    patch.dict(sys.modules, maxon=MagicMock()):
                with self.assertRaisesRegex(ValueError, "resources.changedCopy"):
                    apply(doc, MagicMock(), "a", root, req)
            doc.EndUndo.assert_called_once()
            doc.AddUndo.assert_not_called()
            doc.DoUndo.assert_not_called()

    def test_undo_failure_never_retries_or_undoes_a_previous_edit(self):
        doc = MagicMock()
        doc.StartUndo.return_value = False
        with self.assertRaisesRegex(RuntimeError, "无法开始"):
            with bridge["ImportUndo"](doc):
                self.fail("write started without undo")
        doc.EndUndo.assert_not_called()
        doc.DoUndo.assert_not_called()
        doc.StartUndo.return_value = True
        doc.DoUndo.return_value = False
        with self.assertRaisesRegex(RuntimeError, "自动撤销失败"):
            with bridge["ImportUndo"](doc) as undo:
                undo.AddUndo(mock.UNDOTYPE_CHANGE, MagicMock())
                raise ValueError("write failed")
        doc.EndUndo.assert_called_once()
        doc.DoUndo.assert_called_once()

    def test_import_rollback_only_after_own_record(self):
        run = bridge["import_material"]
        for stage in ("insert","record","controller","update","success"):
            with self.subTest(stage=stage):
                doc, obj, tag, mat = [MagicMock() for _ in range(4)]
                if stage == "insert":
                    doc.InsertMaterial.side_effect = RuntimeError("insert")
                if stage == "record":
                    doc.AddUndo.return_value = False
                controller = MagicMock()
                if stage in ("controller","update"):
                    controller.side_effect = RuntimeError("controller")
                def update(undo, mat, req):
                    undo.AddUndo(mock.UNDOTYPE_CHANGE, mat)
                result = (mat, stage!="update", "updated" if stage=="update" else "created", None, {}, None)
                with patch.dict(run.__globals__,prepare_material=lambda *_:result,metadata=lambda _:dict(token="a"),
                                assignment_target=lambda _:("x",obj,tag),ensure_controller=controller,update_images=update):
                    request = dict(applyTo="x",source=dict(folder="f"))
                    if stage == "success":
                        run(doc,request)
                    else:
                        with self.assertRaises(RuntimeError):
                            run(doc,request)
                doc.EndUndo.assert_called_once()
                self.assertEqual(doc.DoUndo.call_count,int(stage in ("controller","update")))
                self.assertEqual(mat.Remove.call_count,int(stage=="record"))

    def test_sizes_use_source_not_current_proxy(self):
        sizes = bridge["smaller_sizes"]
        self.assertEqual(sizes("4K"), (1, 2))
        self.assertEqual(sizes("6144 px"), (1, 2, 4))
        self.assertEqual(sizes("8K"), (1, 2, 4, 6))
        self.assertEqual(sizes(""), (1, 2, 4, 6))
        self.assertEqual(sizes("1024 px"), ())

    def test_save_before_resize(self):
        panel = bridge["MaterialPanel"]()
        doc, mat = MagicMock(), MagicMock()
        doc.GetDocumentPath.return_value = ""
        doc.GetDocumentName.return_value = "new.c4d"
        panel.last = (doc, mat)
        panel.Timer = MagicMock()
        data = dict(token="chosen")
        host = MagicMock()
        host.documents.GetActiveDocument.return_value = doc
        tools = bridge["MaterialTools"]()
        tools.begin = MagicMock()
        with patch.dict(panel.Command.__globals__, c4d=host, TOOLS=tools,
                        selected_bridge_material=lambda _: (mat, data)), tempfile.TemporaryDirectory() as folder:
            host.CallCommand.return_value = False
            panel.Command(202, None)
            host.CallCommand.assert_called_once_with(12098)
            tools.begin.assert_not_called()

            def save(_):
                doc.GetDocumentPath.return_value = folder
                (Path(folder) / "new.c4d").touch()
                return True

            host.CallCommand.side_effect = save
            panel.Command(202, None)
            tools.begin.assert_called_once_with(doc, 2)
            panel.Command(201, None)
            self.assertEqual(host.CallCommand.call_count, 2)
            tools.begin.assert_called_with(doc, 1)

    def test_locate(self):
        source = dict(folder="M28FO4CH2N5D0", library=bridge["hashlib"].sha256(
            r"c:\my library".encode()).hexdigest())
        library = dict(library={"path":"C:/My Library/"}, folders=[dict(id="root", children=[dict(id=source["folder"])])])
        with patch("urllib.request.build_opener") as client:
            response = client.return_value.open.return_value.__enter__.return_value
            response.read.return_value = json.dumps({"data":library}).encode()
            self.assertEqual(bridge["eagle_folder_url"](source), "eagle://folder/M28FO4CH2N5D0")
            for change in [dict(folder="bad/path"), dict(folder="gone"), dict(library="other")]:
                with self.assertRaises(ValueError):
                    bridge["eagle_folder_url"]({**source, **change})

    def test_eagle_image(self):
        source = dict(folder="A", library=bridge["hashlib"].sha256(r"c:\library".encode()).hexdigest(),
                      items={"albedo":["color", 42, 1]})
        folder = {"id":"A","coverId":"sphere"}
        rows = {"sphere":{"id":"sphere"}, "color":{"id":"color"}}
        def load(url, timeout):
            data = ({"library":{"path":r"C:\Library"},"folders":[folder]} if url.endswith("/library/info")
                    else rows[url.split("=")[-1]])
            response = MagicMock()
            response.__enter__.return_value.read.return_value = json.dumps({"data":data}).encode()
            return response
        with patch("urllib.request.build_opener") as client:
            client.return_value.open.side_effect = load
            locate = bridge["eagle_folder_url"]
            self.assertEqual(locate(source, True), "eagle://item/sphere")
            self.assertEqual(locate(source), "eagle://folder/A")
            rows["sphere"]["isDeleted"] = True
            self.assertEqual(locate(source, True), "eagle://item/color")
            rows["color"]["isDeleted"] = True
            self.assertEqual(locate(source, True), "eagle://folder/A")

    def test_unsaved_and_invalid(self):
        for args in [("", {}, 1), (str(ROOT), {}, 5)]:
            with self.assertRaises(ValueError):
                bridge["variant_plan"](*args)

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_variants(self):
        try:
            tool = bridge["oiio_binary"]()
        except RuntimeError as exc:
            self.skipTest(str(exc))
        run, spec = bridge["oiio"], bridge["image_spec"]
        plan = bridge["variant_plan"]
        with tempfile.TemporaryDirectory(prefix="SB 贴图 # ") as temp:
            root = Path(temp)
            image = root / "8K 原图.png"
            run(tool, "--pattern", "checker", "8192x4096", "4", "-d", "uint16", "-o", image)
            before = bridge["file_hash"](image)
            data = dict(maps=dict(albedo=str(image), roughness=str(image)),
                        options={}, source={"folder":"A"}, engine=1029525)
            current = data
            for size in [1, 2, 4, 6, 1]:
                current, note = plan(temp, current, size)
                self.assertEqual(current["archive"]["roughness"],current["archive"]["albedo"])
                output = root / "tex" / current["archive"]["albedo"]
                self.assertEqual(output.name, f"8K 原图_{size}K.png")
                self.assertEqual(spec(tool, output), (size*1024,size*512,"uint16",("R","G","B","A")))
                print(size, spec(tool, output), note)
            self.assertIn("复用 1",note)
            restored, _ = plan(temp, current, 0)
            self.assertEqual(restored["maps"],data["maps"])
            self.assertFalse(restored["archive"])
            self.assertEqual(before,bridge["file_hash"](image))
            output.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                plan(temp, current, 1)
            self.assertEqual(output.read_bytes(), b"changed")

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_archived_exr(self):
        try:
            tool = bridge["oiio_binary"]()
        except RuntimeError as exc:
            self.skipTest(str(exc))
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            directory = bridge["tex_dir"](temp)
            exr = root / "normal.exr"
            bridge["oiio"](tool,"--pattern","checker","2048x512","3","-d","half","-o",exr)
            actual = directory / ("sb_" + bridge["file_hash"](exr) + ".exr")
            exr.rename(actual)
            data = dict(maps=dict(normal=str(exr)), archive=dict(normal=actual.name),
                        options={}, source={"folder":"A"}, engine=1036219)
            existing = directory / "normal_1K.exr"
            existing.write_bytes(b"unrelated")
            proxy, _ = bridge["variant_plan"](temp, data, 1)
            self.assertEqual(proxy["archive"]["normal"], "normal_02_1K.exr")
            self.assertEqual(existing.read_bytes(), b"unrelated")
            self.assertEqual(bridge["image_spec"](tool,directory/proxy["archive"]["normal"])[:3],
                             (1024,256,"half"))
            restored, _ = bridge["variant_plan"](temp,proxy,0)
            self.assertEqual(restored["archive"],data["archive"])


if __name__ == "__main__":
    unittest.main()
