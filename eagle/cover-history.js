// History belongs to an Eagle library + item ID, even when an item is moved.
const CoverHistory=(()=>{
    const path=require("path"),fs=require("fs"),crypto=require("crypto");
    const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
    const storage=()=>typeof PreviewFolders==="undefined"?require("./preview-folders"):PreviewFolders;
    const message=id=>typeof SurfaceLocale==="undefined"?id:SurfaceLocale.t(`covers.${id}`);
    function paths(key,id) {
        const dir=path.join(storage().root(key),"history");
        if(typeof id!=="string" || !/^[a-z0-9_-]+$/i.test(id))throw Error("Invalid item");
        return {index:path.join(dir,id+".json"),backup:digest=>{
            if(!/^[a-f0-9]{64}$/.test(digest))throw Error(message("damaged"));
            return path.join(dir,digest+".png");
        }};
    }
    function read(key,id) {
        return storage().read(paths(key,id).index,{});
    }
    async function exclusive(key,id,fn) {
        const controller=new AbortController();
        const service=typeof AutoCovers==="undefined"?require("./auto-covers"):AutoCovers;
        try {
            if(!await service.claim(key+":"+id,controller.signal))throw Error(message("busy"));
            return await fn();
        } finally {controller.abort();}
    }
    async function lock(key,item,locked,check) {
        return exclusive(key,item.id,async()=>{
            check();
            const fresh=await eagle.item.getById(item.id);
            if(!fresh || fresh.isDeleted || fresh.filePath!==item.filePath)throw Error(message("protected"));
            check();
            storage().write(paths(key,item.id).index,{...read(key,item.id),locked});
        });
    }
    async function backup(key,id,digest) {
        const file=paths(key,id).backup(digest);
        const bytes=await fs.promises.readFile(file);
        if(hash(bytes)!==digest)throw Error(message("damaged"));
        return {file,bytes};
    }
    // Persist the previous image before calling Eagle, even if the process exits
    // between the thumbnail write and confirmation. Never modify library files.
    async function commit({key,item,bytes,expected,check,validate,manual=false}) {
        return exclusive(key,item.id,async()=>{
            const {current,equivalent,write}=storage();
            check();
            const files=paths(key,item.id),history=read(key,item.id);
            const before={...history};
            if(history.locked)throw Error(message("locked"));
            const digest=hash(bytes);
            const guard=async fresh=>{
                const old=await current(fresh);
                if(old?.hash!==expected)throw Error(message("protected"));
                if(old) {
                    const file=files.backup(old.hash);
                    await fs.promises.mkdir(path.dirname(file),{recursive:true});
                    try {await fs.promises.writeFile(file,old.bytes,{flag:"wx"});}
                    catch(e) {if(e.code!=="EEXIST")throw e;await backup(key,item.id,old.hash);}
                }
                await validate?.();
                const latest=await eagle.item.getById(item.id);
                if(!latest || latest.isDeleted || latest.filePath!==item.filePath || latest.name!==item.name ||
                    JSON.stringify(latest.folders)!==JSON.stringify(item.folders) ||
                    (await current(latest))?.hash!==expected)throw Error(message("protected"));
                check();
                if(old && old.hash!==digest) {
                    history.original=history.original || old.hash;
                    history.previous=old.hash;
                    write(files.index,history);
                }
            };
            try {await StudioCovers.apply(item,null,check,bytes,guard);}
            catch(e) {
                check();
                // A rejected write must not replace a working "previous" link.
                if(history.previous!==before.previous && (await current(item))?.hash===expected)
                    write(files.index,before);
                throw e;
            }
            const result=await current(await eagle.item.getById(item.id));
            if(!await equivalent(result,digest))throw Error(message("failed"));
            check();
            write(files.index,{...history,managed:result.hash,locked:manual});
            return result;
        });
    }
    return {read,lock,commit,backup,exclusive,paths,hash};
})();
if(typeof module!=="undefined")module.exports=CoverHistory;
