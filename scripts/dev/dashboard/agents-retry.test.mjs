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
    assert.deepEqual(A.turnFailPlan(1), { try: 1, retryIn: 30e3, kind: "other" });
    assert.deepEqual(A.turnFailPlan(2), { try: 2, retryIn: 120e3, kind: "other" });
    assert.deepEqual(A.turnFailPlan(3), { try: 3, escalate: true, kind: "other" });
    assert.deepEqual(A.turnFailPlan(9), { try: 9, escalate: true, kind: "other" }, "дальше — только тревога");
});

test("мусор на входе не ломает правило: считаем первой попыткой", () => {
    assert.deepEqual(A.turnFailPlan(0), { try: 1, retryIn: 30e3, kind: "other" });
    assert.deepEqual(A.turnFailPlan(undefined), { try: 1, retryIn: 30e3, kind: "other" });
    assert.equal(A.turnFailPlan("2").retryIn, 120e3);
});

test("429/402/сеть — разные паузы: баланс не повторяем, лимит ждём дольше сети", async () => {
    const R = await import("./turn-rules.mjs");
    assert.equal(R.failKind('ACP: Internal error: turn failed: 402: {"code":"INSUFFICIENT_BALANCE"}'), "balance");
    assert.equal(R.failKind('429: {"type":"rate_limit_error"}'), "rate");
    assert.equal(R.failKind("Your workspace has reached the concurrency limit for this model"), "rate");
    assert.equal(R.failKind("Client network socket disconnected (ECONNRESET)"), "network");
    assert.equal(R.failKind("cancelled"), "cancel");
    assert.deepEqual(A.turnFailPlan(1, "rate"), { try: 1, retryIn: 60e3, kind: "rate" });
    assert.deepEqual(A.turnFailPlan(3, "rate"), { try: 3, retryIn: 15 * 60e3, kind: "rate" });
    assert.equal(A.turnFailPlan(1, "balance").pause, true, "баланс — не повторять");
    const j = R.retryJitter("tr-backend6", 60e3, () => 0);
    assert.ok(j >= 60e3 && j < 76e3, String(j));
});

test("детектор «агент гоняет задачу диспетчерской»", () => {
    assert.equal(A.selfRunOf("pnpm security:check 2>&1 | tail -25"), "security:check");
    assert.equal(A.selfRunOf("npx tsc -p apps/backend/tsconfig.json"), "tsc");
    assert.equal(A.selfRunOf("pnpm --filter @demo/app build 2>&1 | tail -5"), "сборка пакетов");
    assert.equal(A.selfRunOf("npx jest __tests__/a.spec.ts"), "jest");
    assert.equal(A.selfRunOf("git status --short | head -20"), "", "обычные команды не трогаем");
    assert.equal(A.selfRunOf(""), "");
});

test("подсказка повтора существует и не пустая", async () => {
    const { prompt } = await import("../prompts.mjs");
    const text = prompt("turn-retry", { why: "ECONNRESET" });
    assert.match(text, /ECONNRESET/);
    assert.match(text, /ЖДУ/, "агент должен уметь ответить «ЖДУ», чтобы его не ждали молча");
});

test("блок «Попутно» не разрастается: последние 12 сведений, каждое до 300 знаков", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ at: 1700000000000 + i * 60000, text: "сведение " + i + " " + "x".repeat(400) }));
    const text = A.heldDigest(items, () => "10:00");
    const lines = text.split("\n");
    assert.equal(lines.length, 13, "12 сведений + строка про остаток");
    assert.match(text, /сведение 19/, "берём самые новые");
    assert.doesNotMatch(text, /сведение 7 /, "старые не тащим");
    assert.match(text, /ещё 8 сведений/);
    assert.ok(lines[0].length < 320, "строка обрезана: " + lines[0].length);
});

test("ротация сессии слота: по порогу и не чаще получаса, только при явном включении", () => {
    const base = { ctxTok: 150000, on: true, now: 10 * 3600e3 };
    assert.equal(A.rotateSlotDue(base), true, "контекст перерос порог — меняем сессию");
    assert.equal(A.rotateSlotDue({ ...base, on: false }), false, "выключенную ротацию не трогаем");
    assert.equal(A.rotateSlotDue({ ...base, ctxTok: 1000 }), false, "маленький контекст не трогаем");
    assert.equal(A.rotateSlotDue({ ...base, busy: true }), false, "во время хода не трогаем");
    assert.equal(A.rotateSlotDue({ ...base, isOrchKey: true }), false, "у оркестратора своя ротация");
    assert.equal(A.rotateSlotDue({ ...base, rotatedAt: base.now - 5 * 60e3 }), false, "пять минут назад уже меняли");
    assert.equal(A.rotateSlotDue({ ...base, rotatedAt: base.now - 31 * 60e3 }), true, "через полчаса — снова можно");
    assert.equal(A.SLOT_ROTATE_TOKENS, 120000, "порог по умолчанию — 120 тыс. токенов");
    assert.equal(process.env.DASH_SLOT_ROTATE, undefined, "тест идёт с настройкой по умолчанию");
    assert.equal(A.slotRotateOn(), false, "измерение не должно сбрасывать контекст");
});

test("два запроса запуска делят одну попытку, после ошибки можно повторить", async () => {
    const first = A.startAgent("orchestrator@demo", { resume: true });
    assert.equal(A.startAgent("orchestrator@demo"), first);
    const other = A.startAgent("orchestrator@other");
    assert.notEqual(other, first);
    await Promise.all([assert.rejects(first, /сухой режим/), assert.rejects(other, /сухой режим/)]);
    const next = A.startAgent("orchestrator@demo");
    assert.notEqual(next, first);
    await assert.rejects(next, /сухой режим/);
});

test("после перезапуска восстанавливаем размер контекста только у прежней сессии", () => {
    const saved = { id: "s1", ctxTok: 142162 };
    assert.equal(A.resumedContext(saved, "s1"), 142162);
    for (const id of ["s2", null, undefined]) assert.equal(A.resumedContext(saved, id), 0);
    for (const ctxTok of [undefined, -1, "123", Infinity]) assert.equal(A.resumedContext({ id: "s1", ctxTok }, "s1"), 0);
    assert.equal(A.resumedContext(undefined, "s1"), 0);
});
