"""Build a verified Eagle plugin and checksum without changing installed plugins."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from check_package import PLUGIN, ROOT, validate


def build(destination):
    validate(PLUGIN)
    version = json.loads((PLUGIN/"manifest.json").read_text(encoding="utf8"))["version"]
    destination.mkdir(parents=True, exist_ok=True)
    output = destination / f"Surface-Bridge-{version}.eagleplugin"
    with tempfile.TemporaryDirectory() as temp:
        candidate = Path(temp)/output.name
        with ZipFile(candidate, "x") as archive:
            for path in sorted(PLUGIN.rglob("*")):
                if path.is_file():
                    entry = ZipInfo(path.relative_to(PLUGIN).as_posix())
                    entry.create_system = 3
                    entry.external_attr = 0o100644 << 16
                    archive.writestr(entry,path.read_bytes(),compress_type=ZIP_DEFLATED,compresslevel=9)
        subprocess.run([sys.executable,"-B",ROOT/"tools/check_package.py",candidate],check=True)
        content = candidate.read_bytes()
    digest = hashlib.sha256(content).hexdigest()
    checksum = output.with_suffix(".eagleplugin.sha256")
    line = (digest+"  "+output.name+"\n").encode("ascii")
    for target,data in ((output,content),(checksum,line)):
        if target.exists() and target.read_bytes()!=data:
            raise SystemExit(f"Refusing to replace a different file: {target}")
    for target,data in ((output,content),(checksum,line)):
        if not target.exists():
            with target.open("xb") as stream:
                stream.write(data)
    print(output,digest)


if __name__ == "__main__":
    if len(sys.argv)!=2:
        raise SystemExit("Usage: python -B tools/build_package.py <output-directory>")
    build(Path(sys.argv[1]).resolve())
