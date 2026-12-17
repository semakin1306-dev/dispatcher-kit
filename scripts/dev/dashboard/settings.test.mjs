import assert from "node:assert/strict";
import test from "node:test";
import { validateSettings } from "./settings.mjs";

test("допустимые настройки старой версии сохраняются: список исключений и строковые лимиты выжимок", () => {
    const legacy = {
        keepWorktrees: ["wv0001-example", "epic-old"], digestBudget: "6000", digestHoldout: "0.2",
        digestReviewBudget: 3000, digestDiffBudget: 4000, autoTrainOff: { a: 1 }, autoOwnerUntil: 0,
    };
    assert.deepEqual(validateSettings(legacy), { issues: [], unknown: [], values: legacy });
    assert.deepEqual(validateSettings({ keepWorktrees: [] }).issues, []);
    for (const keepWorktrees of [0, "wv0001-example", ["wv0001-example", 5]]) {
        assert.deepEqual(validateSettings({ keepWorktrees }).issues, ["неверное значение: keepWorktrees"]);
    }
});
