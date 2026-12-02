// task-specs.test.mjs — проверка «есть ли спеки под фильтр задачи» (epics.mjs, taskSpecMatches). От неё зависит,
// поставится ли прогон вообще: у фильтра-списка через запятую она раньше не находила ни одной спеки, и станция
// «Тесты» стояла красной, хотя спеки были (02.12.2026, Т1).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "task-specs-"));
process.env.DASH_DRY = "1";
process.env.DASH_DATA = DATA;
{
    const demo = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "fixtures", "project.demo.json"), "utf8"));
    const file = path.join(DATA, "project.json");
    fs.writeFileSync(file, JSON.stringify(demo));
    process.env.DISPATCHER_PROJECT = file;
    process.env.DISPATCHER_MAIN = path.join(DATA, "main");
    process.env.DISPATCHER_WT = path.join(DATA, "wt");
}

const TREE = path.join(DATA, "tree");
const SPECS = path.join(TREE, "apps", "storefront", "utils", "__tests__");
fs.mkdirSync(SPECS, { recursive: true });
for (const n of ["wv-1206-stat-dimensions.spec.ts", "wv-1207-stat-dimensions.spec.ts", "wv-9999-other.spec.ts"])
    fs.writeFileSync(path.join(SPECS, n), "");

// Задачи как в конфиге проекта: у sf-vitest ввод — список подстрок, у be-jest — шаблон.
const FAKE = {
    tasks: {
        "sf-vitest": { input: { label: "подстрока спеки, через запятую" }, cwd: "apps/storefront" },
        "be-jest": { input: { label: "шаблон" }, cwd: "apps/storefront" },
        "sf-typecheck": {},
    },
};

let E;
before(async () => {
    E = await import("./epics.mjs");
});

test("фильтр-список через запятую находит спеки (Т1: станция «Тесты» стояла)", () => {
    assert.equal(E.taskSpecMatches(TREE, "sf-vitest", "wv-1207,wv-1206", FAKE), 2);
    assert.equal(E.taskSpecMatches(TREE, "sf-vitest", "wv-1207|wv-1206", FAKE), 2, "через | — тоже список");
});

test("шаблон-регулярка работает как раньше, чужое имя спек не находит", () => {
    assert.equal(E.taskSpecMatches(TREE, "be-jest", "wv-120[67]", FAKE), 2);
    assert.equal(E.taskSpecMatches(TREE, "be-jest", "wv-1207|wv-1206", FAKE), 2);
    assert.equal(E.taskSpecMatches(TREE, "sf-vitest", "wv-0000", FAKE), 0, "пустой фильтр по-прежнему отказ");
    assert.equal(E.taskSpecMatches(TREE, "sf-vitest", "", FAKE), null, "пустой ввод — не фильтр");
    assert.equal(E.taskSpecMatches(TREE, "sf-typecheck", "wv-1207", FAKE), null, "у задачи без ввода фильтра нет");
});
