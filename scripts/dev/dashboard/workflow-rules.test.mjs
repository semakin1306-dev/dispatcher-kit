import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLES, TEMPLATES, templateOf, workflowRows, workflowSummary } from "./workflow-rules.mjs";

test("шаблон: разведка и обычная волна", () => {
    assert.equal(templateOf({}), "worker+checker");
    assert.equal(templateOf({ readOnly: true }), "recon");
    assert.deepEqual(ROLES, ["manager", "worker", "checker", "tests"]);
    assert.ok(TEMPLATES["worker+checker"].about);
});

test("матрица: роли закрыты, дыры видны", () => {
    const rows = workflowRows({
        epic: { id: "e" },
        slots: [{ slot: "a", tag: "П1", branch: "dev/x" }, { slot: "b", tag: "П2", readOnly: true }],
        presets: { a: [{ task: "be-jest" }] },
        hasOrch: true,
    });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].holes, 0);
    assert.equal(rows[1].holes, 0);
    assert.equal(rows[1].checks.find((c) => c.role === "tests").ok, true);
    const bad = workflowRows({ slots: [{ slot: "c", tag: "П3", branch: "dev/y" }], presets: {}, hasOrch: false });
    assert.equal(bad[0].holes, 2);
    assert.deepEqual(bad[0].checks.filter((c) => !c.ok).map((c) => c.role), ["manager", "tests"]);
});

test("итог: шаблоны и дыры", () => {
    const rows = workflowRows({ slots: [{ slot: "a", tag: "П1", branch: "dev/x" }, { slot: "b", tag: "П2", readOnly: true }], presets: { a: [{ task: "t" }] } });
    const s = workflowSummary(rows);
    assert.equal(s.slots, 2);
    assert.deepEqual(s.templates, { "worker+checker": 1, recon: 1 });
    assert.equal(s.holes, 0);
    const bad = workflowSummary(workflowRows({ slots: [{ slot: "c", tag: "П3", branch: "dev/y" }], hasOrch: false }));
    assert.deepEqual(bad.bad, ["П3"]);
});

test("вагоны учитывают собственные проверки, пустой поезд не считается волной", () => {
    const rows = workflowRows({slots:[
        {slot:"a",tag:"Т1",branch:"dev/a",wagons:[{wave:"WV-0001",presets:[{task:"lint"}]},{wave:"WV-0002"}]},
        {slot:"b",tag:"Т2",wagons:[]},
    ],presets:{a:[{task:"test"}]}});
    assert.equal(rows.length,2);
    assert.deepEqual(workflowSummary(rows).bad,["Т1 · WV-0002"]);
});
