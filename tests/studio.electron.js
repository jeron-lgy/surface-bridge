// Run with Electron, SB_SAMPLE pointing to ash_wood_parquet_english.sbsar.
// Set SB_INTEGRATION_ZIP to test importing the official archive in an empty profile.
// Alternatively set SB_FIRST_USE=1 for the live Adobe download, without a CLI engine.
// All Eagle calls and project sessions are fixtures. Only the renderer and WebGL are real.
const {app,BrowserWindow}=require("electron");
const fs=require("fs"),path=require("path"),os=require("os");
const work=fs.mkdtempSync(path.join(os.tmpdir(),"SB-studio-"));
app.setPath("userData",path.join(work,"profile"));
const root=path.resolve(__dirname,"../eagle");
const html=fs.readFileSync(path.join(root,"index.html"),"utf8");
const base=require("url").pathToFileURL(root+path.sep).href;
fs.writeFileSync(path.join(work,"test.html"),html.replace("<head>",'<head><base href="'+base+'">').replace('<script src="locale.js">','<script>('+setup.toString()+')()</script><script src="locale.js">'));
function setup(){
    const item={name:"Ash wood parquet",ext:"sbsar",filePath:process.env.SB_SAMPLE,id:"wood"};
    window.eagle={
        app:{locale:"zh_CN",theme:"DARK"},library:{path:"C:/Test.library"},
        item:{getSelected:async()=>[item]},onPluginCreate(f){window.start=f;},
        onThemeChanged(){},onPluginRun(f){window.runStudio=f;},
        dialog:{showOpenDialog:async()=>({filePaths:[require("path").dirname(location.pathname.slice(1))]})}
    };
    if(process.env.SB_AUTO) {
        window.assets=[];window.writes=[];window.renders=[];
        window.queries={folder:0,ids:0};
        eagle.item.get=async q=>{
            if(q.folders)queries.folder++;
            if(q.ids)queries.ids++;
            return assets.filter(x=>(!q.ext || x.ext===q.ext) && (!q.ids || q.ids.includes(x.id)) &&
                (!q.folders || q.folders.every(f=>x.folders.includes(f))));
        };
        eagle.item.getById=async id=>{
            const item=assets.find(x=>x.id===id);
            if(!item)return null;
            return {...item,setCustomThumbnail:async file=>{
                if(!item.thumbnailPath.startsWith(process.env.LOCALAPPDATA+require("path").sep))throw Error("Outside test profile");
                require("fs").copyFileSync(file,item.thumbnailPath,require("fs").constants.COPYFILE_EXCL);
                writes.push(id);return true;
            }};
        };
        eagle.onLibraryChanged=f=>window.changeLibrary=f;
    }
}
async function main() {
    const {width,height}=require("../eagle/manifest.json").main;
    const win=new BrowserWindow({show:!process.env.SB_HEADLESS && !!(process.env.SB_COVERS || process.env.SB_TIMING || process.env.SB_LIBRARY),width,height,useContentSize:true,
        webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    win.webContents.on("console-message",(_,level,message)=>{if(level>1)console.log(message.slice(0,500));});
    const js=code=>win.webContents.executeJavaScript(code);
    const wait=async expr=>{
        for(let i=0;i<1500;i++) {
            if (await js(expr)) return;
            const error=await js('byId("studio-status").dataset.error==="true" && byId("studio-status").textContent');
            if(error) throw Error(error);
            await new Promise(r=>setTimeout(r,100));
        }
        throw Error("Timed out: "+expr+" "+await js('byId("studio-status").textContent'));
    };
    const snap=async file=>{
        if(process.env.SB_HEADLESS && !process.env.SB_SHOTS)return;
        await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
        if (process.env.SB_SHOTS) fs.writeFileSync(path.join(process.env.SB_SHOTS,file+".png"),(await win.webContents.capturePage()).toPNG());
    };
    try {
        await win.loadFile(path.join(work,"test.html"));
        await js('window.byId=id=>document.getElementById(id); EagleOctane.discover=async()=>[];'+
            'process.env.APPDATA=process.env.LOCALAPPDATA='+JSON.stringify(work)+';start({path:'+JSON.stringify(root)+'})');
        if (process.env.SB_PREVIEW_FOLDERS) {
            return await require("./preview-folders.electron")({js,work,root});
        }
        if (process.env.SB_AUTO) {
            return await require("./auto-preview")({js,work});
        }
        if (process.env.SB_COVERS) {
            return await require("./covers-preview")({js,snap,wait,work,root});
        }
        if (process.env.SB_LIBRARY) {
            return await require("./library-preview")({win,js,snap,wait,work});
        }
        if (process.env.SB_TIMING) {
            return await require("./preview-timing")({win,js,snap});
        }
        if (process.env.SB_FIRST_USE) {
            if (process.env.SB_SYSTEM_PROXY) {
                await js('for(const k of Object.keys(process.env)) if(/^(https?|all|no)_proxy$/i.test(k)) delete process.env[k];true');
            }
            await js('process.env.ProgramFiles=process.env.LOCALAPPDATA;process.env.PATH=process.env.SystemRoot+"\\\\System32";'+
                'eagle.dialog.showOpenDialog=()=>{throw Error("Unexpected ZIP picker")};void runStudio()');
            await wait('byId("engine-setup").open');
            await snap("first-use");
            await js('byId("setup-cancel").click()');
            await wait('!byId("studio").open');
            if (await js('IntegrationTools.locate()')) throw Error("Unexpected install");
            await js('void runStudio()');
            await wait('byId("engine-setup").open');
            await js('byId("setup-start").click();byId("setup-cancel").click()');
            await wait('!byId("studio").open');
            if (await js('IntegrationTools.locate()')) throw Error("Download cancel failed");
            await js('void runStudio()');
            await wait('byId("engine-setup").open');
            await js('window.installingTools=byId("setup-start").onclick();true');
            await wait('!byId("setup-progress").hidden || byId("setup-status").dataset.error==="true" || !byId("engine-setup").open');
            console.log(await js('byId("setup-status").textContent'));
            await snap("download");
            await js('installingTools');
            if (await js('byId("engine-setup").open')) throw Error(await js('byId("setup-status").textContent'));
            console.log("First-use prompt, cancellation and one-click installation passed");
        } else if (process.env.SB_INTEGRATION_ZIP) {
            await js('eagle.dialog.showOpenDialog=async()=>({filePaths:[process.env.SB_INTEGRATION_ZIP]});'+
                'byId("tools-install").onclick()');
            const status=await js('byId("tools-status").textContent');
            if (!status.includes("Integration Tools 3.1") || !status.includes(work)) throw Error(status);
            const engine=await js('IntegrationTools.locate()');
            const dll=path.join(path.dirname(engine.exe),"engines","substance_sse2_blend.dll");
            if (!dll.startsWith(work+path.sep)) throw Error("Expected test profile");
            fs.writeFileSync(dll,"damaged");
            if (await js('IntegrationTools.locate()')) throw Error("Damaged runtime accepted");
            await js('byId("tools-install").onclick()');
            if (!(await js('IntegrationTools.locate()'))) throw Error("Repair failed");
            console.log("Independent engine ZIP import and repair passed");
        }
        await js('eagle.dialog.showOpenDialog=async()=>({filePaths:['+JSON.stringify(work)+']});true');
        if(!process.env.SB_FIRST_USE) await js('runStudio()');
        await wait('!byId("studio-export").disabled');
        const independent=process.env.SB_FIRST_USE || process.env.SB_INTEGRATION_ZIP;
        if (independent && !await js('byId("view-tag").textContent.includes("Integration Tools")'))
            throw Error("Wrong preview engine");
        console.log(await js('[byId("fields").children.length,byId("channel-list").children.length,byId("studio-status").textContent]'));
        await snap("material");
        await js('byId("zoom-in").click();byId("param-search").value="wood_roughness";byId("param-search").dispatchEvent(new Event("input"));'+
            'window.range=document.querySelector("[data-search*=wood_roughness] input[type=range]");'+
            'for (const v of [.3,.55,.87]) {range.value=v;range.dispatchEvent(new Event("input"))}');
        await wait('!byId("studio-export").disabled');
        await snap("edited");
        await js('byId("studio-size").value="1024";byId("studio-export").click()');
        await wait('byId("studio-status").textContent.includes("PNG") || byId("studio-status").textContent.includes("已导出")');
        console.log(await js('byId("studio-status").textContent'));
        const exported=fs.readdirSync(work).find(f=>f.startsWith("Ash wood"));
        if(!exported || fs.readdirSync(path.join(work,exported)).length!==9) throw Error("Export failed");
        await js('window.received=[]; EagleOctane.send=async (name,maps,ops,x,y,target)=>{received.push({name,maps,ops,engine:target.session.engine});return {destination:"Test",channels:Object.keys(maps)}};'+
            'EagleOctane.discover=async()=>[1029525,"CYCLES"].map(engine=>({directory:String(engine),session:{engine,doc:"fixture",version:2,mappingVersion:2,originalPathsOnly:true,'+
            'capabilities:{albedo:[""],roughness:[""],ao:[""],metallic:[""],displacement:[""],normal:["","flipY"]}}}));byId("studio-refresh").click()');
        await wait('!byId("studio-send").disabled');
        for (const index of [0,1]) {
            await js('byId("studio-project").selectedIndex='+index+';byId("studio-send").click()');
            await wait('byId("studio-status").textContent.includes("已发送") && !byId("studio-send").disabled');
        }
        const received=await js("received");
        if(received.length!==2 || received[0].engine!==1029525 || received[1].engine!=="CYCLES" ||
            received.some(r=>Object.keys(r.maps).length!==6 || r.ops.normal!=="flipY") ||
            !received[0].maps.albedo || received[0].maps.albedo!==received[1].maps.albedo) throw Error("Send mismatch");
        const recorded=JSON.parse(fs.readFileSync(path.join(path.dirname(received[0].maps.albedo),"material.json")));
        if(+recorded.values.wood_roughness!==.87) throw Error("Stale render");
        if(independent && recorded.engine!=="Integration Tools 3.1.0 CPU") throw Error("Wrong export engine");
        for (const item of recorded.files) {
            const png=fs.readFileSync(path.join(work,exported,item.name));
            if(png.readUInt32BE(16)!==1024 || png.readUInt32BE(20)!==1024 ||
                require("crypto").createHash("sha256").update(png).digest("hex")!==item.digest)
                throw Error("Export mismatch: "+item.name);
        }
        if (process.env.SB_BAKED_FIXTURE) {
            const fixture=process.env.SB_BAKED_FIXTURE, dir=path.dirname(fixture), maps={};
            for(const [role,file] of Object.entries(received[0].maps)) {
                maps[role]=path.join(dir,role+".png");
                fs.copyFileSync(file,maps[role],fs.constants.COPYFILE_EXCL);
            }
            fs.writeFileSync(fixture,JSON.stringify({name:"Test baked wood",maps,options:received[0].ops}),{flag:"wx"});
        }
        console.log("C4D / Blender dispatch fixtures passed",received.map(r=>Object.keys(r.maps)));
        await js('byId("studio-close").click()');
        await js('MaterialEditor.open({name:"PBR",archives:[],groups:[{size:1024,rows:Object.entries(received[0].maps).map(([role,filePath])=>({role,item:{filePath}}))}],checkLibrary(){},onClose(){}})');
        await wait('byId("studio-status").textContent.includes("双击")');
        await snap("pbr");
        await js('byId("studio-close").click()');
        console.log("PBR passed");
        if (process.env.SB_FIRST_USE) {
            await js('void runStudio()');
            await wait('byId("studio").open && !byId("studio-export").disabled || byId("engine-setup").open');
            if(await js('byId("engine-setup").open')) throw Error("Repeated setup prompt");
            console.log("Second open reused the installed engine");
        }
    } catch (err) {
        await snap("failure");throw err;
    } finally {
        await js('if(document.getElementById("studio")?.open) document.getElementById("studio-close").click()').catch(()=>{});
        win.destroy();
    }
}
app.whenReady().then(main).then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
app.on("quit",()=>{try{fs.rmSync(work,{recursive:true,force:true});}catch{}});
