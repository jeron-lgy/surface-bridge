const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("panel registers actions before translation service is available", async () => {
    const root = path.resolve(__dirname, "../eagle");
    const controls = new Map();
    let create, run;
    const doc = {
        documentElement:{dataset:{}},
        querySelectorAll:()=>[],
        getElementById(id) {
            if (!controls.has(id)) controls.set(id,{addEventListener(){}});
            return controls.get(id);
        }
    };
    const context = vm.createContext({
        document:doc, window:{}, i18next:{}, module:{},
        eagle:{
            app:{locale:"zh_CN",theme:"DARK"},
            onPluginCreate(cb){create=cb;}, onThemeChanged(){}, onPluginRun(cb){run=cb;}
        },
        require(name) {
            assert.ok(!name.startsWith("."), "Eagle does not have to resolve relative Node modules from the plugin");
            return require(name);
        }
    });
    vm.runInContext("const t = 'host-defined';", context);
    const html = fs.readFileSync(path.join(root,"index.html"),"utf8");
    for (const [,src] of html.matchAll(/<script src="([^"]+)"/g))
        vm.runInContext(fs.readFileSync(path.join(root,src),"utf8"),context,{filename:src});
    assert.equal(typeof run,"function");
    assert.equal(typeof controls.get("read-again").onclick,"function");
    await create({path:root});
    const version = require("../eagle/manifest.json").version;
    assert.equal(controls.get("release-version").textContent, "Surface Bridge " + version);
    const requests = [];
    context.AbortSignal = AbortSignal;
    context.fetch = async (url,options)=>{
        requests.push(url);
        assert.equal(options.credentials,"omit");
        return {ok:true,json:async()=>({tag_name:"v"+version})};
    };
    const check = controls.get("check-release");
    const status = controls.get("release-status");
    await check.onclick();
    assert.deepEqual(requests,["https://api.github.com/repos/jeron-lgy/surface-bridge/releases/latest"]);
    assert.equal(status.textContent,"已是最新版本。");
    context.fetch = async()=>({ok:true,json:async()=>({tag_name:"v100.10.1"})});
    await check.onclick();
    assert.match(status.textContent,/发现新版本 100\.10\.1/);
    context.fetch = async()=>({ok:false});
    await check.onclick();
    assert.match(status.textContent,/无法检查更新/);
    assert.equal(check.disabled,false);
    let opened;
    context.eagle.shell = {openExternal:url=>{opened=url;}};
    await controls.get("open-releases").onclick();
    assert.equal(opened,"https://github.com/jeron-lgy/surface-bridge/releases");
    assert.equal(vm.runInContext("TextureMaps.definitions.albedo[0]",context),"基础色");
    context.eagle.app.locale="en";
    assert.equal(vm.runInContext("TextureMaps.definitions.albedo[0]",context),"Base color");
});
