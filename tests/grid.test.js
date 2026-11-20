const test = require("node:test");
const assert = require("node:assert/strict");
const { resolve } = require("../eagle/grid");

const card = { id: "27", name: "GSG_MC044_A027_EmbossedMetals" };
const sibling = { id: "28", name: "GSG_MC044_A028_EmbossedMetals" };
const parent = { id: "root", children: [card, sibling] };

test("a selected card takes priority over the sidebar parent", () => {
    assert.equal(resolve(parent, [card.name]).folder, card);
    assert.equal(resolve(parent, []).folder, parent);
});

test("unavailable and multiple selections require a choice", () => {
    assert.equal(resolve(parent, null).allowParent, true);
    const multiple = resolve(parent, [card.name, sibling.name]);
    assert.equal(multiple.folder, undefined);
    assert.deepEqual(multiple.names, [card.name, sibling.name]);
});

test("a stale or non-unique card name cannot create a material", () => {
    assert.ok(resolve(parent, ["Other"]).error);
    assert.ok(resolve({ children: [card, { ...card, id: "duplicate" }] }, [card.name]).error);
});
