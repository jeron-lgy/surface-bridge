"""Run the shipped JS installer in a disposable profile using two real Eagle packages."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
PREVIOUS_SHA256 = "da549897ef524ff8cd43298424790fce7d53765cbc1008490f30d755110e1859"


def check(previous, current):
    if hashlib.sha256(previous.read_bytes()).hexdigest() != PREVIOUS_SHA256:
        raise ValueError("Expected the published Surface Bridge 1.5.1 package")
    subprocess.run([sys.executable, "-B", ROOT / "tools/check_package.py", current], check=True)
    with tempfile.TemporaryDirectory(prefix="Surface Bridge 验收 ") as temp:
        work = Path(temp)
        for name, archive in (("old", previous), ("new", current)):
            with ZipFile(archive) as package:
                package.extractall(work / name)
        subprocess.run(["node", "-e", r"""
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const old = require("./old/receivers"), next = require("./new/receivers");
const app = {name:"Cinema 4D 2027", profiles:[]};
const root = path.resolve("new"), previous = path.resolve("old");
const dir = path.resolve("用户配置","plugins");
async function verify(base, folder) {
    async function tree(dir) {
        const rows = [];
        for (const entry of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
            const name=path.join(dir,entry.name);
            rows.push([entry.name,entry.isDirectory()?await tree(name):await fs.readFile(name)]);
        }
        return rows;
    }
    assert.deepEqual(await fs.readFile(path.join(folder,"EagleOctane.pyp")),await fs.readFile(path.join(base,"packages","EagleOctane.pyp")));
    assert.deepEqual(await tree(path.join(folder,"res")),await tree(path.join(base,"packages","res")));
}
(async()=>{
    const fresh=await next.planInstall(app,path.resolve("empty","plugins"),root);
    assert.equal(fresh.status,"missing");
    await next.install(fresh,root);
    await verify(root,fresh.tree);
    console.log("PASS clean C4D installation from exported package");
    await old.install(await old.planInstall(app,dir,previous),previous);
    const upgrade=await next.planInstall(app,dir,root);
    assert.equal(upgrade.previous,"1.5.1");
    assert.equal(upgrade.status,"update");
    await verify(previous,upgrade.tree);
    const backup=await next.install(upgrade,root);
    await verify(root,upgrade.tree);
    assert.equal(await next.installationStatus(app,dir,root),"current");
    console.log("PASS 1.5.1 to "+upgrade.version+" and idempotent recheck");
    await verify(previous,path.join(backup,"EagleOctane"));
    await fs.rename(upgrade.tree,path.resolve("aside"));
    await fs.cp(path.join(backup,"EagleOctane"),upgrade.tree,{recursive:true});
    await verify(previous,upgrade.tree);
    assert.equal(await old.installationStatus(app,dir,previous),"current");
    console.log("PASS complete original receiver and tag resources restored");
})().catch(error=>{console.error(error);process.exitCode=1});
"""], cwd=work, env=dict(os.environ, LOCALAPPDATA=str(work/"local"), APPDATA=str(work/"roaming")), check=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: python tests/package_upgrade.py <published-1.5.1> <candidate>")
    check(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
