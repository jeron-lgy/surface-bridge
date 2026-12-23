// Read-only Eagle MCP sample inventory. Redirect all writes to the disposable test profile.
const fs=require("fs"),path=require("path"),assert=require("node:assert/strict");
module.exports=async function({js,snap,wait,work,root}) {
    const samples=JSON.parse(fs.readFileSync(process.env.SB_COVERS,"utf8"));
    samples.sort((a,b)=>Number(b.name.includes("SPF553"))-Number(a.name.includes("SPF553")));
    const archives=samples.filter(x=>x.ext==="sbsar");
    assert.equal(archives.length,6);
    for(const [i,item] of archives.entries()) item.thumbnailPath=path.join(work,i+".png");
    const ready='!byId("studio-export").disabled';
    await js('localStorage.setItem("surfaceBridge.engine",process.env.SB_BINARY);'+
        'window.samples='+JSON.stringify(samples)+';window.pluginRoot='+JSON.stringify(root)+';'+
        'eagle.item.getSelected=eagle.item.get=async()=>samples;'+
        'eagle.folder={getById:async id=>({id,name:"Textiles",children:[]})};'+
        'window.count=0;window.bake=Substance.render;Substance.render=(...a)=>{count++;return bake(...a)};'+
        'eagle.item.getById=async id=>{const item=samples.find(x=>x.id===id);return {...item,setCustomThumbnail:async file=>{'+
        'require("fs").copyFileSync(file,item.thumbnailPath);return true}}};window.started=performance.now();void runStudio()');
    await wait('!byId("studio-reference").hidden && byId("studio-reference").firstChild!==null');
    console.log("Initial reference visible (ms)",await js("performance.now()-started"));
    await snap("reference");
    await wait(ready);
    console.log("Interactive (ms)",await js("performance.now()-started"));
    for(const name of ["sphere","shader","cloth"]) {
        await js('byId("studio-model").value="'+name+'";byId("studio-model").dispatchEvent(new Event("change"));true');
        await snap(name);
    }
    assert.equal(await js("count"),1);
    await js('byId("show-reference").click()');
    assert.equal(await js('byId("studio-reference").hidden'),false);
    await js('byId("show-reference").click()');
    assert.equal(await js('byId("studio-reference").hidden'),true);
    await js('byId("studio-covers").click()');
    await wait('!byId("covers-uniform").disabled');
    const status=()=>js('byId("covers-note").textContent');
    assert.ok(await js('document.querySelector("#covers-rows select").innerText.includes("当前视角")'));
    console.log(await status());
    assert.equal(await js('Array.from(document.querySelectorAll("#covers-rows select")).filter(x=>!x.value).length'),2);
    await js('byId("covers-prepare").click()');
    await wait('!byId("covers-uniform").disabled');
    await snap("covers");
    assert.equal(await js('byId("covers-apply").disabled'),false,await js('byId("covers-rows").innerText'));
    const missing=archives.findIndex(x=>!samples.some(y=>y.ext==="png" && x.name===y.name));
    await js('byId("covers-close").click();byId("studio-source").selectedIndex='+missing+';byId("studio-source").dispatchEvent(new Event("change"));true');
    await wait('!byId("studio-reference").hidden && byId("studio-reference").firstChild!==null');
    assert.match(await js('byId("studio-reference").firstChild.src'),/PreviewCovers/);
    await snap("cached");
    await wait(ready);
    await js('byId("studio-covers").click()');
    await wait('!byId("covers-apply").disabled');
    await js('byId("covers-uniform").click();byId("covers-prepare").click()');
    await wait('!byId("covers-uniform").disabled');
    assert.equal(await js('byId("covers-apply").disabled'),false,await js('byId("covers-rows").innerText'));
    await snap("uniform");
    await js('byId("covers-apply").click();byId("covers-pause").click()');
    await wait('byId("covers-pause").textContent==="继续" && byId("covers-rows").innerText.includes("已写入")');
    assert.equal(archives.filter(x=>fs.existsSync(x.thumbnailPath)).length,1);
    await js('byId("covers-stop").click()');
    await wait('!byId("covers-apply").disabled');
    assert.equal(archives.filter(x=>fs.existsSync(x.thumbnailPath)).length,1);
    await js('byId("covers-apply").click()');
    await wait('byId("covers-note").textContent.endsWith(" 6")');
    console.log("Pause and cancel left exactly one confirmed write");
    console.log(await status());
    for(const x of archives)assert.ok(fs.statSync(x.thumbnailPath).size>10000);
    await js('byId("covers-close").click();byId("studio-covers").click()');
    await wait('byId("covers-rows").children.length===6 && byId("covers-note").textContent.includes("已选")');
    assert.ok(await js('byId("covers-apply").disabled && !document.querySelector("#covers-rows input:checked")'));
    const first=archives[0],original=fs.readFileSync(first.thumbnailPath);
    await js('window.card=document.querySelector("#covers-rows article");'+
        'window.action=card.querySelector(".cover-actions").children;'+
        'eagle.dialog.showOpenDialog=async()=>({filePaths:[require("path").join(pluginRoot,"logo.png")]});action[0].click()');
    await wait('!byId("covers-apply").disabled');
    assert.ok(await js('!card.querySelector("img").hidden && card.querySelector("input").checked'));
    await snap("replace-cover");
    await js('byId("covers-apply").click()');
    await wait('!byId("covers-close").disabled');
    assert.ok(!fs.readFileSync(first.thumbnailPath).equals(original),await status());
    assert.ok(await js('card.querySelector("select").disabled && action[0].disabled'));
    await js('action[1].click()');
    await wait('!card.querySelector("select").disabled');
    await js('window.restore=card.querySelector("select");restore.value=restore.querySelector("option[data-backup]").value;'+
        'restore.dispatchEvent(new Event("change"));byId("covers-apply").click()');
    await wait('!byId("covers-close").disabled');
    assert.ok(fs.readFileSync(first.thumbnailPath).equals(original));
    console.log("Manual image, lock, unlock and byte-exact restore passed");
    await js('window.currentCard=Array.from(document.querySelectorAll("#covers-rows article"))'+
        '.find(el=>el.querySelector("select").innerText.includes("当前视角"));'+
        'window.live=currentCard.querySelector("select");live.value=Array.from(live.options)'+
        '.find(o=>o.textContent.includes("当前视角")).value;live.dispatchEvent(new Event("change"));true');
    assert.ok(await js('currentCard.querySelector("input").checked && !byId("covers-apply").disabled'));
    await js('byId("covers-apply").click()');
    await wait('!byId("covers-close").disabled');
    assert.ok(await js('live.disabled && currentCard.innerText.includes("已写入")'));
    console.log("Current camera applied to an existing cover");
    if(process.env.SB_EMBEDDED) {
        const item=JSON.parse(fs.readFileSync(process.env.SB_EMBEDDED,"utf8")).find(x=>x.name==="lemon_skin");
        assert.equal(await js('StudioCovers.find('+JSON.stringify(item)+',pluginRoot,"cloth",[]).then(x=>x?.source)'),"embedded");
    }
    console.log("Covers passed");
};
