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
    assert.equal(vm.runInContext("TextureMaps.definitions.albedo[0]",context),"基础色");
    context.eagle.app.locale="en";
    assert.equal(vm.runInContext("TextureMaps.definitions.albedo[0]",context),"Base color");
});
