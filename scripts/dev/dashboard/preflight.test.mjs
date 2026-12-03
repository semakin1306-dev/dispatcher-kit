// preflight.test.mjs — проверка окружения до дорогих станций: дешёвый отказ вместо красного кода.
import { test } from "node:test";
import assert from "node:assert/strict";

const P = await import("./preflight.mjs");

test("дорогие станции проверяются, дешёвые — нет", () => {
    assert.equal(P.preflight({ task: "commit", run: () => ({ status: 0, stdout: "ok" }) }).ok, true);
    assert.equal(P.preflight({ task: "build", run: () => ({ status: 0, stdout: "ok" }) }).ok, true);
    assert.equal(P.preflight({ task: "build", run: () => ({ status: 3, stdout: "нет pnpm" }) }).ok, false);
});

test("удалённая машина не проверяется локальным зондом", () => {
    const r = P.preflight({ task: "parts", runOn: "lap", run: () => ({ status: 3, stdout: "нет pnpm" }) });
    assert.equal(r.ok, true);
    assert.match(r.probeOut, /удалённой/);
});

test("пустой вывод провала — всё равно причина, а не пустая строка", () => {
    const r = P.preflight({ task: "security", run: () => ({ status: 1, stdout: "" }) });
    assert.equal(r.ok, false);
    assert.ok(r.problems[0].length > 3);
});

test("классификация инфраструктурных провалов", () => {
    assert.equal(P.classifyInfra("spawn ENOENT"), "spawn");
    assert.equal(P.classifyInfra("✗ подготовка не прошла: dk_prepare"), "prepare");
    assert.equal(P.classifyInfra("✗ УПЁРЛОСЬ В ПОТОЛОК памяти: клетка 4 ГБ"), "memory");
    assert.equal(P.classifyInfra("pnpm: not found"), "path");
    assert.equal(P.classifyInfra("FAIL wv-1.test.ts"), "", "красный тест — не инфраструктура");
});

test("советы по видам инфраструктурных провалов", () => {
    assert.match(P.infraAdvice("memory"), /частями/);
    assert.match(P.infraAdvice("path"), /PATH/);
    assert.equal(P.infraAdvice(""), "");
});
