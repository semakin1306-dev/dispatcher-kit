// boot-rules.test.mjs — текст экрана запуска: сколько идёт сборка снимка, когда говорить «дольше обычного»,
// когда предлагать перезагрузку. Владелец 04.12.2026: «пульт завис и не поднялся» — а на экране крутились бодрые
// подписи без счёта времени. Теперь экран говорит правду; правила проверяются здесь.
//   node --test scripts/dev/dashboard/boot-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOT_NORMAL_MS, BOOT_RELOAD_MS, BOOT_STUCK_MS, bootText, durText } from "./boot-rules.mjs";

test("длительность читается по-человечески", () => {
    assert.equal(durText(0), "0 с");
    assert.equal(durText(12_000), "12 с");
    assert.equal(durText(59_400), "59 с");
    assert.equal(durText(60_000), "1 мин");
    assert.equal(durText(80_000), "1 мин 20 с");
    assert.equal(durText(600_000), "10 мин");
});

test("обычная сборка: «Поднимаю пульт», без паники и без перезагрузки", () => {
    const t = bootText({ ms: 8_000, phase: "git по папкам" });
    assert.equal(t.tone, "wait");
    assert.equal(t.step, "Поднимаю пульт…");
    assert.match(t.sub, /идёт 8 с/);
    assert.match(t.sub, /git по папкам/);
    assert.equal(t.reload, false);
    assert.equal(t.reloadAfterMs, BOOT_RELOAD_MS - 8_000);
});

test("дольше обычного: тон меняется, срок перезагрузки виден, но сама она не предлагается", () => {
    const t = bootText({ ms: BOOT_NORMAL_MS + 5_000 });
    assert.equal(t.tone, "slow");
    assert.match(t.step, /Всё ещё собираю снимок/);
    assert.match(t.sub, /дольше обычного/);
    assert.equal(t.reload, false);
    assert.ok(t.reloadAfterMs > 0);
});

test("очень долго: страница сама перезагружается и говорит, что делать, если не поможет", () => {
    const t = bootText({ ms: BOOT_STUCK_MS + 1_000 });
    assert.equal(t.tone, "stuck");
    assert.match(t.step, /не поднимается/);
    assert.match(t.sub, /10 мин/);
    assert.match(t.sub, /перезапустите диспетчерскую/);
    assert.equal(t.reload, true);
});

test("нет связи: причина и что делать, перезагрузка предлагается сразу", () => {
    const t = bootText({ offline: true, ms: 3_000 });
    assert.equal(t.tone, "offline");
    assert.match(t.step, /Нет связи/);
    assert.match(t.sub, /server\.mjs/);
    assert.equal(t.reload, true);
});

test("причина от сервера попадает в текст, а не теряется", () => {
    const t = bootText({ ms: 20_000, why: "Снимок ждёт git." });
    assert.match(t.sub, /Снимок ждёт git\./);
});
