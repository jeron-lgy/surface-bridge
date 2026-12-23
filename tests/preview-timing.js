// Run tests/studio.electron.js with SB_TIMING pointing to the installed engine executable.
// SB_SAMPLE = ash_wood_parquet_english.sbsar. Only the isolated harness is instrumented.
module.exports=async function benchmark({win,js,snap}) {
    await js('('+instrument.toString()+')()');
    const runs=[];
    for(const [label,values] of Object.entries({
        initial:[],glossy:[.1],matte:[.9],repeat:[.1],rapid:[.2,.6,.35,.9],interrupt:[.25,.1],
        rapidNew:[.4,.67,.21,.81],interruptNew:[.72,.32],reset:"reset",preset:"preset",restore:"reset"
    })){
        const data=await js('('+measure.toString()+')('+JSON.stringify(values)+','+label.startsWith("interrupt")+')');
        await snap(label);
        const screenshot=await win.webContents.capturePage(data.rect);
        const pixels=screenshot.toBitmap();
        const changed=runs.length?diff(pixels,runs[1]?.pixels || runs[0].pixels):0;
        const row={label,...data.timing,changedPixels:changed,...data.maps};
        console.log(JSON.stringify(row));
        runs.push({pixels,row});
    }
    if(!runs[2].row.changedPixels || runs[1].row.roughness===runs[2].row.roughness ||
        runs[1].row.basecolor!==runs[2].row.basecolor || runs[1].row.roughness!==runs[3].row.roughness ||
        runs[4].row.roughness!==runs[2].row.roughness || runs[5].row.roughness!==runs[1].row.roughness)
        throw Error("Unexpected material update");
    if(!runs[3].row.cached || !runs[4].row.cached || !runs[8].row.cached || !runs[10].row.cached || runs[6].row.calls!==1 ||
        runs[0].row.basecolor===runs[9].row.basecolor ||
        [8,10].some(i=>runs[0].row.roughness!==runs[i].row.roughness || diff(runs[0].pixels,runs[i].pixels)))
        throw Error("Cache, preset or reset mismatch");
    await js('byId("studio-close").click()');
};
function diff(a,b){
    let changed=0;
    if(a.length!==b.length) throw Error("Canvas size changed");
    for(let i=0;i<a.length;i+=4)
        if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>3) changed++;
    return changed;
}
function instrument(){
    localStorage.setItem("surfaceBridge.engine",process.env.SB_TIMING);
    const net=require("net"), connect=net.createConnection;
    net.createConnection=function(...args){
        const socket=connect.apply(this,args);
        if(args[0].host==="127.0.0.1" && window.probe) {
            const sample=window.probe;
            socket.once("data",()=>{sample.firstReply??=performance.now();});
        }
        return socket;
    };
    const original=Substance.render;
    Substance.render=async function(...params) {
        const sample=window.probe;
        sample.count++;
        sample.begin=performance.now();
        sample.firstReply=null;
        const result=await original(...params);
        sample.end=performance.now();
        sample.cached=!!result.cached;
        sample.maps=Object.fromEntries(result.files.filter(f=>["roughness","basecolor"].includes(f.id))
            .map(f=>[f.id,f.digest.slice(0,12)]));
        return result;
    };
}
async function measure(values,interrupt){
    const probe=window.probe={count:0}, time=()=>performance.now();
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    let start=time();
    if(!values.length) await runStudio();
    else if(values==="reset") byId("param-reset").click();
    else if(values==="preset") {
        byId("preset").value="Crown Cut";
        byId("preset").dispatchEvent(new Event("change"));
    } else {
        const slider=document.querySelector("[data-search*=wood_roughness] input[type=range]");
        for(const [i,v] of values.entries()){
            if(i) await wait(interrupt?650:55);
            start=time();
            slider.value=v;
            slider.dispatchEvent(new Event("input",{bubbles:true}));
        }
    }
    while(byId("studio-export").disabled){
        const status=byId("studio-status");
        if(status.dataset.error==="true" || time()-start>65000) throw Error(status.textContent);
        await wait(10);
    }
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
    const end=time(), rect=document.querySelector("#surface canvas").getBoundingClientRect();
    const ms=Math.round;
    return {timing:{calls:probe.count,cached:probe.cached,pre:ms(probe.begin-start),
        toEngineReply:probe.firstReply?ms(probe.firstReply-probe.begin):null,
        bakeAndRead:ms(probe.end-(probe.firstReply??probe.begin)),display:ms(end-probe.end),total:ms(end-start)},
        maps:probe.maps,rect:{x:ms(rect.x),y:ms(rect.y),width:ms(rect.width),height:ms(rect.height)}};
}
