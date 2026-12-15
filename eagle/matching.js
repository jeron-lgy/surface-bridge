const TextureMaps = (() => {
    const t = (typeof SurfaceLocale !== "undefined" ? SurfaceLocale : require("./locale")).t;
    // Multi-word aliases also match separated or camel-case words.
    const definitions = {
        albedo: ["matching.baseColor", "basecolor basecolour albedo diffusecolor diffusecolour diffuse diff dff col color colour basecol bc alb dif d 底色 基础色 基本色 漫反射 固有色 颜色"],
        roughness: ["matching.roughness", "roughness rough rgh ruf r 粗糙度 粗糙"],
        gloss: ["matching.glossToRoughness", "glossiness gloss smoothness glossy gls 光泽度 光滑度 平滑度 光泽"],
        metallic: ["matching.metallic", "metalness metallic metalnessmap metallicity metal mtl met m 金属性 金属度 金属"],
        normal: ["matching.normal", "normalgl normalopengl normentgl normalmap tangentnormal normals normal norm nor nrm nml n 法线贴图 法线 法線"],
        normalDX: ["matching.directxNormal", "normaldirectx normaldx dxnormal nrmdx nordx nmldx dxn DirectX法线"],
        bump: ["matching.bump", "bumpheight bumpmap bump bmp 凹凸 凹凸度"],
        displacement: ["matching.displacement", "displacement displacementheight displace disp heightmap height depth hgt dsp 位移 置换 高度"],
        specular: ["matching.specular", "specularlevel specularweight specularintensity specularcolor specular spec spc reflectioncolor reflectivity reflection refl 高光强度 高光 反射强度 反射率"],
        opacity: ["matching.opacity", "opacity opacitymask alphamask cutoutopacity cutout alpha opac 不透明度 不透明 裁切 蒙版"],
        transparency: ["matching.transparencyToOpacity", "transparency transparent 透明度"],
        anisotropy: ["matching.anisotropy", "anisotropylevel anisotropystrength anisotropyweight anisotropicstrength anisotropy anisotropic aniso 各向异性强度 各向异性"],
        rotation: ["matching.anisotropyRotation", "anisotropyangle anisotropyrotation anisotropicrotation anisoangle anisorotation 各向异性角度 各向异性旋转"],
        coat: ["matching.coat", "clearcoatweight clearcoatlevel clearcoat coatweight coatingweight 清漆权重 清漆强度"],
        coatRoughness: ["matching.coatRoughness", "clearcoatroughness coatroughness coatingroughness 清漆粗糙度 涂层粗糙度"],
        sheen: ["matching.sheen", "sheenweight sheenlevel sheen 绒光强度 绒光"],
        sheenRoughness: ["matching.sheenRoughness", "sheenroughness 绒光粗糙度"],
        ao: ["matching.ambientOcclusion", "ambientocclusion occlusion ao 环境遮蔽 环境光遮蔽 环境闭塞"],
        orm: ["matching.ormOcclusionRoughnessMetallic", "orm arm aoroughmetal aoroughnessmetallic aoroughnessmetalness occlusionroughnessmetallic occlusionroughnessmetalness ambientocclusionroughnessmetallic"],
        metallicRoughness: ["matching.gltfRoughnessGMetallicB", "metallicroughness"],
        rma: ["matching.rmaRoughnessMetallicOcclusion", "rma roughnessmetallicambientocclusion roughnessmetalnessao roughnessmetallicao"],
        mra: ["matching.mraMetallicRoughnessOcclusion", "mra metalnessroughnessao metallicroughnessao"]
    };
    for (const pair of Object.values(definitions)) {
        const key = pair[0];
        Object.defineProperty(pair, 0, {get: () => t(key)});
    }
    const target = {gloss:"roughness", transparency:"opacity", normalDX:"normal"};
    const packed = {
        orm:["ao","roughness","metallic"], rma:["roughness","metallic","ao"],
        mra:["metallic","roughness","ao"], metallicRoughness:[null,"roughness","metallic"]
    };
    const extensions = /^(png|jpe?g|tiff?|exr|bmp|tga)$/i;
    const aliases = new Map();
    for (const [role, definition] of Object.entries(definitions)) {
        const words = definition[1];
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
        if (raw.some(t => /^(preview|thumbnail|thumb|swatch|renderball|预览|缩略|效果图)/.test(t)) ||
            /(?:^|[._ -])sphere[._ -]front$/i.test(stem)) return {preview:true};
        if (!extensions.test(extension)) return {reason:t("matching.unsupportedFileType")};
        if (mismatch) return {reason:t("matching.assetIdDiffersFromTheFolder")};
        if (!item.filePath) return {reason:t("matching.originalFilePathUnavailable")};
        if (/(?:^|[._ -])(?!1024(?:$|[._ -]))1[01]\d{2}(?=$|[._ -])/.test(stem) || /<udim>/i.test(stem)) return {reason:t("matching.udimRequiresSeparateSetup")};
        const tokens = raw.filter(t => !/^\d+$|^(?:map|texture|tex|bit|bits|k|px|srgb|linear|rgb|raw|tiles?|pbr|jpg|png|exr|tif|uhd|hires)$/.test(t));
        const compact = tokens.join("");
        if (/scattering|subsurface|thickness|emissi|objectspace|bentnormal|coatnormal|sheennormal|vector(displacement|disp)|specularglossiness|diffuseillumination/.test(compact))
            return {reason:t("matching.requiresADedicatedShaderNode")};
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
        if (!candidates.length) return {reason:t("matching.unrecognizedFilename")};
        let {role} = candidates[0];
        if (role === "normal" && /directx|(?:^|[^a-z])dx(?:[^a-z]|$)/i.test(stem)) role = "normalDX";
        return {role};
    }

    function analyse(folder, items) {
        return items.filter(item=>!item.isDeleted).map(item=>({item,...classify(folder,item)}));
    }

    // A pixel count is more reliable than a filename hint. Don't interpret
    // arbitrary numbers in asset IDs as texture sizes.
    function resolution(name) {
        const token = String(name).match(/(?:^|[. _-])(?:(1|2|4|8|16|32)k|(512|1024|2048|4096|8192|16384|32768)(?:px)?)(?=$|[. _-])/i);
        return token ? (Number(token[1]) * 1024 || Number(token[2])) : 0;
    }
    function resolutionGroups(rows) {
        const groups = new Map();
        for (const row of rows) {
            if (!row.role && row.reason !== t("matching.unrecognizedFilename")) continue;
            const item = row.item;
            const hint = resolution(item.name) || row.folderSize || 0;
            const pixels = Math.max(Number(item.width) || 0, Number(item.height) || 0);
            const size = pixels || hint;
            if (!groups.has(size)) groups.set(size, {size, rows:[], mismatch:false});
            const group = groups.get(size);
            group.rows.push(row);
            if (hint && pixels && hint !== pixels) group.mismatch = true;
        }
        const choices = [...groups.values()].filter(g => g.rows.some(r => r.role));
        const all = new Set();
        for (const group of choices) {
            group.roles = Object.keys(build(group.rows).maps);
            group.roles.forEach(role => all.add(role));
        }
        for (const group of choices) {
            group.missing = [...all].filter(role => !group.roles.includes(role));
        }
        return choices.sort((a,b) => b.size - a.size);
    }
    function build(rows, accepts = () => true) {
        const unused = new Map();
        const operation = role => role === "normalDX" ? "flipY" :
            ["gloss","transparency"].includes(role) ? "invert" : "";
        rows = rows.filter(row => {
            if (!row.role) return false;
            const supported = packed[row.role] ? packed[row.role].some((slot,i) => slot && accepts(slot,"RGB"[i])) :
                accepts(target[row.role] || row.role, operation(row.role));
            if (!supported) unused.set(row, t("matching.mappingUnsupportedByThisReceiver"));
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
            if (slot !== row.role && roles.has(slot)) { unused.set(row,t("matching.directChannelTakesPriority")); continue; }
            if (slot === "ao" && !roles.has("albedo")) {unused.set(row,t("matching.noBaseColorToMultiplyWithAo")); continue;}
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
            if (!used) unused.set(row,t("matching.separateMapsTakePriority"));
        }
        return {maps, options, conflicts:[...conflicts], unused};
    }
    return {definitions, classify, analyse, build, extensions, resolution, resolutionGroups};
})();
if (typeof module !== "undefined") module.exports = TextureMaps;
