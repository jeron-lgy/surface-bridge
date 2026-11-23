"""Validate the actual Eagle export directory (Python 3.11+)."""
import json
from pathlib import Path
import re
import tomllib
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "eagle"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def main():
    manifest = json.loads((PLUGIN / "manifest.json").read_text(encoding="utf8"))
    require(manifest["id"] == "e885d998-7a93-46b4-a386-1d4856284b4b", "Eagle UUID changed")
    require(re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"]), "Invalid Eagle version")
    blender = ROOT / "blender"
    metadata = tomllib.loads((blender / "blender_manifest.toml").read_text(encoding="utf8"))
    package = f"packages/{metadata['id']}-{metadata['version']}.zip"
    expected = {"manifest.json", "index.html", "panel.css", "logo.png", "plugin.js", "matching.js",
                "receivers.js", "sender.js", "grid.js", "windows/GridSelection.cs", "packages/EagleOctane.pyp", package}
    expected.add("locale.js")
    languages = manifest["languages"]
    require(manifest["fallbackLanguage"] in languages, "Missing fallback language")
    locale_keys = None
    for lang in languages:
        name = f"_locales/{lang}.json"
        expected.add(name)
        catalog = json.loads((PLUGIN / name).read_text(encoding="utf8"))
        keys = {f"{group}.{key}" for group, strings in catalog.items() for key, value in strings.items() if value}
        require(locale_keys is None or locale_keys == keys, f"Incomplete locale: {lang}")
        locale_keys = keys
    for script in PLUGIN.glob("*.js"):
        for key in re.findall(r'\bt\("([\w.]+)"', script.read_text(encoding="utf8")):
            require(key in locale_keys, f"Missing translation: {key}")
    actual = {p.relative_to(PLUGIN).as_posix() for p in PLUGIN.rglob("*") if p.is_file()}
    require(actual == expected, f"Unexpected or missing Eagle files: {sorted(actual ^ expected)}")
    html = (PLUGIN / manifest["main"]["url"]).read_text(encoding="utf8")
    for asset in [manifest["logo"].lstrip("/"), *re.findall(r'(?:src|href)="([^"]+)"', html)]:
        require(asset in actual, f"Missing UI asset: {asset}")
    c4d = (ROOT / "c4d/EagleOctane/EagleOctane.pyp").read_bytes()
    require(c4d == (PLUGIN / "packages/EagleOctane.pyp").read_bytes(), "C4D receiver differs from source")
    require(re.search(rb"^PLUGIN_ID = 1074746\s*$", c4d, re.M), "Unexpected C4D ID")
    with ZipFile(PLUGIN / package) as archive:
        names = archive.namelist()
        require(sorted(names) == ["__init__.py", "blender_manifest.toml"], "Unexpected Blender ZIP content")
        for name in names:
            # A checkout can normalize text line endings on Windows.
            require(archive.read(name).replace(b"\r\n", b"\n") ==
                    (blender / name).read_bytes().replace(b"\r\n", b"\n"), f"Blender source mismatch: {name}")
    print(f"Surface Bridge {manifest['version']}: {len(actual)} Eagle files verified, Blender {metadata['version']}")


if __name__ == "__main__":
    main()
