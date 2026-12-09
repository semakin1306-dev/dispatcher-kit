// review-findings.test.mjs — находки ревьюера из текста в структуру для UI-ревью.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findingsSummary, parseFindingLine, parseReviewFindings, verdictOf } from "./review-findings.mjs";

const j6029 = `── ревьюер A · opencode-go/deepseek-v4.1-flash ── — ВЕРДИКТ: ВОПРОСЫ ──
ВЕРДИКТ: ВОПРОСЫ

- \`apps/storefront/tests/e2e/acceptance/README.md:347\` — новый раздел утверждает «прокси по умолчанию», хотя в accept-run.mjs строки нет.
- \`apps/storefront/tests/e2e/acceptance/target.ts:119\` — отказ печатает СЫРОЕ значение переменной.
── ревьюер B · opencode/deepseek-v4.1-flash-free ── — ВЕРДИКТ: нет ответа (воздержался) ──`;

test("блоки A/B: автор, модель, вердикт; находки — на файл и строку", () => {
    const c = parseReviewFindings(j6029, { jobId: "j6029" });
    assert.equal(c.length, 2);
    assert.deepEqual(c.map((x) => [x.author.name, x.file, x.line, x.lineEnd, x.severity]), [
        ["A", "apps/storefront/tests/e2e/acceptance/README.md", 347, 347, "blocking"],
        ["A", "apps/storefront/tests/e2e/acceptance/target.ts", 119, 119, "blocking"],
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
    assert.deepEqual(findingsSummary(c), { total: 3, blocking: 3, byAuthor: { "—": 3 }, files: { "a.ts": 2, "b.ts": 1 } });
});
