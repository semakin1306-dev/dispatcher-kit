// preflight.test.mjs — проверка окружения до дорогих станций: дешёвый отказ вместо красного кода.
import { test } from "node:test";
import assert from "node:assert/strict";

const P = await import("./preflight.mjs");

test("дорогие станции проверяются, дешёвые — нет", () => {
    assert.equal(P.preflight({ task: "commit", run: () => ({ status: 0, stdout: "ok" }) }).ok, true);
    assert.equal(P.preflight({ task: "build", run: () => ({ status: 0, stdout: "ok" }), disk: () => ({ freeGB: 100 }) }).ok, true);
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

test("distGate: прогон на старой/отсутствующей сборке — «собери», на своей — ок (BL-0224)", () => {
    const base = { task: "be-jest", distTask: true, buildNeeded: true, fp: "fp2" };
    assert.match(P.distGate({ ...base, buildFp: "" }).why, /нет сборки/);
    assert.match(P.distGate({ ...base, buildFp: "fp1" }).why, /на другом коде/);
    assert.equal(P.distGate({ ...base, buildFp: "fp2" }).ok, true);
    assert.equal(P.distGate({ ...base, buildFp: "fp1", carriedFp: "fp2" }).ok, true, "сборка перенесена на этот код");
    assert.equal(P.distGate({ ...base, buildNeeded: false }).ok, true, "сборка не нужна");
    assert.equal(P.distGate({ ...base, task: "build", buildFp: "" }).ok, true, "сама сборка не ждёт сборки");
});

test("советы по видам инфраструктурных провалов", () => {
    assert.match(P.infraAdvice("memory"), /частями/);
    assert.match(P.infraAdvice("path"), /PATH/);
    assert.equal(P.infraAdvice(""), "");
});
