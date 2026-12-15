// spec-plan.test.mjs — план прогона по спекам (regress.mjs). Один и тот же набор приходит и списком спек, и фильтром,
// и второй раз ставиться не должен: 02.12.2026 18 спек ехали дважды за 23 секунды под разными строками ввода.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "spec-plan-"));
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

const KEY = "wv0000-sample", FP = "aaaa1111bbbb2222";
const T = { key: KEY, path: path.join(DATA, "tree"), fp: FP, suites: [] };
fs.mkdirSync(T.path, { recursive: true });

let R, S;
before(async () => {
    R = await import("./regress.mjs");
    S = (await import("./state.mjs")).S;
});
beforeEach(() => {
    S.jobs = [];
    S.snap = { trees: [T] };
});

const job = (o = {}) => ({ id: "j1", tree: KEY, task: "api-test", input: "", status: "ok", fpStart: FP, fpEnd: FP, queuedAt: 1, startedAt: 1, endedAt: 2, ...o });

test("живой прогон закрывает свои спеки: второй набор с теми же спеками не ставится", () => {
    S.jobs = [job({ id: "j1", status: "running", fpEnd: "", input: "a\\.spec\\.ts|b\\.spec\\.ts" })];
    const plan = R.specsPlan(T, "api-test", "a\\.spec\\.ts|b\\.spec\\.ts");
    assert.deepEqual(plan.all, ["a.spec.ts", "b.spec.ts"]);
    assert.deepEqual(plan.todo, [], "пока прогон идёт, те же спеки второй раз не ставим");
});

test("часть спек в работе — план оставляет только недостающие", () => {
    S.jobs = [job({ id: "j1", status: "queued", fpEnd: "", input: "a\\.spec\\.ts" })];
    const plan = R.specsPlan(T, "api-test", "a\\.spec\\.ts|b\\.spec\\.ts");
    assert.deepEqual(plan.todo, ["b.spec.ts"]);
});

test("фильтр без истории прогонов не сужается: план не выдумывает спеки", () => {
    assert.equal(R.specsPlan(T, "api-test", "wv-1207|wv-1206"), null);
    assert.equal(R.specsPlan(T, "lint", ""), null, "задача без ввода спек — не наш случай");
});

test("немедленная просьба исключает занятые спеки, сохраняя адресные проверки и фильтры", () => {
    S.jobs = [job({ status: "running", input: "a.spec.ts" })];
    const req = { task: "api-test", input: "a.spec.ts|b.spec.ts" };
    assert.deepEqual(R.namesOfInput(req.task, R.requestedRun(T, req).input), ["b.spec.ts"]);
    assert.equal(R.requestedRun(T, { ...req, input: "a.spec.ts" }), null);
    for (const r of [{ ...req, targetMachine: "other" }, { ...req, input: "a|b" }])
        assert.equal(R.requestedRun(T, r), r);
    assert.equal(R.requestedRun(null, req), req);
});

test("проверка старого кода не покрывает новую просьбу", () => {
    S.jobs = [job({ status: "running", fpStart: "old", input: "a.spec.ts" })];
    const req = { task: "api-test", input: "a.spec.ts" };
    assert.equal(R.requestedRun(T, req), req);
});
