// SB_LIBRARY is a local JSON array of {name, filePath, id} read via Eagle MCP.
// Reads archives only. Exports are confined to the test profile.
const fs=require("fs"),path=require("path"),assert=require("node:assert/strict");
module.exports=async function({win,js,snap,wait,work}) {
    const samples=JSON.parse(fs.readFileSync(process.env.SB_LIBRARY,"utf8"));
    const config={
        Woven_Mat_20:null,
        MK_TornFabric_Stencil:["input_selection",3],
        MK_Torn_Fabric_40:["normalintensity",1],
        lemon_skin:["height_position",0.35],
        metal_grill_plain_weave:["luminosity",0.23],
        metal_perforated_hexagons:null,
        metal_wire_mesh_square:null
    };
    const ready=async()=>{
        await wait('!byId("studio-export").disabled');
        await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
    };
    await js('localStorage.setItem("surfaceBridge.engine",process.env.SB_BINARY);'+
        'eagle.dialog.showOpenDialog=async()=>({filePaths:['+JSON.stringify(work)+']});'+
        'window.draws=[];window.bake=Substance.render;Substance.render=async(...a)=>{'+
        'const result=await bake(...a);draws.push(result.files.map(f=>[f.id,f.width,f.height,f.digest]));return result};true');
    const failed=[];
    for(const [name,edit] of Object.entries(config)){
        const sample=samples.find(item=>item.name===name);
        if(!sample)continue;
        try {
            const before=fs.statSync(sample.filePath);
            const start=Date.now();
            await js('draws=[];eagle.item.getSelected=async()=>['+JSON.stringify({...sample,ext:"sbsar"})+'];void runStudio()');
            await wait('byId("studio").open');
            await ready();
            const open=Date.now()-start;
            const initial=await js('draws.at(-1)');
            const dims=[...new Set(initial.map(f=>f[1]+"x"+f[2]))];
            console.log(name,"open",open,"ms",initial.length,dims,await js('byId("studio-status").textContent'));
            if(name==="Woven_Mat_20")assert.ok(dims.includes("4096x4096") && dims.includes("512x512"));
            if(name==="MK_TornFabric_Stencil"){
                assert.ok(await js('!byId("flat-preview").hidden && byId("flat-preview").firstChild.naturalWidth>0'));
            }else assert.ok(await js('byId("flat-preview").hidden && !byId("studio-status").textContent.includes("WebGL")'));
            await snap(name);
            if(edit) {
                if(name==="lemon_skin") await js('byId("studio-channels").open=true;document.querySelector("[data-channel=displacement]").click()');
                const t=Date.now();
                await js('window.knob=document.querySelector("[data-search*='+edit[0]+'] input[type=range]");'+
                    'knob.value='+edit[1]+';knob.dispatchEvent(new Event("input"));true');
                await ready();
                const after=await js('draws.at(-1)');
                const changed=after.filter(f=>initial.find(k=>k[0]===f[0])?.[3]!==f[3]).map(f=>f[0]);
                console.log(name,edit[0],"updated",Date.now()-t,"ms",changed.join(","));
                assert.ok(changed.length);
                if(name==="lemon_skin")assert.ok(await js('!byId("flat-preview").hidden && byId("flat-preview").firstChild.src.includes("height.png")'));
                await snap(name+"_edited");
            }
            if(["MK_TornFabric_Stencil","metal_grill_plain_weave","Woven_Mat_20"].includes(name)){
                const size=name==="Woven_Mat_20"?4096:1024;
                await js('byId("studio-size").value="'+size+'";byId("studio-export").click()');
                await wait('byId("studio-status").textContent.includes("已导出")');
                const folder=fs.readdirSync(work).find(f=>f.startsWith(name+"_"));
                const files=fs.readdirSync(path.join(work,folder));
                assert.equal(files.length,initial.length);
                for(const f of files) {
                    const data=fs.readFileSync(path.join(work,folder,f));
                    assert.equal(data.readUInt32BE(16),size);assert.equal(data.readUInt32BE(20),size);
                }
                console.log(name,size,"export",files.length);
            }
            assert.equal(fs.statSync(sample.filePath).mtimeMs,before.mtimeMs);
        } catch(e) {
            failed.push(name);console.error(name,e.message);await snap(name+"_failed");
        } finally {await js('byId("studio-close").click()');}
    }
    assert.deepEqual(failed,[]);
};
