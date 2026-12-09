// review-plan-rules.test.mjs — бюджет ревью, второй голос и vision: скорость без потери рискованных правок.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    DEEP_TIMEOUT_MS,
    FAST_TIMEOUT_MS,
    REVIEW_MAX_TURNS,
    secondOpinion,
    reviewBudget,
    reviewEtaMs,
    reviewRisky,
    reviewVerdict,
    visualNeeded,
} from "./review-plan-rules.mjs";

test("малый дифф — короткий бюджет, большой — длинный; ходов 30", () => {
    assert.deepEqual(reviewBudget(1499), { tier: "small", fast: true, maxTurns: REVIEW_MAX_TURNS, timeoutMs: FAST_TIMEOUT_MS });
    assert.deepEqual(reviewBudget(1500), { tier: "small", fast: true, maxTurns: REVIEW_MAX_TURNS, timeoutMs: FAST_TIMEOUT_MS });
    assert.deepEqual(reviewBudget(1501), { tier: "large", fast: false, maxTurns: REVIEW_MAX_TURNS, timeoutMs: DEEP_TIMEOUT_MS });
    assert.equal(reviewBudget(undefined).tier, "small");
});

test("риск — деньги, права, схема, секреты, арендаторы; обычная вёрстка — нет", () => {
    for (const s of ["apps/backend/migrations/x.ts", "apps/backend/src/workflows/payment.ts", "src/auth/route.ts", "payout.ts", "tenant/route.ts", "secret.ts"])
        assert.equal(reviewRisky(s), true, s);
    for (const s of ["apps/storefront/components/Card.vue", "docs/README.md", "scripts/check-color.js"])
        assert.equal(reviewRisky(s), false, s);
});

test("вердикт берётся последним из ответа; без вердикта — пусто", () => {
    assert.equal(reviewVerdict("ВЕРДИКТ: ЗА\n- заметка"), "ЗА");
    assert.equal(reviewVerdict("ВЕРДИКТ: ВОПРОСЫ\n…\nВЕРДИКТ: ЗА"), "ЗА");
    assert.equal(reviewVerdict("ничего"), "");
});

test("второй голос: только не-ЗА или риск; на зелёном обычном — нет", () => {
    assert.equal(secondOpinion({ firstVerdict: "ЗА" }), false);
    assert.equal(secondOpinion({ firstVerdict: "ЗА", risky: true }), true);
    assert.equal(secondOpinion({ firstVerdict: "ВОПРОСЫ" }), true);
    assert.equal(secondOpinion({ firstVerdict: "" }), true);
    assert.equal(secondOpinion({ firstVerdict: "ЗА", secondOnGreen: true }), true);
});

test("vision: только когда есть маршруты и первый голос не ЗА", () => {
    assert.equal(visualNeeded({ routes: ["/cabinet"], firstVerdict: "ВОПРОСЫ" }), true);
    assert.equal(visualNeeded({ routes: ["/cabinet"], firstVerdict: "ЗА" }), false);
    assert.equal(visualNeeded({ routes: [], firstVerdict: "ВОПРОСЫ" }), false);
});

test("ETA по истории: медиана, не меньше минуты, пустая история — 0", () => {
    assert.equal(reviewEtaMs([], 1000), 0);
    assert.equal(reviewEtaMs([{ dur: 30e3 }, { dur: 90e3 }, { dur: 120e3 }], 1000), 90e3);
    assert.equal(reviewEtaMs([{ dur: 10e3 }], 1000), 60e3);
});
