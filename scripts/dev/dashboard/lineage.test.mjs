// lineage.test.mjs — эпик → слот → агент → задание, включая split/requeue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLineage } from "./lineage.mjs";

test("дерево: эпик → слот → агент → задание; splitOf — родитель задания", () => {
    const r = buildLineage({
        epics: [{ id: "e", title: "Эпик", slots: [{ slot: "s1" }] }],
        trees: [{ key: "s1", epic: "e", tag: "П1", title: "Слот" }],
        agents: { s1: { running: true, state: "working", model: "m" } },
        jobs: [{ id: "j1", tree: "s1", task: "jest", status: "ok" }, { id: "j2", tree: "s1", task: "jest", splitOf: "j1" }],
    });
    const by = Object.fromEntries(r.nodes.map((n) => [n.id, n]));
    assert.equal(by["slot:s1"].parentId, "epic:e");
    assert.equal(by["agent:s1"].parentId, "slot:s1");
    assert.equal(by["job:j1"].parentId, "agent:s1");
    assert.equal(by["job:j2"].parentId, "job:j1");
    assert.deepEqual(r.roots.map((n) => n.id), ["epic:e"]);
    assert.equal(r.edges.length, 4);
});

test("пустой снимок и задания без дерева не падают", () => {
    const r = buildLineage({ jobs: [{ id: "j", task: "x" }] });
    assert.equal(r.nodes.length, 1);
    assert.equal(r.roots[0].id, "job:j");
});
