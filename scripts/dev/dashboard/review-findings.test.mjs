// review-findings.test.mjs — находки ревьюера из текста в структуру для UI-ревью.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findingCards, cardText, compactBlockers, findingsSummary, parseFindingLine, parseReviewFindings, verdictOf } from "./review-findings.mjs";

test("длинное первое замечание оставляет место последнему блокирующему пункту", () => {
    const cards = Array.from({ length: 14 }, (_, i) => ({
        id: "rc-j123-" + i, file: "server/access.ts", line: i + 1,
        defect: i === 13 ? "Отказ не отзывает доступ" : "Ошибка ".repeat(100),
        severity: "blocking", status: "open",
    }));
    const text = compactBlockers([...cards, { ...cards[0], status: "closed" }], 1760);
    assert.ok(text.length <= 1760);
    assert.equal(text.split("\n").length, 14);
    assert.match(text, /rc-j123-13 server\/access.ts:14 Отказ не отзывает доступ$/);
});

const j6029 = `── ревьюер A · opencode-go/deepseek-v4.1-flash ── — ВЕРДИКТ: ВОПРОСЫ ──
ВЕРДИКТ: ВОПРОСЫ

- \`apps/demo/tests/checks/README.md:347\` — новый раздел утверждает «прокси по умолчанию», хотя в accept-run.mjs строки нет.
- \`apps/demo/tests/checks/target.ts:119\` — отказ печатает СЫРОЕ значение переменной.
── ревьюер B · opencode/deepseek-v4.1-flash-free ── — ВЕРДИКТ: нет ответа (воздержался) ──`;

test("блоки A/B: автор, модель, вердикт; находки — на файл и строку", () => {
    const c = parseReviewFindings(j6029, { jobId: "j6029" });
    assert.equal(c.length, 2);
    assert.deepEqual(c.map((x) => [x.author.name, x.file, x.line, x.lineEnd, x.severity]), [
        ["A", "apps/demo/tests/checks/README.md", 347, 347, "blocking"],
        ["A", "apps/demo/tests/checks/target.ts", 119, 119, "blocking"],
    ]);
    assert.equal(c[0].author.model, "opencode-go/deepseek-v4.1-flash");
    assert.match(c[0].body, /прокси по умолчанию/);
});

test("ЗА — заметки не блокируют; без вердикта — note", () => {
    const text = "ВЕРДИКТ: ЗА\n- `a.ts:5` — заметка";
    const c = parseReviewFindings(text);
    assert.equal(c[0].severity, "note");
    assert.equal(c[0].verdict, "ЗА");
});

test("несколько файлов в одном пункте — несколько комментариев; диапазон строк", () => {
    const c = parseFindingLine("- `apps/a.ts:10-12` + `apps/b.ts:7` — одна причина", { verdict: "ПРОТИВ" });
    assert.deepEqual(c.map((x) => [x.file, x.line, x.lineEnd]), [["apps/a.ts", 10, 12], ["apps/b.ts", 7, 7]]);
});

test("вердикт берётся последний; сводка считает блокирующие и файлы", () => {
    assert.equal(verdictOf("ВЕРДИКТ: ВОПРОСЫ\n…\nВЕРДИКТ: ПРОТИВ"), "ПРОТИВ");
    const c = parseReviewFindings("ВЕРДИКТ: ВОПРОСЫ\n- `a.ts:1` — x\n- `a.ts:2` — y\n- `b.ts:3` — z");
    assert.equal(new Set(c.map(x => x.id)).size, 3);
    assert.deepEqual(findingsSummary(c), { total: 3, blocking: 3, byAuthor: { "—": 3 }, files: { "a.ts": 2, "b.ts": 1 } });
});

test("один дефект со ссылками на соседние файлы требует одного подтверждения", () => {
    const text = "- a.ts:1 и b.ts:2 — дефект ¦ вход ¦ test=x\n- b.ts:2 — другой дефект";
    const cards = findingCards([{name:"A",verdict:"ВОПРОСЫ",text}],{id:"j1"});
    assert.equal(cards.length,2);
    assert.deepEqual(cards[0].related,[{file:"b.ts",line:2,lineEnd:2}]);
    assert.match(cardText(cards[0]),/a.ts:1, b.ts:2/);
    assert.match(compactBlockers(cards,500),/b.ts:2 —|b.ts:2 дефект/);
});
