// regress-view.test.mjs — кнопка «Регресс»: пока агент правит упавший регресс, перепрогон не активен (BL-0087).
//   node --test scripts/dev/dashboard/regress-view.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { REGRESS_FIXING, regressButtonState, regressFixing } from "./ui/regress-view.js";

test("красный регресс и занятый агент — кнопка серая, перепрогон ждёт коммита", () => {
    assert.equal(regressFixing({ verdict: "fail", agentBusy: true }), true);
    const s = regressButtonState({ verdict: "fail", agentBusy: true });
    assert.deepEqual([s.hidden, s.disabled, s.label], [false, true, "⏳ " + REGRESS_FIXING]);
    assert.match(s.tip, /после его коммита/);
});

test("агент освободился или автопоезд выключен — кнопка снова активна", () => {
    assert.equal(regressFixing({ verdict: "fail", agentBusy: false }), false);
    assert.equal(regressFixing({ verdict: "fail", agentBusy: true, autoTrain: false }), false);
    assert.deepEqual(regressButtonState({ verdict: "fail", agentBusy: false }), { hidden: false, disabled: false, label: "", tip: "" });
});

test("зелёный, stale и отсутствие станции не выдают «агент исправляет»", () => {
    for (const verdict of ["green", "stale", "notneeded", ""])
        assert.equal(regressFixing({ verdict, agentBusy: true }), false, verdict);
    assert.equal(regressButtonState({ hasItems: false, verdict: "fail", agentBusy: true }).hidden, true);
});
