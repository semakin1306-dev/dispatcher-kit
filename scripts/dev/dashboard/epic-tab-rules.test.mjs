// epic-tab-rules.test.mjs — что рисует вкладка эпика: подпись, ⏸ у эпика на паузе, кнопка ⏸/▶ и подсказка.
// Владелец 04.12.2026: «сделай во вкладках эпика паузы и плей. Плей — эпик в работе, пауза — запрет на любые операции».
//   node --test scripts/dev/dashboard/epic-tab-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { epicTab, tabLabel, tabPaused, tabWhen } from "./epic-tab-rules.mjs";

const EPIC = {
    id: "cabinet-honesty",
    title: "Кабинет без вранья: деньги, экраны, тексты",
    status: "open",
    orchBranch: "dev/epic-cabinet-honesty",
    slots: 6,
    pausedAt: "",
};

test("эпик в работе: подпись без метки, кнопка ставит паузу", () => {
    const t = epicTab(EPIC);
    assert.equal(t.label, "Кабинет без вранья");
    assert.equal(t.paused, false);
    assert.equal(t.mark, "");
    assert.equal(t.action, "pause");
    assert.equal(t.icon, "pause");
    assert.equal(t.button, true);
    assert.match(t.hint, /ветка оркестратора: dev\/epic-cabinet-honesty/);
    assert.match(t.hint, /слотов: 6/);
    assert.doesNotMatch(t.hint, /НА ПАУЗЕ/);
    assert.match(t.actionTitle, /Пауза: остановить всё по эпику/);
});

test("эпик на паузе: метка ⏸, кнопка возвращает в работу, в подсказке — время и что стоит", () => {
    const t = epicTab({ ...EPIC, pausedAt: "2026-12-04T06:29:00.000Z" });
    assert.equal(t.paused, true);
    assert.equal(t.mark, "pause");
    assert.equal(t.action, "resume");
    assert.equal(t.icon, "play");
    assert.match(t.hint, /⏸ ЭПИК НА ПАУЗЕ с \d\d\.\d\d, \d\d:\d\d: агенты, прогоны, вливы, спеки и правки стоят/);
    assert.match(t.actionTitle, /Снять паузу/);
});

test("подпись — до двоеточия; без названия — id", () => {
    assert.equal(tabLabel(EPIC), "Кабинет без вранья");
    assert.equal(tabLabel({ id: "x", title: "" }), "x");
    assert.equal(epicTab({ id: "x" }).label, "x");
});

test("признак паузы — только поле реестра; пустое и битое время не ломают вкладку", () => {
    assert.deepEqual(tabPaused({}), { paused: false, since: "" });
    assert.deepEqual(tabPaused({ pausedAt: "2026-12-04T06:29:00.000Z" }), { paused: true, since: "2026-12-04T06:29:00.000Z" });
    assert.equal(tabWhen("не дата"), "");
    assert.equal(tabWhen(""), "");
    const t = epicTab({ ...EPIC, pausedAt: "не дата" });
    assert.equal(t.paused, true); // поле есть — эпик стоит, даже если время не разобрать
    assert.match(t.hint, /ЭПИК НА ПАУЗЕ:/); // без « с …» — время неизвестно
});

test("закрытый эпик: кнопку паузы не рисуем — паузить нечего", () => {
    assert.equal(epicTab({ ...EPIC, status: "closed" }).button, false);
});
