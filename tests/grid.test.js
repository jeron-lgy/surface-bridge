const test = require("node:test");
const assert = require("node:assert/strict");
const { resolve } = require("../eagle/grid");

const card = { id: "27", name: "GSG_MC044_A027_EmbossedMetals" };
const sibling = { id: "28", name: "GSG_MC044_A028_EmbossedMetals" };
const parent = { id: "root", children: [card, sibling] };

test("only a highlighted right-pane card can resolve a folder", () => {
    assert.equal(resolve(parent.children, [card.name]).folder, card);
    for (const names of [[], null]) assert.deepEqual(resolve(parent.children, names), {settings:true});
});

test("multiple selected cards only offer the matching folders", () => {
    assert.deepEqual(resolve(parent.children, [card.name, sibling.name]).choices, [card,sibling]);
});

test("stale or duplicate card names never send automatically", () => {
    assert.ok(resolve(parent.children, ["Other"]).stale);
    assert.equal(resolve([card,{...card,id:"duplicate"}],[card.name]).choices.length,2);
});
