const CoverMatcher=(()=>{
    const crypto=require("crypto");
    const image=i=>/^(png|jpe?g|webp)$/i.test(i.ext);
    const archive=i=>/^sbsar$/i.test(i.ext);
    const name=i=>i.name.replace(new RegExp("\\."+i.ext+"$","i"),"").toLowerCase();
    const isPreview=f=>f.name.trim().toLowerCase()==="preview";
    const direct=(i,id)=>!i.isDeleted && i.folders?.includes(id);
    const single=(i,id)=>direct(i,id) && i.folders.length===1;
    const clean=i=>!i.tags?.length && !i.comments?.length && !i.annotation && !i.star && !i.rating;
    function configuration(key,id,rows,organize) {
        const local=rows.filter(i=>direct(i,id));
        const cfg={id,enabled:true,action:crypto.randomUUID(),prior:local.filter(image).map(i=>i.id),existing:{}};
        if(organize)for(const {item,pair} of index(local,id).values()) {
            if(pair && single(pair,id) && clean(pair))cfg.existing[item.id]=pair.id;
        }
        return cfg;
    }
    function index(rows,id,child) {
        const groups=new Map(),result=new Map();
        for(const i of rows) {
            if(!direct(i,id) && !(child && direct(i,child)))continue;
            if(!image(i) && !archive(i))continue;
            const key=name(i);
            if(!key)continue;
            if(!groups.has(key))groups.set(key,{materials:[],local:[],pics:[]});
            const g=groups.get(key);
            if(archive(i)) {if(direct(i,id))g.materials.push(i);}
            else if(child && direct(i,child))g.pics.push(i);
            else g.local.push(i);
        }
        for(const [key,g] of groups) {
            if(g.materials.length!==1 || !single(g.materials[0],id))continue;
            const manual=groups.get(key+"_cover"),item=g.materials[0];
            if(manual?.pics.length && manual.materials.length)continue;
            if(key.endsWith("_cover") && groups.get(key.slice(0,-6))?.materials.length)continue;
            const pics=manual?.pics.length?manual.pics:g.pics;
            if(pics.length>1 || (pics.length && !single(pics[0],child)))continue;
            const pair=g.local.length===1 && !g.pics.length?g.local[0]:null;
            result.set(item.id,{item,pair,pic:pics[0],manual:!!manual?.pics.length,original:g.pics[0]});
        }
        return result;
    }
    // Only exact, one-to-one matches within one logical folder may write unattended.
    // Loose matches remain available for the editor's explicit suggestions.
    const normalize=s=>s.normalize("NFKC").toLowerCase().replace(/[\s_.-]/g,"");
    const looseName=item=>normalize(item.name.replace(/\.(sbsar|png|jpe?g|webp)$/i,""));
    function imageIndex(items) {
        const index=new Map();
        for(const other of items) {
            if(other.isDeleted || !/^(png|jpg|jpeg|webp)$/i.test(other.ext))continue;
            const key=looseName(other);
            if(!index.has(key))index.set(key,[]);
            index.get(key).push(other);
        }
        return index;
    }
    function match(item,others,unfiled=false) {
        const key=looseName(item);
        if(!key) return null;
        const index=Array.isArray(others)?imageIndex(others):others;
        for(const names of [[key],["preview","render","sphere"].map(s=>key+s)]) {
            const found=names.flatMap(k=>index.get(k)||[]).filter(x=>
                x.folders?.some(id=>item.folders?.includes(id)) ||
                (unfiled && item.folders?.length===0 && x.folders?.length===0));
            if(found.length) return found.length===1?found[0]:null;
        }
        return null;
    }
    function automatic(items,rows) {
        const groups=new Map(),plans=new Map();
        for(const row of [...rows,...items]) {
            if(row.isDeleted || !Array.isArray(row.folders))continue;
            for(const id of row.folders.length?row.folders:[""]) {
                if(!groups.has(id))groups.set(id,new Map());
                groups.get(id).set(row.id,row);
            }
        }
        const sources=new Map();
        for(const [id,group] of groups) {
            const members=id?[...group.values()]:[...group.values()].map(i=>({...i,folders:[""]}));
            for(const [aid,{pair}] of index(members,id))if(pair && single(pair,id))sources.set(aid,group.get(pair.id));
        }
        for(const item of items) {
            const source=sources.get(item.id);
            plans.set(item.id,{item,source,file:source?.filePath});
        }
        return plans;
    }
    return {image,archive,name,isPreview,direct,single,clean,configuration,index,automatic,imageIndex,match};
})();
if(typeof module!=="undefined")module.exports=CoverMatcher;
