// train-eta.test.mjs — прогноз ETA для вагонов: медианы, состояния вагона и ETA поезда. Без браузера.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MERGE_MIN, DEFAULT_WAGON_MIN, etaText, median, mergeMedian, trainEta, wagonEta, wagonMedian } from "./ui/train-eta.js";

test("median: чётное и нечётное, пусто и мусор", () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([1, 2, 3, 4]), 2.5);
    assert.equal(median([]), null);
    assert.equal(median([NaN, "x", 5]), 5);
});

test("etaText: минуты, часы, меньше минуты и пусто", () => {
    assert.equal(etaText(0), "");
    assert.equal(etaText(null), "");
    assert.equal(etaText(0.5), "<1 мин");
    assert.equal(etaText(18), "~ 18 мин");
    assert.equal(etaText(60), "~ 1 ч");
    assert.equal(etaText(130), "~ 2 ч 10 мин");
});

test("wagonMedian: среднее от выдачи до готовности по прошлым вагонам; нет истории — запасное", () => {
    const trees = [
        { wagonsView: [
            { times: { issuedAt: 1000, doneAt: 1000 + 30 * 60000 } },
            { times: { issuedAt: 2000, doneAt: 2000 + 50 * 60000 } },
        ] },
        { wagonsView: [{ times: { issuedAt: 3000, doneAt: 0 } }] },
    ];
    assert.equal(wagonMedian(trees), 40);
    assert.equal(wagonMedian([]), DEFAULT_WAGON_MIN);
});

test("mergeMedian: только удачные вливы; нет истории — запасное", () => {
    const jobs = [
        { task: "merge", status: "ok", startedAt: 1000, endedAt: 1000 + 4 * 60000 },
        { task: "merge", status: "ok", startedAt: 1000, endedAt: 1000 + 8 * 60000 },
        { task: "merge", status: "fail", startedAt: 1000, endedAt: 1000 + 60 * 60000 },
        { task: "tests", status: "ok", startedAt: 1000, endedAt: 1000 + 60 * 60000 },
    ];
    assert.equal(mergeMedian(jobs), 6);
    assert.equal(mergeMedian([]), DEFAULT_MERGE_MIN);
});

test("wagonEta: staging — 0, готов но не влит — влив, выдан — остаток, в депо — очередь", () => {
    const now = 10 * 60000;
    assert.equal(wagonEta({ state: "staging" }), 0);
    assert.equal(wagonEta({ state: "check", times: { doneAt: 1 } }, { mergeMin: 5 }), 5);
    assert.equal(wagonEta({ state: "work", times: { issuedAt: 8 * 60000 } }, { now, wagonMin: 40, mergeMin: 5 }), 43);
    assert.equal(wagonEta({ state: "depot" }, { now, wagonMin: 40, mergeMin: 5, position: 1 }), 85);
    assert.equal(wagonEta({ state: "depot" }, { now }), null);
});

test("trainEta: самый поздний живой вагон; всё в staging — null", () => {
    const t = { wagonsView: [
        { state: "staging" },
        { state: "check", times: { doneAt: 1 } },
        { state: "depot" },
    ] };
    assert.equal(trainEta(t, { now: 0, wagonMin: 40, mergeMin: 5 }), 40 * 3 + 5);
    assert.equal(trainEta({ wagonsView: [{ state: "staging" }] }), null);
});
