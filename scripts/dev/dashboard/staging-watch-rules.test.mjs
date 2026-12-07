// staging-watch-rules.test.mjs — исчезнувшие из staging вливы волн (BL-0215).
//   node --test scripts/dev/dashboard/staging-watch-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { lostStagingMerges } from "./staging-watch-rules.mjs";

test("потерянные вливы: которых нет в staging; повторы схлопываются", () => {
    const known = [
        { sha: "a", key: "wv1" },
        { sha: "b", key: "wv2" },
        { sha: "a", key: "wv1" },
        { sha: "c", key: "wv3" },
    ];
    assert.deepEqual(lostStagingMerges(known, new Set(["a", "c"])), [{ sha: "b", key: "wv2" }]);
});

test("пустая история staging — не повод тревожить; пустой список вливов — тоже", () => {
    assert.deepEqual(lostStagingMerges([{ sha: "a" }], new Set()), []);
    assert.deepEqual(lostStagingMerges([], new Set(["a"])), []);
    assert.deepEqual(lostStagingMerges([{ sha: "" }, null], new Set(["a"])), []);
});
