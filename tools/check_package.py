"""Validate the Eagle source directory or a final .eagleplugin (Python 3.11+)."""
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile
import tomllib
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "eagle"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def validate(plugin):
    manifest = json.loads((plugin / "manifest.json").read_text(encoding="utf8"))
    require(manifest["id"] == "e885d998-7a93-46b4-a386-1d4856284b4b", "Eagle UUID changed")
    require(re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"]), "Invalid Eagle version")
    blender = ROOT / "blender"
    metadata = tomllib.loads((blender / "blender_manifest.toml").read_text(encoding="utf8"))
    package = f"packages/{metadata['id']}-{metadata['version']}.zip"
    expected = {"manifest.json", "index.html", "panel.css", "logo.png", "plugin.js", "matching.js",
                "receivers.js", "sender.js", "grid.js", "windows/GridSelection.cs", "packages/EagleOctane.pyp", package}
    expected.update({"locale.js", "resources.js", "picker.js"})
    expected.update({"material-plan.js", "material-editor.js", "material-viewer.js", "sbsar.js","integration-tools.js",
                     "studio-models.js", "studio-covers.js", "cover-history.js", "cover-store.js", "cover-matcher.js", "cover-undo.js", "auto-covers.js", "preview-folders.js", "preview-scheduler.js", "preview-settings.js", "maintenance.js", "vendor/drape.bin",
                     "vendor/three.js", "vendor/three-LICENSE.txt", "vendor/7zr.exe"})
    expected.update({"engine-installer.js", "eagle-selection.js", "cover-panel.js", "material-controls.js"})
    require((plugin/"vendor/drape.bin").stat().st_size == 73*73*6, "Invalid cloth mesh")
    require(manifest["main"].get("serviceMode") is True, "Automatic Eagle covers require serviceMode")
    require(hashlib.sha256((plugin / "vendor/7zr.exe").read_bytes()).hexdigest() ==
            "256feca8e274e5da655e2a284fabafd9f554365eb164862089dacd4e8276d282", "Unexpected 7zr binary")
    res = ROOT / "c4d/EagleOctane/res"
    require((res / "description/Tsurfacebridge.res").is_file(), "Missing C4D tag resource")
    registry = "packages/c4d-resources.json"
    expected.add(registry)
    history = json.loads((plugin / registry).read_text(encoding="utf8"))
    hashes = {}
    for file in res.rglob("*"):
        if file.is_file():
            name = "packages/res/" + file.relative_to(res).as_posix()
            expected.add(name)
            require((plugin / name).read_bytes() == file.read_bytes(), "C4D resource mismatch " + name)
            hashes[file.relative_to(res).as_posix()] = hashlib.sha256(file.read_text(encoding="utf8").encode()).hexdigest()
    require(history.get(manifest["version"]) == hashes, "Versioned C4D resource hashes missing or stale")
    languages = manifest["languages"]
    require(manifest["fallbackLanguage"] in languages, "Missing fallback language")
    locale_keys = None
    for lang in languages:
        name = f"_locales/{lang}.json"
        expected.add(name)
        catalog = json.loads((plugin / name).read_text(encoding="utf8"))
        keys = {f"{group}.{key}" for group, strings in catalog.items() for key, value in strings.items() if value}
        require(locale_keys is None or locale_keys == keys, f"Incomplete locale: {lang}")
        locale_keys = keys
    for script in plugin.glob("*.js"):
        for key in re.findall(r'\bt\("([\w.]+)"', script.read_text(encoding="utf8")):
            require(key in locale_keys, f"Missing translation: {key}")
    actual = {p.relative_to(plugin).as_posix() for p in plugin.rglob("*") if p.is_file()}
    require(actual == expected, f"Unexpected or missing Eagle files: {sorted(actual ^ expected)}")
    html = (plugin / manifest["main"]["url"]).read_text(encoding="utf8")
    for key in re.findall(r'data-i18n(?:-placeholder)?="([^"]+)"', html):
        require(key in locale_keys, f"Missing UI translation: {key}")
    for asset in [manifest["logo"].lstrip("/"), *re.findall(r'(?:src|href)="([^"]+)"', html)]:
        require(asset in actual, f"Missing UI asset: {asset}")
    c4d = (ROOT / "c4d/EagleOctane/EagleOctane.pyp").read_bytes()
    require(c4d == (plugin / "packages/EagleOctane.pyp").read_bytes(), "C4D receiver differs from source")
    require(re.search(rb"^PLUGIN_ID = 1074746\s*$", c4d, re.M), "Unexpected C4D ID")
    version = re.search(rb'^RECEIVER_VERSION = "([^"]+)"', c4d, re.M)
    require(version and version.group(1).decode() == manifest["version"], "C4D and Eagle versions differ")
    with ZipFile(plugin / package) as archive:
        names = archive.namelist()
        require(sorted(names) == ["__init__.py", "blender_manifest.toml"], "Unexpected Blender ZIP content")
        for name in names:
            # A checkout can normalize text line endings on Windows.
            require(archive.read(name).replace(b"\r\n", b"\n") ==
                    (blender / name).read_bytes().replace(b"\r\n", b"\n"), f"Blender source mismatch: {name}")
    if plugin != PLUGIN:
        for name in expected:
            require((plugin / name).read_bytes() == (PLUGIN / name).read_bytes(), f"Export differs from source: {name}")
    print(f"Surface Bridge {manifest['version']}: {len(actual)} Eagle files verified, Blender {metadata['version']}")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        validate(PLUGIN)
    else:
        require(len(sys.argv) == 2, "Usage: check_package.py [package.eagleplugin]")
        with ZipFile(sys.argv[1]) as archive, tempfile.TemporaryDirectory() as folder:
            members = archive.namelist()
            files = [name for name in members if not name.endswith("/")]
            require(len(files) == len({name.casefold() for name in files}), "Duplicate archive member")
            for name in members:
                require(not Path(name).drive and not Path(name).is_absolute() and
                        chr(92) not in name and ".." not in Path(name).parts, f"Invalid archive path: {name}")
            archive.extractall(folder)
            validate(Path(folder))
