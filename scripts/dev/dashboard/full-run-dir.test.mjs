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
const { ensureRunDir, prepOnce } = await import("./full-run.mjs");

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
