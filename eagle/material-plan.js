const MaterialPlan = (() => {
    const textures = typeof TextureMaps === "undefined" ? require("./matching") : TextureMaps;
    const isArchive = item => !item.isDeleted && /\.sbsar$/i.test(item.filePath || "."+item.ext);
    function sources(rows) {
        const archives = rows.filter(r=>isArchive(r.item)).map(r=>r.item);
        const groups = textures.resolutionGroups(rows).filter(g=>g.roles.length);
        return {archives,groups};
    }
    const roles = {
        basecolor:"albedo", albedo:"albedo", diffuse:"albedo", diffusecolor:"albedo",
        normal:"normal", normalgl:"normal", normaldx:"normalDX", metallic:"metallic", metalness:"metallic",
        roughness:"roughness", glossiness:"gloss", gloss:"gloss", opacity:"opacity", transparency:"transparency",
        ambientocclusion:"ao", ao:"ao", displacement:"displacement", height:"displacement", bump:"bump",
        specular:"specular", orm:"orm", rma:"rma", mra:"mra", metallicroughness:"metallicRoughness"
    };
    const key = name => String(name).toLowerCase().replace(/[^a-z0-9]/g,"");
    // Substance usages have priority over arbitrary output names. Keep real conflicts visible.
    function outputs(files, dx) {
        const candidates = files.map(file=>{
            const use = [...file.usages,file.id].map(key).find(k=>Object.hasOwn(roles,k));
            let role = use && roles[use];
            if (role === "normal" && dx) role = "normalDX";
            return {item:{filePath:file.path,name:file.id,ext:"png"},role,use};
        });
        const base = candidates.some(r=>["albedo","basecolor"].includes(r.use));
        const metal = candidates.some(r=>r.role==="metallic");
        return candidates.filter(r=>r.role && !(base && r.use.startsWith("diffuse")) &&
            !(metal && r.role==="specular"));
    }
    return {sources,outputs,isArchive,build:textures.build};
})();
if (typeof module !== "undefined") module.exports = MaterialPlan;
