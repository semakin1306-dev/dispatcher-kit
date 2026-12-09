// deploy-batch-rules.test.mjs — батч выката стенда: не выкатывать на каждый влив и не крутить петлю с приёмкой.
import { test } from "node:test";
import assert from "node:assert/strict";
import { STAND_BATCH_MS, STAND_COOLDOWN_MS, STAND_RED_RETRY_MS, latest, standBatchDecision } from "./deploy-batch-rules.mjs";

const base = { due: true, now: 100_000_000, minWaves: 1, pending: 2 };

test("нет готовых волн — выкат не нужен", () => {
    assert.deepEqual(standBatchDecision({ ...base, due: false }), { ok: false, why: "нет готовых волн", waitMs: 0 });
});

test("идёт выкат или приёмка — второй не ставим", () => {
    assert.match(standBatchDecision({ ...base, deploying: true }).why, /выкат уже идёт/);
    assert.match(standBatchDecision({ ...base, accepting: true }).why, /идёт приёмка/);
    assert.match(standBatchDecision({ ...base, seeding: true }).why, /сид\/подготовка/);
});

test("пауза между попытками: упавший выкат не долбим каждую минуту", () => {
    const r = standBatchDecision({ ...base, lastAttemptAt: base.now - 60e3 });
    assert.equal(r.ok, false);
    assert.match(r.why, /пауза между попытками/);
    assert.equal(r.waitMs, STAND_COOLDOWN_MS - 60e3);
});

test("окно накопления после удачного выката: несколько вливов — один выкат, а не по одному", () => {
    const r = standBatchDecision({ ...base, lastOkAt: base.now - 60e3, lastAttemptAt: base.now - 60e3 });
    assert.equal(r.ok, false);
    assert.equal(r.waitMs, STAND_BATCH_MS - 60e3);
});

test("красная приёмка — сначала правка, потом новый выкат", () => {
    const r = standBatchDecision({ ...base, lastAcceptRed: true, lastAcceptAt: base.now - 60e3, lastAttemptAt: base.now - 60e3 });
    assert.equal(r.ok, false);
    assert.equal(r.waitMs, STAND_RED_RETRY_MS - 60e3);
});

test("не набрали минимум волн — ждём батч", () => {
    assert.match(standBatchDecision({ ...base, pending: 0 }).why, /ждут стенда 0/);
    assert.equal(standBatchDecision({ ...base, pending: 3, minWaves: 3 }).ok, true);
});

test("всё спокойно — выкатываем и называем число волн", () => {
    const r = standBatchDecision({ ...base, lastOkAt: base.now - STAND_BATCH_MS, lastAttemptAt: base.now - STAND_COOLDOWN_MS });
    assert.equal(r.ok, true);
    assert.match(r.why, /2 волн/);
});

test("latest берёт последнее событие и не падает на пустом", () => {
    assert.equal(latest([]), 0);
    assert.equal(latest([{ endedAt: 10 }, { startedAt: 20 }, { queuedAt: 30 }]), 30);
    assert.equal(latest([null, {}, { endedAt: 5 }]), 5);
});
