// preset-rules.test.mjs — guards-selftests не попадает в extra-пресет волны.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXTRA_PRESET_DENY, extraPresetAllowed } from "./preset-rules.mjs";

test("guards-selftests запрещён в пресете волны; обычные проверки можно", () => {
    assert.equal(extraPresetAllowed({ task: "guards-selftests" }), false);
    assert.equal(extraPresetAllowed({ task: "security" }), true);
    assert.equal(extraPresetAllowed({ task: "be-jest", input: "wv-1" }), true);
    assert.equal(extraPresetAllowed(null), false);
    assert.ok(EXTRA_PRESET_DENY.has("guards-selftests"));
});
