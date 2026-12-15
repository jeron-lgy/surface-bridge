const test = require("node:test");
const assert = require("node:assert/strict");
const {classify, analyse, build} = require("../eagle/matching");
const {resolutionGroups, resolution} = require("../eagle/matching");

test("choose a complete resolution before resolving duplicates, including disjoint roles", () => {
    const analyseSizes = names => resolutionGroups(analyse({name:"Steel"}, names.map(item)));
    const [hi, lo] = analyseSizes(["Steel_basecolor_2K","Steel_basecolor_4K",
        "Steel_roughness_2K","Steel_roughness_4K","Steel_normal_4K","Steel_preview_1K"]);
    assert.deepEqual([hi.size,lo.size], [4096,2048]);
    assert.deepEqual(hi.missing, []);
    assert.deepEqual(lo.missing, ["normal"]);
    assert.deepEqual(build(hi.rows).conflicts, []);
    assert.equal(analyseSizes(["Steel_basecolor_2K","Steel_normal_4K"]).length, 2);
    assert.equal(analyseSizes(["Steel_basecolor","Steel_normal"]).length, 1);
    assert.equal(resolution("Steel_A0042_16bit"),0);
    assert.equal(resolution("Steel_8K-JPG"),8192);
});
test("actual dimensions outrank hints and size folders can supply missing metadata", () => {
    const rows = analyse({name:"Steel"}, [{...item("Steel_basecolor_4K"),width:1024,height:2048},item("Steel_ORM")]);
    rows[1].folderSize = 2048;
    const [group] = resolutionGroups(rows);
    assert.equal(group.mismatch, true);
    assert.equal(group.size,2048);
    assert.deepEqual(group.roles,["albedo","ao","roughness","metallic"]);
});

const folder = {name:"GSG_MC044_A007_EmbossedMetals"};
const item = name => ({name, ext:"tif", filePath:"C:/maps/" + name + ".tif"});
test("A007 keeps its six usable maps and reports the unrelated height file", () => {
    const channels = ["basecolor","metallic","normal","roughness","anisotropylevel","anisotropyangle"];
    const rows = analyse(folder, [...channels,"previewpad_860","previewclose_860"]
        .map(s=>item(folder.name+"_"+s)).concat(item("GSG_MC044_A047_EmbossedMetals_height")));
    assert.deepEqual(Object.keys(build(rows).maps), ["albedo","metallic","normal","roughness","anisotropy","rotation"]);
    assert.equal(rows.filter(r=>r.preview).length,2);
    assert.equal(rows.at(-1).reason,"素材编号与文件夹不符");
});
test("texture vocabularies, separators, placement and metadata", () => {
    for (const [name, role] of Object.entries({
        "Wood_COL_VAR1_3K":"albedo","Stone_diff_4k":"albedo","wood_NRM16_4K_METALNESS":"normal",
        "Oak4KBaseColor":"albedo","Oak_Rough_1024.tif":"roughness","Color_Wood_4096":"albedo",
        "T_Planks_D":"albedo","灰岩-粗糙度-4K":"roughness","灰岩法线":"normal",
        "Brick_ClearCoat_Roughness":"coatRoughness","Stone_Normal_DirectX_4K":"normalDX",
        "wall_nor_gl_4k":"normal","metal_4k_metalness":"metallic","Wall_disp16_2k":"displacement",
        "T_Wall_ORM":"orm","Rust_OcclusionRoughnessMetallic":"orm","Stone_MetallicRoughness":"metallicRoughness",
        "roughnessRedStone":"roughness","Metal032_4K-JPG_Displacement":"displacement",
        "Fabric_scatteringweight":undefined,"Stone_Normal.1001":undefined,"asset_008":undefined
    })) assert.equal(classify(folder,item(name)).role,role,name);
});
test("transformed maps and packed channels, including precedence", () => {
    const plan = names=>build(analyse(folder,names.map(item)));
    const mixed = plan(["COLOR","NRM_DX","ORM","ROUGH","transparency"]);
    assert.deepEqual(mixed.options, {normal:"flipY",opacity:"invert",ao:"R",metallic:"B"});
    assert.deepEqual(plan(["GLOSS"]).options,{roughness:"invert"});
    assert.deepEqual(plan(["ORM","RMA","Color"]).conflicts.sort(),["环境遮蔽","粗糙度","金属度"].sort());
    const gl = plan(["normal_dx","normal_gl","gloss","roughness"]);
    assert.deepEqual(gl.conflicts,[]); assert.deepEqual(gl.options,{});
    assert.equal(gl.unused.size,2);
    assert.deepEqual(plan(["albedo","diff"]).conflicts,["基础色"]);
});

