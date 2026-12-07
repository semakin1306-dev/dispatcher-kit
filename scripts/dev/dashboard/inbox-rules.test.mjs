import { test } from "node:test";
import assert from "node:assert/strict";
const R = await import("./inbox-rules.mjs");

test("нормализация: регистр, пунктуация, нумерация пунктов", () => {
    assert.equal(R.normQuestion("1) Влить WV-1208?"), "влить wv-1208");
    assert.equal(R.normQuestion("  влить   wv-1208!  "), "влить wv-1208");
    assert.equal(R.normQuestion("2. Можно «влить»?"), "можно влить");
});

test("ключи вопроса: волна, решение, файл", () => {
    assert.deepEqual(R.questionKeys("Влить WV-1208 по Р4 в apps/x.ts?").sort(), ["apps/x.ts", "WV-1208", "Р4"].sort());
});

test("склейка: точное совпадение и общая сущность, закрытые пропускаются", () => {
    const cards = [
        { kind: "ownerq", tree: "П1", text: "1) Влить WV-1208?" },
        { kind: "ownerq", tree: "П2", text: "Влить wv-1208 в staging?", },
        { kind: "ownerq", tree: "П3", text: "Влить WV-1208?", closed: true },
    ];
    const a = R.findDuplicateQuestion(cards, "влить WV-1208", { ignoreTree: "П1" });
    assert.ok(a && a.card.tree === "П2", "своё дерево не считается повтором");
    assert.equal(R.findDuplicateQuestion([{ kind: "ownerq", text: "Про цену?" }], "Про скидку?"), null);
});

test("память ответа: тот же вопрос узнаётся, другой — нет; просроченный не берётся", () => {
    const now = Date.UTC(2026, 11, 5, 12);
    const answers = [
        { q: "1) Влить WV-1223 в staging?", a: "Вливай", at: now - 2 * 86400e3 },
        { q: "Менять ли колонку в apps/x.ts?", a: "Нет, оставь", at: now - 30 * 86400e3 },
    ];
    assert.equal(R.recallAnswer(answers, "Влить WV-1223?", { now }).a, "Вливай", "тот же вопрос после ротации — ответ помним");
    assert.equal(R.recallAnswer(answers, "Менять ли колонку в apps/x.ts?", { now }), null, "старше 14 суток — не берём");
    assert.equal(R.recallAnswer(answers, "Влить WV-1224?", { now }), null, "другая волна — другой вопрос");
    assert.match(R.ownerReuseText(answers[0], "05.12"), /уже отвечал 05\.12: «Вливай»/);
    assert.deepEqual(R.answersBrief(answers, { now, n: 5 }).length, 1, "в вводную — только свежие");
});

test("безопасный дефолт: рекомендация или «по умолчанию» — «ждём, работаем» (BL-0207)", () => {
    assert.equal(R.hasSafeDefault("1. Влить WV-1223?\n(а) Да — рекомендую\n(б) Нет"), true);
    assert.equal(R.hasSafeDefault("Работаем по умолчанию: вариант (а)"), true);
    assert.equal(R.hasSafeDefault("1. Влить WV-1223?\n(а) Да\n(б) Нет"), false);
});

test("подписка и возраст", () => {
    const c = { tree: "П1", asked: [] };
    R.subscribeQuestion(c, "Т2");
    assert.deepEqual(c.asked, ["П1", "Т2"]);
    const now = Date.UTC(2026, 11, 3, 12);
    assert.equal(R.waitAge(now - 14 * 3600e3, now), "14 ч");
    assert.equal(R.waitAge(now - 25 * 3600e3, now), "1 сут");
    assert.equal(R.waitAge(now - 35 * 60e3, now), "35 мин");
    assert.equal(R.oldestQuestion([{ kind: "ownerq", at: now - 3600e3, text: "a" }, { kind: "ownerq", at: now - 7200e3, text: "b" }], now).text, "b");
});
