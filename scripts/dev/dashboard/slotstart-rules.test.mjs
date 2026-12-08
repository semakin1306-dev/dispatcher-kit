// slotstart-rules.test.mjs — кнопка «Запустить все слоты»: какие карточки берём и что на ней написано.
// Без браузера: чистые функции, на вход карточки «ждут вашего действия», на выход список к отправке.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readySlotCards, startAllSlots, startAllText } from "./ui/slotstart-rules.js";

const card = (id, tree, extra = {}) => ({ id, kind: "slotstart", tree, at: 1, ...extra });

test("к общему запуску — только готовые слоты, вопросы и прочие карточки не берём", () => {
    const inbox = [
        card("a", "s1"),
        { id: "b", kind: "ownerq", tree: "s2" },
        { id: "c", kind: "relay", tree: "s3" },
        card("d", "s4"),
    ];
    assert.deepEqual(readySlotCards(inbox).map((x) => x.id), ["a", "d"]);
});

test("отправляемые вручную и уже запускаемые карточки в общий запуск не попадают", () => {
    const inbox = [card("a", "s1"), card("b", "s2", { sending: true }), card("c", "s3", { queued: true }), card("d", "s4")];
    assert.deepEqual(readySlotCards(inbox, new Set(["ib|d"])).map((x) => x.id), ["a"]);
});

test("карточки, которые уже ждут места агента, общий запуск не трогает — их поднимет очередь", () => {
    const inbox = [card("a", "s1"), card("b", "s2", { waitingStart: true, waitWhy: "предел агентов" }), card("c", "s3")];
    assert.deepEqual(readySlotCards(inbox).map((x) => x.id), ["a", "c"]);
});

test("один слот — одна карточка: повтор не запускает агента второй раз", () => {
    const inbox = [card("a", "s1"), card("b", "s1"), card("c", "s2")];
    assert.deepEqual(readySlotCards(inbox).map((x) => x.id), ["a", "c"]);
});

test("пустой список и мусор не ломают запуск", () => {
    assert.deepEqual(readySlotCards(), []);
    assert.deepEqual(readySlotCards([null, {}, { kind: "slotstart" }]), []);
});

test("подпись кнопки знает число слотов", () => {
    assert.equal(startAllText(0), "Запустить все слоты");
    assert.equal(startAllText(1), "Запустить все слоты (1)");
    assert.equal(startAllText(5), "Запустить все слоты (5)");
});

test("запуск идёт по очереди и не бросает остальные слоты из-за одного отказа", async () => {
    const cards = [card("a", "s1"), card("b", "s2"), card("c", "s3")];
    const seen = [];
    const r = await startAllSlots(cards, async (c) => {
        seen.push(c.id);
        if (c.id === "b")
            throw new Error("нет памяти");
    });
    assert.deepEqual(seen, ["a", "b", "c"]);
    assert.equal(r.ok, 2);
    assert.equal(r.queued, 0);
    assert.equal(r.total, 3);
    assert.deepEqual(r.bad.map((x) => x.card.id), ["b"]);
    assert.match(r.bad[0].error.message, /нет памяти/);
});

test("упёршийся предел агентов — это очередь, а не ошибка: слот поднимется сам", async () => {
    const cards = [card("a", "s1"), card("b", "s2"), card("c", "s3")];
    const r = await startAllSlots(cards, async (c) => (c.id === "b" ? { code: 202, waiting: true, why: "предел агентов слотов проекта — 8" } : { code: 200 }));
    assert.equal(r.ok, 2);
    assert.equal(r.queued, 1);
    assert.deepEqual(r.bad, []);
});

test("пустой список — отправлять нечего, это не ошибка", async () => {
    let calls = 0;
    const r = await startAllSlots([], async () => {
        calls++;
    });
    assert.deepEqual(r, { ok: 0, queued: 0, total: 0, bad: [] });
    assert.equal(calls, 0);
});

test("страница берёт PENDING из state.js, а не из воздуха", () => {
    // Без acorn общий сторож свободных имён пропускает такие ошибки: кнопка падала с «PENDING is not defined».
    const src = fs.readFileSync(new URL("./ui/main.js", import.meta.url), "utf8");
    assert.match(src, /\bPENDING\b/, "проверка потеряла смысл: main.js больше не зовёт PENDING");
    assert.match(src, /import\s*\{[^}]*\bPENDING\b[^}]*\}\s*from\s*"\.\/state\.js"/, "PENDING зовётся, но не импортирован из state.js");
});
