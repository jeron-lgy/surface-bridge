const CoverStore=(()=>{
    const fs=require("fs"),path=require("path"),crypto=require("crypto");
    const hash=data=>crypto.createHash("sha256").update(data).digest("hex");
    const valid=id=>typeof id==="string" && /^[a-z0-9_-]+$/i.test(id);
    function root(key) {
        if(!valid(key))throw Error("Invalid library");
        return path.join(process.env.LOCALAPPDATA,"EagleMaterialBridgeV2","PreviewFolders",key);
    }
    function files(key,id) {
        if(!valid(id))throw Error("Invalid folder");
        const base=path.join(root(key),id);
        return {config:base+".json",state:base+".state.json",undo:base+".undo.json"};
    }
    function read(file,fallback) {
        try {return JSON.parse(fs.readFileSync(file,"utf8"));}
        catch(e) {if(e.code==="ENOENT")return fallback;throw e;}
    }
    function write(file,data) {
        fs.mkdirSync(path.dirname(file),{recursive:true});
        const tmp=file+"."+crypto.randomUUID();
        try {
            const fd=fs.openSync(tmp,"wx");
            try {fs.writeFileSync(fd,JSON.stringify(data));fs.fsyncSync(fd);}
            finally {fs.closeSync(fd);}
            fs.renameSync(tmp,file);
        } finally {if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    }
    async function current(item) {
        const file=await StudioCovers.thumbnail(item);
        if(!file)return null;
        const bytes=await fs.promises.readFile(file);
        return {file,bytes,hash:hash(bytes)};
    }
    // Eagle and Chromium may encode the same pixels into different PNG streams.
    async function equivalent(old,digest) {
        return !!old && (old.hash===digest || hash(await StudioCovers.encodeFile(old.file))===digest);
    }

    return {valid,hash,root,files,read,write,current,equivalent};
})();
if(typeof module!=="undefined")module.exports=CoverStore;
