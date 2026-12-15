import test from "node:test";
import assert from "node:assert/strict";
import { relayLabel } from "./ui/relay-label.js";

test("меню отчёта показывает решение без ложной отметки доставки", () => {
    assert.equal(relayLabel("Статус: ЧАСТИЧНО.\nДАЛЬШЕ: ПЕРЕПРОГОН\n"), "Решение слота · перепрогон");
    assert.equal(relayLabel("ДАЛЬШЕ: ЖДУ ответ"), "Слот ждёт");
    assert.equal(relayLabel("ДАЛЬШЕ: ОРКЕСТРАТОРУ"), "Запрос оркестратору");
    assert.equal(relayLabel("пример ДАЛЬШЕ: ПЕРЕПРОГОН"), "Действия с блоком");
});
