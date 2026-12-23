// Simulate arrivals without running the plugin's UI. Only write to the temporary Eagle fixture.
const assert=require("node:assert/strict"),fs=require("fs"),path=require("path");
module.exports=async function({js,work}) {
    const inventory=JSON.parse(fs.readFileSync(process.env.SB_AUTO,"utf8"));
    const archives=inventory.filter(x=>x.ext==="sbsar"),png=inventory.filter(x=>x.ext==="png");
    assert.equal(archives.length,6);assert.equal(png.length,4);
    for(const [i,item] of archives.entries())item.thumbnailPath=path.join(work,i+".png");
    const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    if(process.env.SB_BULK) {
        const count=Number(process.env.SB_BULK),items=[];
        assert.ok(count>0 && count<=1000);
        const sources=png.map((p,i)=>{
            const file=path.join(work,"source"+i+".png");
            fs.copyFileSync(p.filePath,file);
            return file;
        });
        for(let i=0;i<count;i++) {
            const name="Material "+i;
            items.push({...archives[i%archives.length],name,id:"test"+i,thumbnailPath:path.join(work,"out-"+i+".png")},
                {...png[i%png.length],name,id:"png"+i,filePath:sources[i%sources.length]});
        }
        await delay(600);
        await js('window.started=performance.now();window.times=[];window.maxActive=0;window.active=0;'+
            'window.realApply=StudioCovers.apply;StudioCovers.apply=async(...a)=>{maxActive=Math.max(maxActive,++active);'+
            'try{await realApply(...a);times.push(performance.now()-started)}finally{--active}};'+
            'StudioCovers.generate=async()=>{renders.push("unexpected");throw Error("Unexpected bake")};'+
            'assets.push(...'+JSON.stringify(items)+'.map(i=>({...i,importedAt:Date.now()})));true');
        for(let i=0;i<600 && await js("times.length")<count;i++)await delay(250);
        const {writes,renders,times,maxActive,queries}=await js('({writes,renders,times,maxActive,queries})');
        console.log({count:writes.length,first:times[0],p50:times[Math.floor(count/2)],last:times.at(-1),maxActive,queries});
        assert.equal(new Set(writes).size,count);
        assert.equal(renders.length,0);
        assert.ok(maxActive<=3);
        assert.equal(queries.folder,1);
        for(let i=0;i<count;i++){
            const file=fs.readFileSync(path.join(work,"out-"+i+".png"));
            assert.equal(file.readUInt32BE(16),512);
            assert.equal(file.readUInt32BE(20),512);
            if(i>=png.length)assert.ok(file.equals(fs.readFileSync(path.join(work,"out-"+(i%png.length)+".png"))));
        }
        return;
    }
    await js('localStorage.setItem("surfaceBridge.engine",process.env.SB_BINARY);'+
        'window.origGenerate=StudioCovers.generate;StudioCovers.generate=async(...args)=>{renders.push([args[0].id,args[2]]);return origGenerate(...args)};true');
    await delay(1000);
    await js('assets.push(...'+JSON.stringify(archives)+'.map(i=>({...i,importedAt:Date.now()})));true');
    await delay(2600);
    await js('assets.push(...'+JSON.stringify(png)+');true');
    for(let i=0;i<75;i++){
        const [count,status,open]=await js('[writes.length,byId("auto-status").textContent,byId("studio").open || byId("engine-setup").open]');
        assert.equal(open,false);
        if(i%5===0 || count===6)console.log(count,status);
        if(count===6)break;
        await delay(1000);
    }
    const {writes,renders}=await js('({writes,renders})');
    assert.deepEqual(writes.slice(0,4).sort(),archives.filter(x=>png.some(p=>p.name===x.name)).map(x=>x.id).sort());
    assert.deepEqual(writes.sort(),archives.map(x=>x.id).sort());
    assert.deepEqual(renders,archives.filter(x=>!png.some(p=>p.name===x.name)).map(x=>[x.id,"sphere"]));
    for(const item of archives) {
        const bytes=fs.readFileSync(item.thumbnailPath);
        assert.equal(bytes.readUInt32BE(16),512);assert.equal(bytes.readUInt32BE(20),512);
        assert.ok(bytes.length>10000);
    }
    await delay(7000);
    assert.equal(await js("writes.length"),6);
    console.log("Hidden service passed: four paired, two rendered, six writes, no duplicates.");
    const late={...archives[0],id:"late",name:"Late sample",thumbnailPath:path.join(work,"late.png")};
    const protectedItem={...archives[1],id:"protected",name:"Protected"};
    const companion={...png[0],id:"pair",name:late.name};
    const expected=archives.find(x=>x.name===png[0].name);
    await js('StudioCovers.generate=async(...args)=>{const result=await origGenerate(...args);'+
        'assets.push('+JSON.stringify(companion)+');return result};'+
        'assets.push(...'+JSON.stringify([protectedItem,late])+'.map(x=>({...x,importedAt:Date.now()})));true');
    for(let i=0;i<40 && !await js('writes.includes("late")');i++)await delay(1000);
    assert.deepEqual(await js('writes.slice(6)'),["late"]);
    assert.deepEqual(fs.readFileSync(late.thumbnailPath),fs.readFileSync(expected.thumbnailPath));
    console.log("Late PNG won and existing cover was preserved.");
};
