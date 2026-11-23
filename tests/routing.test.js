const test = require("node:test");
const assert = require("node:assert/strict");
const { route, application } = require("../eagle/sender");
const c4d = {session:{host:"Cinema 4D 2027"}};
const blender = {session:{host:"Blender 5.1.1"}};
test("single compatible target sends directly; two require a choice", () => {
    assert.ok(route([c4d], "").direct);
    assert.equal(route([c4d, blender], "").direct, false);
});
test("remembered application selects only a unique matching project", () => {
    const key = application(blender.session);
    assert.equal(key, "Blender 5.1");
    assert.deepEqual(route([c4d, blender], key), {candidates:[blender], direct:true});
    assert.equal(route([blender, blender], key).direct, false);
});
test("offline preference requires a choice even with one alternative", () => {
    assert.deepEqual(route([c4d], "Blender 5.1"), {candidates:[c4d], direct:false});
});
