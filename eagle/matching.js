const TextureMaps = (() => {
    // Multi-word aliases also match separated or camel-case words.
    const definitions = {
        albedo: ["基础色", "basecolor basecolour albedo diffusecolor diffusecolour diffuse diff dff col color colour basecol bc alb dif d 底色 基础色 基本色 漫反射 固有色 颜色"],
        roughness: ["粗糙度", "roughness rough rgh ruf r 粗糙度 粗糙"],
        gloss: ["光滑度 → 粗糙度", "glossiness gloss smoothness glossy gls 光泽度 光滑度 平滑度 光泽"],
        metallic: ["金属度", "metalness metallic metalnessmap metallicity metal mtl met m 金属性 金属度 金属"],
        normal: ["法线", "normalgl normalopengl normentgl normalmap tangentnormal normals normal norm nor nrm nml n 法线贴图 法线 法線"],
        normalDX: ["DirectX 法线", "normaldirectx normaldx dxnormal nrmdx nordx nmldx dxn DirectX法线"],
        bump: ["凹凸", "bumpheight bumpmap bump bmp 凹凸 凹凸度"],
        displacement: ["置换", "displacement displacementheight displace disp heightmap height depth hgt dsp 位移 置换 高度"],
        specular: ["高光", "specularlevel specularweight specularintensity specularcolor specular spec spc reflectioncolor reflectivity reflection refl 高光强度 高光 反射强度 反射率"],
        opacity: ["不透明度", "opacity opacitymask alphamask cutoutopacity cutout alpha opac 不透明度 不透明 裁切 蒙版"],
        transparency: ["透明度 → 不透明度", "transparency transparent 透明度"],
        anisotropy: ["各向异性强度", "anisotropylevel anisotropystrength anisotropyweight anisotropicstrength anisotropy anisotropic aniso 各向异性强度 各向异性"],
        rotation: ["各向异性旋转", "anisotropyangle anisotropyrotation anisotropicrotation anisoangle anisorotation 各向异性角度 各向异性旋转"],
        coat: ["涂层", "clearcoatweight clearcoatlevel clearcoat coatweight coatingweight 清漆权重 清漆强度"],
        coatRoughness: ["涂层粗糙度", "clearcoatroughness coatroughness coatingroughness 清漆粗糙度 涂层粗糙度"],
        sheen: ["绒光", "sheenweight sheenlevel sheen 绒光强度 绒光"],
        sheenRoughness: ["绒光粗糙度", "sheenroughness 绒光粗糙度"],
        ao: ["环境遮蔽", "ambientocclusion occlusion ao 环境遮蔽 环境光遮蔽 环境闭塞"],
        orm: ["ORM · 遮蔽 / 粗糙 / 金属", "orm arm aoroughmetal aoroughnessmetallic aoroughnessmetalness occlusionroughnessmetallic occlusionroughnessmetalness ambientocclusionroughnessmetallic"],
        metallicRoughness: ["glTF · 粗糙 G / 金属 B", "metallicroughness"],
        rma: ["RMA · 粗糙 / 金属 / 遮蔽", "rma roughnessmetallicambientocclusion roughnessmetalnessao roughnessmetallicao"],
        mra: ["MRA · 金属 / 粗糙 / 遮蔽", "mra metalnessroughnessao metallicroughnessao"]
    };
    const target = {gloss:"roughness", transparency:"opacity", normalDX:"normal"};
    const packed = {
        orm:["ao","roughness","metallic"], rma:["roughness","metallic","ao"],
        mra:["metallic","roughness","ao"], metallicRoughness:[null,"roughness","metallic"]
    };
    const extensions = /^(png|jpe?g|tiff?|exr|bmp|tga)$/i;
    const aliases = new Map();
    for (const [role, [, words]] of Object.entries(definitions)) {
        for (const word of words.toLowerCase().split(" ")) aliases.set(word, role);
    }
    const idOf = name => name.match(/(?:^|[^a-z\d])(?:gsg[_ -]*)?(mc\d+)[_ -]+(a\d+)(?!\d)/i)?.slice(1).join("/").toLowerCase();
    const wordsOf = text => text.normalize("NFKC")
        .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
        .toLowerCase().match(/[a-z]+|\d+|[\u3400-\u9fff]+/g) || [];

    function classify(folder, item) {
        const display = item.name || "";
        const extension = (item.ext || "").replace(/^\./, "");
        let stem = display.replace(/\.(?:png|jpe?g|tiff?|exr|bmp|tga)$/i, "");
        const identity = idOf(stem);
        const mismatch = identity && idOf(folder.name) && identity !== idOf(folder.name);
        if (stem.toLowerCase().startsWith(folder.name.toLowerCase()) &&
            /^[\s._-]/.test(stem.slice(folder.name.length))) stem = stem.slice(folder.name.length);
        // Some Poliigon sets append the workflow after the channel and size.
        stem = stem.replace(/((?:^|[._ -])(?:col|color|diff|alb|nrm|nor|normal|refl|roughness|rough|gloss|disp|bump|ao)(?:16)?[._ -](?:\d+k|\d{3,5}))[._ -]+(?:metalness|specular)(?:workflow)?$/i, "$1");
        const raw = wordsOf(stem);
        if (raw.some(t => /^(preview|thumbnail|thumb|swatch|renderball|预览|缩略|效果图)/.test(t))) return {preview:true};
        if (!extensions.test(extension)) return {reason:"文件格式暂不支持"};
        if (mismatch) return {reason:"素材编号与文件夹不符"};
        if (!item.filePath) return {reason:"原图路径不可用"};
        if (/(?:^|[._ -])(?!1024(?:$|[._ -]))1[01]\d{2}(?=$|[._ -])/.test(stem) || /<udim>/i.test(stem)) return {reason:"UDIM 分块需要单独设置"};
        const tokens = raw.filter(t => !/^\d+$|^(?:map|texture|tex|bit|bits|k|px|srgb|linear|rgb|raw|tiles?|pbr|jpg|png|exr|tif|uhd|hires)$/.test(t));
        const compact = tokens.join("");
        if (/scattering|subsurface|thickness|emissi|objectspace|bentnormal|coatnormal|sheennormal|vector(displacement|disp)|specularglossiness|diffuseillumination/.test(compact))
            return {reason:"需单独的材质节点"};
        // Prefer a whole compound such as clearcoat_roughness over its final word.
        const candidates = [];
        for (let end = tokens.length; end > 0; --end) {
            for (let len = Math.min(end, 5); len > 0; --len) {
                const word = tokens.slice(end-len, end).join("");
                const role = aliases.get(word);
                if (role && (word.length > 1 || end === tokens.length || end === 1))
                    candidates.push({role, end, len, word});
                else if (/[\u3400-\u9fff]/.test(word) && len === 1) {
                    const cn = [...aliases.keys()].filter(k => /[\u3400-\u9fff]/.test(k) && word.endsWith(k)).sort((a,b)=>b.length-a.length)[0];
                    if (cn) candidates.push({role:aliases.get(cn),end,len,word:cn});
                }
            }
        }
        if (!candidates.length) return {reason:"命名未识别"};
        let {role} = candidates[0];
        if (role === "normal" && /directx|(?:^|[^a-z])dx(?:[^a-z]|$)/i.test(stem)) role = "normalDX";
        return {role};
    }

    function analyse(folder, items) {
        return items.filter(item=>!item.isDeleted).map(item=>({item,...classify(folder,item)}));
    }

    function build(rows, accepts = () => true) {
        const unused = new Map();
        const operation = role => role === "normalDX" ? "flipY" :
            ["gloss","transparency"].includes(role) ? "invert" : "";
        rows = rows.filter(row => {
            if (!row.role) return false;
            const supported = packed[row.role] ? packed[row.role].some((slot,i) => slot && accepts(slot,"RGB"[i])) :
                accepts(target[row.role] || row.role, operation(row.role));
            if (!supported) unused.set(row, "当前接收端不支持此映射");
            return supported;
        });
        const maps = {}, options = {}, conflicts = new Set();
        function add(slot, row, op) {
            if (!accepts(slot, op)) return;
            if (maps[slot]) { conflicts.add(definitions[slot][0]); return; }
            maps[slot] = row.item.filePath;
            if (op) options[slot] = op;
        }
        // Direct sources win over transformed alternatives, then packed sources.
        const roles = new Set(rows.map(row=>row.role));
        for (const row of rows.filter(row=>row.role && !packed[row.role])) {
            const slot = target[row.role] || row.role;
            if (slot !== row.role && roles.has(slot)) { unused.set(row,"已优先采用直接通道"); continue; }
            if (slot === "ao" && !roles.has("albedo")) {unused.set(row,"缺少可与 AO 相乘的基础色"); continue;}
            add(slot, row, operation(row.role));
        }
        const direct = new Set(Object.keys(maps));
        for (const row of rows.filter(row=>packed[row.role])) {
            let used = false;
            packed[row.role].forEach((slot,index)=>{
                if (!slot || direct.has(slot) || (slot === "ao" && !maps.albedo)) return;
                add(slot,row,["R","G","B"][index]);
                used = true;
            });
            if (!used) unused.set(row,"已采用独立贴图");
        }
        return {maps, options, conflicts:[...conflicts], unused};
    }
    return {definitions, classify, analyse, build, extensions};
})();
if (typeof module !== "undefined") module.exports = TextureMaps;
