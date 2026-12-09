// verify-capacity-rules.test.mjs — новый слот пускаем, только если проверка не перегружена.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCEPT_BACKLOG_MAX, MANUAL_BACKLOG_MAX, capacityText, slotStartCapacity } from "./verify-capacity-rules.mjs";

test("свободно — пускаем", () => {
    const r = slotStartCapacity({ activeSlots: 2, slotLimit: 8, waitingAcceptance: 1, waitingManual: 2 });
    assert.equal(r.ok, true);
    assert.equal(r.level, "free");
    assert.match(r.why, /не перегружена/);
});

test("предел агентов — очередь, а не ошибка", () => {
    const r = slotStartCapacity({ activeSlots: 8, slotLimit: 8 });
    assert.equal(r.ok, false);
    assert.equal(r.level, "queue");
    assert.match(r.why, /предел агентов/);
});

test("идёт выкат — новый слот ждёт; идёт приёмка при свободной очереди — работать можно", () => {
    assert.match(slotStartCapacity({ deploying: true }).why, /выкат стенда/);
    const acc = slotStartCapacity({ accepting: true, waitingAcceptance: 1 });
    assert.equal(acc.ok, true);
    assert.equal(acc.level, "busy");
    assert.match(acc.why, /приёмка идёт, но очередь не перегружена/);
});

test("очередь приёмки и ручных пунктов — тоже повод подождать, а не плодить WIP", () => {
    assert.equal(slotStartCapacity({ waitingAcceptance: ACCEPT_BACKLOG_MAX }).ok, false);
    assert.equal(slotStartCapacity({ waitingManual: MANUAL_BACKLOG_MAX }).ok, false);
    assert.match(slotStartCapacity({ waitingAcceptance: ACCEPT_BACKLOG_MAX }).why, /очередь приёмки/);
    assert.match(slotStartCapacity({ waitingManual: MANUAL_BACKLOG_MAX }).why, /ручных пунктов/);
});

test("срочная волна проходит одна, даже когда проверка занята", () => {
    const r = slotStartCapacity({ accepting: true, urgent: true });
    assert.equal(r.ok, true);
    assert.equal(r.level, "busy");
    assert.match(r.why, /срочная волна/);
});

test("load считает худший из двух хвостов и не выходит за 1", () => {
    assert.equal(slotStartCapacity({ waitingAcceptance: 4, waitingManual: 0, maxAcceptance: 8 }).load, 0.5);
    assert.equal(slotStartCapacity({ waitingAcceptance: 100, waitingManual: 0, maxAcceptance: 8 }).load, 1);
    assert.equal(slotStartCapacity({ waitingAcceptance: 0, waitingManual: 10, maxManual: 20 }).load, 0.5);
    assert.match(capacityText({ load: 0.5, why: "x" }), /50%/);
});
