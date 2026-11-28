// Соседние наборы после влива (stations.afterMerge): что гонять и что сказать владельцу волны.
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterMergePlan, afterMergeRedText } from "./after-merge-rules.mjs";

test("наборы после влива: без путей — всегда; с путями — только если влив их тронул (ночь 27.11: демо, справка, эталоны)", () => {
    const E = [{ task: "guards-selftests", input: "", paths: [] }, { task: "support-vitest", input: "", paths: ["apps/support/**", "apps/backend/src/errors/**"] }];
    assert.deepEqual(afterMergePlan(E, ["apps/web/x.vue"]).map((e) => e.task), ["guards-selftests"]);
    assert.deepEqual(afterMergePlan(E, ["apps/backend/src/errors/codes.ts"]).map((e) => e.task), ["guards-selftests", "support-vitest"]);
    assert.deepEqual(afterMergePlan([], ["a"]), []);
});

test("письмо владельцу волны: какой набор, прогон, упавшие, что делать", () => {
    const m = afterMergeRedText({ label: "Справка: vitest", jobId: "j9", log: "/d/logs/j9.log", branches: ["dev/tr-x"], specs: ["a.spec.ts"] });
    assert.match(m, /После влива dev\/tr-x в staging соседний набор «Справка: vitest» на staging КРАСНЫЙ \(прогон j9, лог \/d\/logs\/j9\.log\)/);
    assert.match(m, /- a\.spec\.ts/);
    assert.match(m, /доделкой в своей ветке/);
});
