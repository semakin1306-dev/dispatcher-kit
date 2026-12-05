// station-rules.test.mjs — путь вагона по станциям: где он сейчас, что пройдено раньше (возврат назад),
// что снято вручную. Владелец 04.12.2026: «странно прописываются станции при возвращении назад — может надо
// как-то иначе показывать, что тест вернулся назад».
//   node --test scripts/dev/dashboard/station-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { LEAD_STAGES, SOFT_STAGES, backText, behindCount, stageGlyph, stageHint, stationMarks } from "./station-rules.mjs";

const st = (id, done, extra = {}) => ({ id, label: id, done, source: done ? "auto" : "none", hint: "", ...extra });
// обычный ход: подготовка и код пройдены, проверки идут — cur = tests (4)
const FWD = [
    st("plan", true), st("red", true), st("impl", true), st("build", true), st("tests", false),
    st("review", false), st("commit", false), st("staging", false), st("stand", false),
];
// возврат назад: агент правил код после проверок — cur = impl (2), а build/tests/review/commit/staging уже были пройдены
const BACK = [
    st("plan", true), st("red", true), st("impl", false), st("build", true), st("tests", true),
    st("review", true), st("commit", true), st("staging", true), st("stand", false),
];

test("вагон идёт вперёд: указатель на первой непройденной, ничего не «позади»", () => {
    const m = stationMarks(FWD, 4);
    assert.deepEqual(m.map((x) => x.pointer), FWD.map((_, i) => i === 4));
    assert.equal(m.filter((x) => x.behind).length, 0);
    assert.equal(behindCount(FWD, 4), 0);
    assert.equal(backText(FWD, 4), "");
});

test("вагон вернулся назад: станции после указателя — «пройдено раньше», а не просто зелёные", () => {
    const m = stationMarks(BACK, 2);
    const behind = m.filter((x) => x.behind).map((x) => x.id);
    assert.deepEqual(behind, ["build", "tests", "review", "commit", "staging"]);
    assert.equal(behindCount(BACK, 2), 5);
    assert.match(backText(BACK, 2), /вернулся на «impl»/);
    assert.match(backText(BACK, 2), /пройдены раньше/);
    assert.equal(m.find((x) => x.id === "build").stale, true);
    assert.equal(m.find((x) => x.id === "stand").behind, false, "непройденная станция позади указателя — не «пройдена раньше»");
});

test("галочка станции: ✓ пройдено, ↩ пройдено раньше, ✕ снято вручную, ? вопрос, пусто — не пройдено", () => {
    const m = stationMarks([st("plan", true), st("impl", false), st("build", true), st("tests", false, { source: "manual" }), st("review", false, { q: true })], 1);
    assert.deepEqual(m.map(stageGlyph), ["✓", "", "↩", "✕", "?"]);
    assert.equal(stageGlyph({ done: false, source: "none" }), "");
});

test("снятая вручную станция — «снято вручную», а не «не пройдено»", () => {
    const m = stationMarks([st("plan", true), st("impl", true), st("tests", false, { source: "manual", hint: "снято вручную" })], 3);
    assert.equal(m[2].cancelled, true);
    assert.match(stageHint(m[2]), /снято вручную/);
});

test("мягкая станция «проверять нечего» — свой глиф · и подсказка, а не ✓ проверки", () => {
    const m = stationMarks([st("secrets", true, { optional: true, hint: "секретов в правке нет" })]);
    assert.equal(stageGlyph(m[0]), "·", "нечего проверять — не та же галочка, что проверено");
    assert.match(stageHint(m[0]), /проверять нечего: секретов в правке нет/);
    assert.equal(stageGlyph({ done: true, optional: false }), "✓", "честная проверка остаётся ✓");
});

test("подсказка возврата говорит, к чему относится отметка", () => {
    const m = stationMarks(BACK, 2);
    const h = stageHint(m.find((x) => x.id === "tests"), "impl");
    assert.match(h, /пройдено раньше/);
    assert.match(h, /до возврата на «impl»/);
    assert.match(h, /на нынешнем коде проверка ещё не шла/);
});

test("всё пройдено (cur за концом) — ни указателя, ни возврата; пустой путь не падает", () => {
    const m = stationMarks(BACK, BACK.length);
    assert.equal(m.some((x) => x.pointer), false);
    assert.equal(backText(BACK, BACK.length), "");
    assert.deepEqual(stationMarks([], -1), []);
    assert.equal(backText([], -1), "");
    assert.deepEqual(LEAD_STAGES, ["plan", "red"]);
    assert.ok(SOFT_STAGES.includes("rollback") && SOFT_STAGES.includes("copy"));
});

test("мягкие станции («правка не касается») не считаются пройденными раньше — у них нет проверки на прошлом круге", () => {
    // вагон вернулся на «Код»: проверки позади пройдены, а мягкие станции — «не касается», их ↩ не рисуем
    const path = [...BACK.slice(0, 8), st("secrets", true, { hint: "секретов в правке нет" }), st("rollback", true, { hint: "решается перед выкатом" })];
    const m = stationMarks(path, 2);
    assert.equal(m.find((x) => x.id === "secrets").behind, false);
    assert.equal(m.find((x) => x.id === "rollback").behind, false);
    assert.equal(m.find((x) => x.id === "tests").behind, true);
});
