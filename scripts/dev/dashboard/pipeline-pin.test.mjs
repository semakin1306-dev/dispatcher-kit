import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dk-pin-"));
const main = path.join(dir, "main"), wt = path.join(dir, "wt"), slot = path.join(wt, "s1"), prod = path.join(wt, "_main");
const g = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const commit = (cwd, label) => g(cwd, "commit", "--allow-empty", "-qm", label);
const sha = (cwd, ref = "HEAD") => g(cwd, "rev-parse", ref);

fs.mkdirSync(main);
g(main, "init", "-q", "-b", "staging");
g(main, "config", "user.name", "Test");
g(main, "config", "user.email", "test@example.invalid");
commit(main, "base");
g(main, "worktree", "add", "-qb", "dev/test", slot);
g(main, "worktree", "add", "-qb", "main", prod);
commit(slot, "source");
process.env.DISPATCHER_MAIN = main;
process.env.DISPATCHER_WT = wt;
process.env.DASH_DATA = path.join(dir, "data");
process.env.DASH_DRY = "1";

await import("./wiring.mjs");
const P = await import("./pipeline.mjs");
const { TREES } = await import("./trees.mjs");
const { loadJobs } = await import("./jobs.mjs");
const { setModuleStates } = await import("./modules.mjs");
const { PROJECT, UP_STAGING, REMOTE } = await import("../slots.mjs");
TREES.push({ key: "s1", path: slot, branch: "dev/test", kind: "slot", tag: "П1" });
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

test("готовый влив использует точный коммит и отклоняет изменения источника и базы", async () => {
    const pin = await P.actionPin("merge", "s1");
    assert.deepEqual(pin, { source: sha(slot), base: sha(main), branch: "dev/test" });
    const s = P.recipe("merge", { slotKey: "s1", branch: pin.branch, pin }).steps[0];
    assert.equal(s.args[2], pin.source);
    assert.equal(await s.verifyPin(), undefined);
    commit(slot, "new source");
    await assert.rejects(s.verifyPin, /изменились/);
    g(slot, "reset", "--hard", pin.source);
    commit(main, "new base");
    await assert.rejects(s.verifyPin, /изменились/);
    g(main, "reset", "--hard", pin.base);
    g(main, "checkout", "-qb", "scratch");
    assert.equal(sha(main), pin.base, "не та ветка, хотя SHA совпадает");
    assert.equal(await P.actionPin("merge", "s1"), null);
    await assert.rejects(s.verifyPin, /изменились/);
    g(main, "checkout", "-q", "staging");
    await s.verifyPin();
    g(main, ...s.args);
    const job = {};
    await s.afterSuccess(() => {}, job);
    assert.equal(g(main, "rev-parse", "HEAD^2"), pin.source);
    assert.equal(job.mergeSha[pin.branch], sha(main));
});

test("для прода нужен последний успешный выкат этого SHA, с той же базой main", async () => {
    setModuleStates({ release: true });
    PROJECT.release.stand.run = "fixture-command";
    const source = sha(main), base = sha(prod);
    assert.equal(await P.actionPin("release"), null, "старый выкат без привязки не принимается");
    const stand = { id: "j1", task: "deploy-staging", status: "ok", deployedCommit: source };
    loadJobs([stand]);
    const pin = await P.actionPin("release");
    assert.deepEqual(pin, { source, base, stand: "j1" });
    const { pipelineStart } = await import("./http.mjs");
    const { S } = await import("./state.mjs");
    const body = { action: "release", accepted: true, confirm: "ВЫКАТ", pin };
    const opts = { requirePin: true };
    assert.equal((await pipelineStart(body, opts)).code, 400);
    assert.equal((await pipelineStart({ ...body, observedSha: source.slice(0, 12) }, opts)).code, 400);
    const wrong = await pipelineStart({ ...body, observedSha: "0".repeat(40) }, opts);
    assert.equal(wrong.code, 409);
    assert.match(wrong.body.error, /SHA с работающего стенда/);

    setModuleStates({ release: true, accept: true });
    const old = { snap: S.snap, acc: S.acc };
    try {
        S.snap = { trees: [{ key: "s1", tag: "П1", kind: "slot", merge: { sha: source } }] };
        S.acc = { ["s1|" + source]: { verdict: "rejected" } };
        assert.deepEqual(P.releaseAcceptance(), { rejected: ["П1"], accepted: 0, total: 1 });
        const rejected = await pipelineStart({ ...body, observedSha: source }, opts);
        assert.equal(rejected.code, 409);
        assert.match(rejected.body.error, /отклонена приёмка П1/);
        await assert.rejects(P.recipe("release", { pin }).steps[1].js(), /отклонена приёмка/);
    }
    finally {
        Object.assign(S, old);
        setModuleStates({ release: true });
    }
    const deploy = P.recipe("deploy-staging", { pin: await P.actionPin("deploy-staging") });
    const release = P.recipe("release", { pin });
    assert.match(deploy.steps[0].args[2], new RegExp("^" + source + ":"));
    assert.equal(release.steps.find(s => s.args?.[0] === "merge").args[2], source);
    await release.steps[1].js();
    loadJobs([stand, { id: "j2", task: "deploy-staging", status: "fail" }]);
    await assert.rejects(release.steps[1].js, /изменились/);
    loadJobs([stand]);
    commit(main, "после приёмки");
    assert.equal(await P.actionPin("release"), null);
    await assert.rejects(release.steps[1].js, /изменились/);
});

test("поезд продвигает staging ровно к проверенному составу и не пересобирает ветки", async () => {
    const { S } = await import("./state.mjs");
    const { pipelineState } = await import("./git.mjs");
    const { codeFp } = await import("./fingerprint.mjs");
    const trainDir = path.join(wt, "test-train");
    commit(slot, "next train member");
    const pin = await P.actionPin("merge", "s1");
    g(main, "worktree", "add", "-q", "--detach", trainDir, pin.base);
    g(trainDir, "merge", "--no-ff", pin.source, "-m", "merge: dev/test");
    const head = sha(trainDir), id = "j11";
    const state = await pipelineState();
    const run = { id, keys: ["s1"], pins: { s1: pin }, fps: { s1: await codeFp(slot, true) }, base: pin.base, staging: state.stagingTree };
    loadJobs([{ id, trainChecked: true, trainHead: head, trainMerges: { "dev/test": head } }]);
    S.train = { green: id, status: "green", runs: [run] };
    const permit = await P.trainValid();
    assert.equal(permit.head, head);
    const [land] = P.trainLandingSteps(permit);
    g(main, "checkout", "-q", "scratch");
    await assert.rejects(land.verifyPin, /Рабочая папка/);
    g(main, "checkout", "-q", "staging");
    commit(slot, "changed after testing");
    await assert.rejects(land.verifyPin, /изменился/);
    g(slot, "reset", "--hard", pin.source);
    await land.verifyPin();
    g(main, ...land.args);
    const job = {};
    await land.afterSuccess(() => {}, job);
    assert.equal(sha(main), head);
    assert.deepEqual(job.mergeSha, { "dev/test": head });
});

test("стенд и прод пушат точные коммиты в локальный bare remote", async () => {
    const bare = path.join(dir, "remote.git"), stageRef = "refs/heads/" + UP_STAGING.slice(REMOTE.length + 1);
    g(dir, "init", "-q", "--bare", bare);
    g(main, "remote", "add", "origin", bare);
    g(main, "push", "-q", "origin", "main", "main:staging");
    PROJECT.release.stand.run = "node --version";
    PROJECT.release.prod.run = "";
    PROJECT.release.prod.verify = "";
    const run = async (recipe, job) => {
        for (const step of recipe.steps) {
            if (step.verifyPin) await step.verifyPin(job);
            if (step.js) await step.js(() => {}, job);
            else if (step.cmd === "git") g(step.cwd, ...step.args);
            else assert.equal(step.text, "node --version");
            if (step.afterSuccess) await step.afterSuccess(() => {}, job);
        }
    };
    const pin = await P.actionPin("deploy-staging");
    const stand = { id: "j20", task: "deploy-staging", status: "ok" };
    await run(P.recipe("deploy-staging", { pin }), stand);
    assert.equal(sha(bare, stageRef), pin.source);
    assert.equal(stand.deployedCommit, pin.source);
    loadJobs([stand]);
    const release = await P.actionPin("release");
    assert.equal(release.source, pin.source);
    const job = { id: "j21" };
    await run(P.recipe("release", { pin: release }), job);
    assert.equal(sha(bare, "refs/heads/main"), job.mainSha);
    assert.equal(g(prod, "rev-parse", "HEAD^2"), pin.source);
    assert.equal(g(prod, "rev-parse", "HEAD^{tree}"), g(main, "rev-parse", pin.source + "^{tree}"));
});
