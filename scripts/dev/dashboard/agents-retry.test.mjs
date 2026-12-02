// agents-retry.test.mjs — правило повтора оборванного хода (agents.mjs, turnFailPlan). 02.12.2026: ход слота Т6 оборвался
// ECONNRESET, ответа не было, и никто этого не заметил — агент простоял 3,4 часа. Теперь первые оборванные ходы
// повторяются сами, а после исчерпания попыток поднимается тревога оркестратору.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-agent-retry-"));
process.env.DASH_DATA = path.join(TMP, "data");
process.env.DASH_DRY = "1";
process.env.DISPATCHER_WT = path.join(TMP, "wt");
process.env.DASH_EPIC_FILE = path.join(TMP, "epics.json");
fs.mkdirSync(process.env.DASH_DATA, { recursive: true });
fs.mkdirSync(process.env.DISPATCHER_WT, { recursive: true });
fs.writeFileSync(process.env.DASH_EPIC_FILE, JSON.stringify({ active: null, epics: [] }));

let A;
before(async () => {
    A = await import("./agents.mjs");
});

test("оборванный ход сначала повторяется с паузой, потом зовёт оркестратора", () => {
    assert.deepEqual(A.turnFailPlan(1), { try: 1, retryIn: 30e3 });
    assert.deepEqual(A.turnFailPlan(2), { try: 2, retryIn: 120e3 });
    assert.deepEqual(A.turnFailPlan(3), { try: 3, escalate: true });
    assert.deepEqual(A.turnFailPlan(9), { try: 9, escalate: true }, "дальше — только тревога");
});

test("мусор на входе не ломает правило: считаем первой попыткой", () => {
    assert.deepEqual(A.turnFailPlan(0), { try: 1, retryIn: 30e3 });
    assert.deepEqual(A.turnFailPlan(undefined), { try: 1, retryIn: 30e3 });
    assert.equal(A.turnFailPlan("2").retryIn, 120e3);
});

test("подсказка повтора существует и не пустая", async () => {
    const { prompt } = await import("../prompts.mjs");
    const text = prompt("turn-retry", { why: "ECONNRESET" });
    assert.match(text, /ECONNRESET/);
    assert.match(text, /ЖДУ/, "агент должен уметь ответить «ЖДУ», чтобы его не ждали молча");
});
