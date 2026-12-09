// readiness-rules.test.mjs — паспорт готовности стенда: все дыры сразу, блокеры отдельно от предупреждений.
import { test } from "node:test";
import assert from "node:assert/strict";
import { STAND_CHECKS, standReadiness, waveReadinessGaps } from "./readiness-rules.mjs";

const good = {
    standUrl: true, acceptRun: true, personas: true, seedIdempotent: true,
    secondShop: true, secondNetwork: true, demoHost: true, demoEnv: true, missingSpecs: 0,
};

test("всё на месте — готов", () => {
    const r = standReadiness(good);
    assert.equal(r.ready, true);
    assert.deepEqual(r.blockers, []);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.text, "стенд готов к приёмке");
    assert.equal(r.checks.length, STAND_CHECKS.length);
});

test("блокеры называют себя: без персон, сидов и команды приёмки проверять нечего", () => {
    const r = standReadiness({ ...good, personas: false, seedIdempotent: false, acceptRun: false });
    assert.equal(r.ready, false);
    assert.equal(r.blockers.length, 3);
    assert.match(r.text, /Персоны стенда/);
    assert.match(r.text, /Сиды идемпотентны/);
    assert.match(r.text, /Команда приёмки/);
});

test("вторая витрина/сеть и демо — предупреждения, а не блокеры", () => {
    const r = standReadiness({ ...good, secondShop: false, secondNetwork: false, demoHost: false, demoEnv: false });
    assert.equal(r.ready, true);
    assert.equal(r.blockers.length, 0);
    assert.equal(r.warnings.length, 4);
    assert.match(r.text, /готов, но часть пунктов будет «не проверено»/);
});

test("отсутствие спек — предупреждение с числом волн", () => {
    const r = standReadiness({ ...good, missingSpecs: 7 });
    assert.equal(r.ready, true);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /7 волн/);
});

test("gaps волны: деньги — владельцу, вторая витрина и демо — только если их нет", () => {
    const items = [
        { id: "i1", where: "Финансы", todo: "вывести средства", expect: "выплата", role: "owner" },
        { id: "i2", where: "Оффер", todo: "открыть чужой оффер второй сети", expect: "403" },
        { id: "i3", where: "Демо", todo: "открыть demo-хост", expect: "витрина" },
    ];
    const gaps = waveReadinessGaps(items, { secondShop: false, secondNetwork: false, demoHost: false, demoEnv: false });
    assert.deepEqual(gaps.map((g) => [g.id, g.why]), [
        ["i1", "руками владельца: деньги/почта/платёж"],
        ["i2", "нужна вторая витрина/сеть"],
        ["i3", "нужен демо-хост стенда"],
    ]);
    assert.deepEqual(waveReadinessGaps(items, good), [
        { id: "i1", why: "руками владельца: деньги/почта/платёж" },
    ]);
});
