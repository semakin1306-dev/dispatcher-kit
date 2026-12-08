// dispatch-rules-d4-d6.test.mjs — правила Д4–Д6: потолки, решения эпика, смоук заголовков, окно вылива, вид влива.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const A = await import("./accept-rules.mjs");
const C = await import("./commit-rules.mjs");
const E = await import("./epic-rules.mjs");
const D = await import("./decisions.mjs");
const S = await import("./smoke-rules.mjs");
const W = await import("./merge-window.mjs");

test("потолок accept-ask: три прогона на отпечатке, четвёртый не ставим", () => {
    const jobs = [1, 2, 3].map((n) => ({ task: "accept-ask", tree: "s1", fpStart: "A", status: "fail" }));
    assert.equal(A.askCapReached(jobs, { tree: "s1", fp: "A" }).reached, true);
    assert.equal(A.askCapReached(jobs, { tree: "s1", fp: "B" }).reached, false, "новый код — новый счётчик");
    assert.equal(A.askCapReached([], { tree: "s1", fp: "A" }).reached, false);
});

test("автоприёмка: три красных подряд — стоп с причиной", () => {
    assert.equal(A.acceptStreak({ consecutiveRed: 2 }).stop, false);
    const s = A.acceptStreak({ consecutiveRed: 3, lastReason: "спека i2 упала" });
    assert.equal(s.stop, true);
    assert.match(s.why, /i2/);
});

test("вид влива: переключающий и нейтральный", () => {
    assert.equal(C.commitKind(["db/migrations/003.sql"], "chore: миграция").kind, "switch");
    assert.equal(C.commitKind(["src/x.ts"], "feat: правка").kind, "neutral");
    assert.equal(C.commitKind(["apps/web/.env.production"], "chore").kind, "switch");
    assert.equal(C.commitKind(["src/flags.ts"], "feat: новый флаг").kind, "switch");
});

test("слот без плана: отказ, с решением или --force-owner — можно", () => {
    assert.equal(E.slotCreateGuard({}).ok, false);
    assert.match(E.slotCreateGuard({}).why, /план волны или слово владельца/);
    assert.equal(E.slotCreateGuard({ decisionId: "Р8" }).ok, true);
    assert.match(E.slotCreateGuard({ forceOwner: true }).why, /force-owner/);
    assert.equal(E.planReady({ inGit: false }).why, "план есть локально, но не закоммичен");
    assert.match(E.planReady({ inGit: true, onServer: false }).why, /не доехал/);
});

test("решения эпика: запись заменяет ту же область, allows понимает **", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dec-"));
    const f = D.decisionsFile(dir);
    D.addDecision(f, { scope: "scripts/**", allow: true, epic: "e1", by: "владелец" });
    D.addDecision(f, { scope: "scripts/**", allow: true, epic: "e1", by: "владелец" });
    const list = D.readDecisions(f);
    assert.equal(list.length, 1, "дубликат не появился");
    assert.equal(D.allows(list, "scripts/dev/x.mjs"), true);
    assert.equal(D.allows(list, "apps/x.ts"), false);
    D.addDecision(f, { scope: "apps/*.ts", allow: true, epic: "e1" });
    assert.equal(D.allows(D.readDecisions(f), "apps/x.ts"), true);
});

test("смоук: расхождение заголовков стенд/прод ловится", () => {
    const p = S.headerParity({
        stand: { "/api": { "access-control-allow-origin": "*", "x-frame-options": "DENY" } },
        prod: { "/api": { "access-control-allow-origin": "https://shop.example.com", "x-frame-options": "DENY" } },
    });
    assert.equal(p.same, false);
    assert.equal(p.diffs.length, 1);
    assert.match(S.smokeCard(p.diffs[0]), /стенд отвечает иначе/);
});

test("окно выката — один вопрос, а не три", () => {
    const q = W.mergeWindowQuestion({ when: "03.12 22:00", wagons: [{ wave: "WV-1" }, { tag: "П2" }], stand: "витрина" });
    assert.match(q, /Окно: 03\.12 22:00/);
    assert.match(q, /WV-1, П2/);
    assert.match(q, /витрина/);
    assert.match(q, /Влить\?/);
});
