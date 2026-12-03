// Полный прогон: части на этой машине — в своей папке прогона на sha прогона, а не в основной папке на её HEAD.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-frdir-"));
process.env.DASH_DATA = path.join(dir, "data");
process.env.DASH_DRY = "1";
fs.mkdirSync(process.env.DASH_DATA, { recursive: true });
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const main = path.join(dir, "main"), runDir = path.join(dir, "wt", "_fullrun");
fs.mkdirSync(main, { recursive: true });
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const g = (...a) => execFileSync("git", a, { cwd: main, encoding: "utf8", env: ENV }).trim();
g("init", "-q", "-b", "staging");
fs.writeFileSync(path.join(main, "a.txt"), "1");
g("add", "."); g("commit", "-qm", "one");
const sha1 = g("rev-parse", "HEAD");
fs.writeFileSync(path.join(main, "a.txt"), "2");
g("commit", "-qam", "two");
const { ensureRunDir, prepOnce, createFullRun, timesFromJournal } = await import("./full-run.mjs");

test("папка прогона — на sha прогона, хотя основная папка ушла вперёд; повтор — checkout на новый sha и уборка следов", async () => {
    assert.deepEqual(await ensureRunDir(sha1, { dir: runDir, main }), { ok: true });
    assert.equal(fs.readFileSync(path.join(runDir, "a.txt"), "utf8"), "1", "часть видит код прогона, а не HEAD основной папки");
    assert.equal(fs.readFileSync(path.join(main, "a.txt"), "utf8"), "2");
    fs.writeFileSync(path.join(runDir, "junk.txt"), "след прошлого прогона");
    const sha2 = g("rev-parse", "HEAD");
    assert.deepEqual(await ensureRunDir(sha2, { dir: runDir, main }), { ok: true });
    assert.equal(fs.readFileSync(path.join(runDir, "a.txt"), "utf8"), "2");
    assert.ok(!fs.existsSync(path.join(runDir, "junk.txt")), "неотслеживаемые следы убраны");
});

test("подготовка папки прогона — один раз на sha, одновременные части ждут одну подготовку", async () => {
    const ran = [];
    const sh = async (c) => { ran.push(c); await new Promise((r) => setTimeout(r, 20)); return 0; };
    await Promise.all([prepOnce("s1", () => { }, { dir: runDir, cmds: ["install"], sh }), prepOnce("s1", () => { }, { dir: runDir, cmds: ["install"], sh })]);
    assert.deepEqual(ran, ["install"]);
    await prepOnce("s1", () => { }, { dir: runDir, cmds: ["install"], sh });
    assert.deepEqual(ran, ["install"], "отметка в папке: тот же sha — без подготовки");
    await assert.rejects(prepOnce("s2", () => { }, { dir: runDir, cmds: ["bad"], sh: async () => 3 }), /подготовка папки прогона не прошла \(код 3\): bad/);
});

test("полный прогон: большие части по шаблону — корзины равной длительности по замерам; прочие части как были", async () => {
    const { balancePlan } = await import("./full-run.mjs");
    const files = { "be-int-legacy-1": ["__tests__/a.spec.ts", "__tests__/b.spec.ts"], "be-int-legacy-2": ["__tests__/c.spec.ts", "__tests__/d.spec.ts", "__tests__/e.spec.ts"] };
    const times = { "__tests__/a.spec.ts": 600, "__tests__/b.spec.ts": 500, "__tests__/c.spec.ts": 100, "__tests__/d.spec.ts": 100, "__tests__/e.spec.ts": 100 };
    const bal = { parts: ["be-int-legacy-*"], buckets: 2, input: "{part}::{files}" };
    const p = await balancePlan(["go-sdk", "be-int-legacy-1", "be-int-legacy-2"], bal, async (id) => files[id], times);
    assert.deepEqual(p.ids, ["go-sdk", "balanced-1", "balanced-2"]);
    assert.deepEqual(p.secs, [700, 700], "поровну по времени");
    assert.ok(!Object.values(p.inputs).some((x) => x.includes("a.spec.ts") && x.includes("b.spec.ts")), "долгие a и b — в разных корзинах");
    assert.match(p.inputs["balanced-1"], /^balanced-1::__tests__\/a\.spec\.ts(,|$)/);
    assert.equal(await balancePlan(["go-sdk", "be-int-legacy-1"], bal, async (id) => files[id], times), null, "одна часть по шаблону — делить нечего");
});

test("замеры частей восстанавливаются из журнала прогонов: последний замер, только полные части", () => {
    const jf = path.join(dir, "runs.jsonl");
    const rec = (o) => JSON.stringify(o) + "\n";
    fs.writeFileSync(jf,
        rec({ id: "j1", task: "parts", input: "be-int-cpa-2", fullRun: "fr1", status: "running", startedAt: 1000 }) +
        rec({ id: "j1", task: "parts", input: "be-int-cpa-2", fullRun: "fr1", status: "ok", startedAt: 1000, endedAt: 61000 }) +
        rec({ id: "j2", task: "parts", input: "be-int-cpa-2", fullRun: "fr2", status: "fail", startedAt: 100000, endedAt: 200000 }) +
        rec({ id: "j3", task: "parts", input: "be-int-legacy-1::a.spec.ts", fullRun: "fr2", status: "ok", startedAt: 0, endedAt: 5000 }) +
        rec({ id: "j4", task: "be-jest", input: "x", fullRun: "fr2", status: "ok", startedAt: 0, endedAt: 9000 }) +
        rec({ id: "j5", task: "parts", input: "guards-chain", fullRun: "fr2", status: "cancelled", startedAt: 0, endedAt: 9000 }) +
        rec({ id: "j6", task: "parts", input: "be-int-legacy-4", fullRun: "fr2", status: "ok", startedAt: 0, endedAt: 27000 }));
    assert.deepEqual(timesFromJournal("parts", jf), { "be-int-cpa-2": 100, "be-int-legacy-4": 27 });
});

test("история полного прогона чистится кнопкой; идущий прогон не трогается", async () => {
    const file = path.join(dir, "full-run.json");
    const write = (runs, times) => fs.writeFileSync(file, JSON.stringify({ runs, ...(times ? { times } : {}) }));
    const run = (id, status) => ({ id, status, startedAt: 1, sha: "abcdef1234567", parts: {}, order: [] });
    write([run("fr1", "done"), run("fr2", "cancelled")], { "be-int-cpa-2": 1528 });
    const fr = createFullRun({}, { cfg: null, file, tickMs: 0 });
    assert.match((await fr.start({ prepOnly: true })).error, /не настроен/, "без fullRun готовить нечего");
    assert.deepEqual(await fr.forget(), { ok: true, count: 2 });
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(after.runs, []);
    assert.deepEqual(after.times, { "be-int-cpa-2": 1528 }, "замеры частей переживают очистку истории: по ним порядок «долгие вперёд»");
    write([run("fr3", "running")]);
    const fr2 = createFullRun({}, { cfg: null, file, tickMs: 0 });
    const r = await fr2.forget();
    assert.equal(r.ok, false);
    assert.match(r.error, /идёт/);
    assert.match((await fr2.start({ prepOnly: true })).error, /не настроен/, "без настроенного fullRun подготовка не запускается");
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).runs.length, 1, "идущий прогон остаётся в истории");
});
