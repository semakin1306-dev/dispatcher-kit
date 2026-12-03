import { test } from "node:test";
import assert from "node:assert/strict";
const R = await import("./resources-rules.mjs");

test("диск: пороги и устаревшие замеры", () => {
    assert.equal(R.diskGate({ freeGB: 9, freeInodesPct: 30 }).ok, true);
    assert.match(R.diskGate({ freeGB: 3, freeInodesPct: 30 }).why, /нужна очистка: свободно 3\.0 ГБ/);
    assert.match(R.diskGate({ freeGB: 9, freeInodesPct: 4 }).why, /мало inode/);
    assert.match(R.diskGate({ freeGB: 9, freeInodesPct: 30, measuredAt: 1, now: 3600e3 }).why, /устарели/);
    assert.match(R.diskGate({}).why, /нет свежих замеров/);
});

test("воркеры: сужение после сбоя и возврат после двух зелёных", () => {
    assert.deepEqual(R.narrowWorkers(8, { lastEnvFail: "SIGTERM", greenStreak: 0 }), { workers: 4, narrowed: true, why: "воркеры сужены после SIGTERM: 8 → 4" });
    assert.equal(R.narrowWorkers(8, { lastEnvFail: "SIGTERM", greenStreak: 2 }).workers, 8);
    assert.equal(R.narrowWorkers(1, { lastEnvFail: "OOM" }).workers, 1, "ниже одного не сужаем");
    assert.equal(R.narrowWorkers(8, {}).narrowed, false);
});

test("OOM: второй подряд — менять конфигурацию", () => {
    assert.equal(R.oomAfter(1).act, "retry");
    const second = R.oomAfter(2, { workers: 2, memLimitMB: 2048 });
    assert.equal(second.act, "config");
    assert.match(second.why, /2048 МБ/);
});

test("подготовка к первому регрессу", () => {
    assert.equal(R.envPrepareNeeded({ hasNodeModules: false }).needed, true);
    assert.equal(R.envPrepareNeeded({ distMtime: 100, lockMtime: 200 }).why, "dist старше lock-файла");
    assert.equal(R.envPrepareNeeded({ distMtime: 300, lockMtime: 200 }).needed, false);
});
