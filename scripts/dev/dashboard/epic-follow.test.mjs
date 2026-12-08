// Папка эпика подтягивается до staging: перемотка, а при разошедшейся ветке эпика — слияние без конфликта.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-follow-"));
process.env.DASH_DATA = path.join(dir, "data");
process.env.DASH_DRY = "1";
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const repo = path.join(dir, "r");
fs.mkdirSync(repo);
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const g = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: ENV }).trim();
const put = (f, t) => fs.writeFileSync(path.join(repo, f), t);
g("init", "-q", "-b", "staging");
// Слияние внутри followStaging идёт своим вызовом git без ENV теста: без имени почты на CI оно падает.
// autocrlf на Windows-раннере превратил бы LF в CRLF и сломал сравнение содержимого.
g("config", "user.name", "t"); g("config", "user.email", "t@t");
g("config", "core.autocrlf", "false"); g("config", "core.eol", "lf");
put("a.txt", "a\n"); put("b.txt", "b\n");
g("add", "."); g("commit", "-qm", "base");
g("switch", "-q", "-c", "dev/epic-x");
put("plan.md", "план эпика\n"); g("add", "plan.md"); g("commit", "-qm", "план");
g("switch", "-q", "staging");
put("a.txt", "a2\n"); g("commit", "-qam", "влив волны");
g("switch", "-q", "dev/epic-x");
const { followStaging } = await import("./epics.mjs");

test("ветка эпика разошлась со staging (своя фиксация плана) — не «быстрая перемотка невозможна», а слияние; незакоммиченное на месте", async () => {
    put("draft.md", "черновик оркестратора\n");
    const r = await followStaging(repo);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.how, "merge");
    assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8"), "a2\n");
    assert.equal(fs.readFileSync(path.join(repo, "draft.md"), "utf8"), "черновик оркестратора\n");
    assert.equal((await followStaging(repo)).text, "уже на staging");
});

test("слияние дало бы конфликт — папка не тронута, причина с файлами", async () => {
    g("switch", "-q", "staging");
    put("b.txt", "b-staging\n"); g("commit", "-qam", "staging b");
    g("switch", "-q", "dev/epic-x");
    put("b.txt", "b-epic\n"); g("commit", "-qam", "эпик b");
    const head = g("rev-parse", "HEAD");
    const r = await followStaging(repo);
    assert.equal(r.ok, false);
    assert.match(r.text, /конфликт: b\.txt/);
    assert.equal(g("rev-parse", "HEAD"), head);
    assert.equal(g("status", "--porcelain", "--untracked-files=no"), "");
});
