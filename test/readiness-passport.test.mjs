// readiness-passport.test.mjs — паспорт стенда из файла фактов: готов — код 0, не готов — код 1 и блокеры в выводе.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dk-passport-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const TOOL = path.join(import.meta.dirname, "..", "tools", "readiness-passport.mjs");
const run = (facts) => {
    const f = path.join(TMP, "facts-" + Math.random().toString(36).slice(2) + ".json");
    fs.writeFileSync(f, JSON.stringify(facts));
    return spawnSync(process.execPath, [TOOL, f], { encoding: "utf8" });
};

test("все факты на месте — код 0 и «готов»", () => {
    const r = run({ standUrl: true, acceptRun: true, personas: true, seedIdempotent: true, secondShop: true, secondNetwork: true, demoHost: true, demoEnv: true, missingSpecs: 0 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /стенд готов к приёмке/);
    assert.match(r.stdout, /✓ Стенд отвечает/);
});

test("блокер — код 1, в выводе названы блокеры и предупреждения отдельно", () => {
    const r = run({ standUrl: true, acceptRun: true, personas: false, seedIdempotent: false, secondShop: false, missingSpecs: 3 });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /стенд не готов/);
    assert.match(r.stdout, /✗ Персоны стенда/);
    assert.match(r.stdout, /✗ Сиды идемпотентны/);
    assert.match(r.stdout, /· Вторая витрина/);
    assert.match(r.stdout, /· У волн есть спеки/);
    assert.doesNotMatch(r.stdout, /✓ Персоны стенда/);
});
