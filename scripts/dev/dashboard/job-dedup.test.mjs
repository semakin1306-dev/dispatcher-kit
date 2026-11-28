// Защита от дублей прогонов (runner.liveTwin): тот же прогон в другой записи ввода, набор шире идущего, параллельные
// постановки одного прогона — одна задача в очереди.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-dedup-"));
process.env.DASH_DATA = TMP;
process.env.DASH_DRY = "1";
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const { liveTwin } = await import("./runner.mjs");
const { loadJobs, jobList } = await import("./jobs.mjs");
const SLOT = "wv0001-a";
const J = (id, task, input, status = "queued", o = {}) => ({ id, tree: SLOT, task, input, status, ...o });

test("тот же набор спек в другой записи (порядок, «|» вместо «,») — живой близнец; набор шире — тоже; законченный — нет", () => {
    loadJobs([J("j1", "api-test", "wv-0001|wv-0002|wv-0003")]);
    assert.equal(liveTwin(SLOT, "api-test", "wv-0003,wv-0001").id, "j1", "уже покрыт идущим набором");
    assert.equal(liveTwin(SLOT, "api-test", "wv-0002,wv-0003,wv-0001").id, "j1");
    assert.equal(liveTwin(SLOT, "api-test", "wv-0099"), null);
    loadJobs([J("j2", "api-test", "wv-0003", "fail")]);
    assert.equal(liveTwin(SLOT, "api-test", "wv-0003"), null);
});

test("другой слот, другая задача, конвейер, коммит — не близнецы", () => {
    loadJobs([J("j3", "lint", "", "running"), J("j4", "commit", "", "queued")]);
    assert.equal(liveTwin(SLOT, "lint", "").id, "j3");
    assert.equal(liveTwin("wv0002-b", "lint", ""), null);
    assert.equal(liveTwin(SLOT, "typecheck", ""), null);
    assert.equal(liveTwin(SLOT, "lint", "", { pipeline: true }), null);
    assert.equal(liveTwin(SLOT, "commit", ""), null, "коммиты не сводятся: каждый — своё сообщение");
});

test("два одновременных enqueue одного прогона (повторы после обрыва) — одна задача в очереди", async () => {
    const { enqueue, queues } = await import("./runner.mjs");
    loadJobs([]);
    for (const q of Object.values(queues))
        q.length = 0;
    const a = {
        treeKey: "orchestrator-staging",
        cwd: process.cwd(),
        label: "x",
        taskId: "api-test",
        input: "wv-0001",
        lane: "db",
        steps: [{ show: "x", cmd: "node", args: ["-v"], cwd: process.cwd() }],
        extra: { requeuedFrom: "j1" },
    };
    const [j1, j2] = await Promise.all([enqueue(a), enqueue({ ...a, extra: { requeuedFrom: "j2" } })]);
    assert.equal(j1.id, j2.id);
});

// 28.11, живой дашборд: регресс be-jest на 19 файлов поделился на 3 части, а все три постановки части вернули самого
// родителя j1105 (ввод части покрыт вводом родителя — liveTwin счёл её дублем). Родитель ждал сам себя, частей не было.
test("части деления по машинам — свои задачи: не сводятся ни к родителю в очереди, ни друг к другу; дубль целого — по-прежнему родитель", async () => {
    const { enqueue, queues, cancelJobNow } = await import("./runner.mjs");
    const { provide } = await import("./late.mjs");
    const { coordinatorStep } = await import("./split.mjs");
    provide({ "runner.mjs": { enqueue, cancelJobNow } });
    for (const q of Object.values(queues))
        q.length = 0;
    const TREE = "orchestrator-staging", files = ["wv-0001", "wv-0002", "wv-0003", "wv-0004", "wv-0005", "wv-0006"].map((x) => x + "\\.spec\\.ts");
    const whole = files.join("|");
    const parent = { id: "j1105", tree: TREE, task: "api-test", input: whole, lane: "split", status: "queued", queuedAt: Date.now(), splitParent: { n: 3 } };
    loadJobs([parent]);
    const parts = [0, 2, 4].map((i) => ({ input: files[i] + "|" + files[i + 1], files: [files[i], files[i + 1]], sec: 60, env: {} }));
    const st = coordinatorStep({ mode: "files", why: "тест", parts }, { treeKey: TREE, cwd: process.cwd(), label: "API", taskId: "api-test", lane: "db",
        stepFor: (inp) => ({ show: "x", cmd: "node", args: ["-v", inp], cwd: process.cwd() }) });
    let log = "";
    const run = st.js((x) => { log += x; }, parent);
    let failed = null;
    run.catch((e) => { failed = e; });
    for (let t = 0; t < 200 && !parent.splitKids && !failed; t++)
        await new Promise((r) => setTimeout(r, 25));
    assert.equal(failed, null, failed && failed.message);
    assert.ok(parent.splitKids, "части поставлены");
    const kids = parent.splitKids.map((id) => jobList().find((j) => j.id === id));
    assert.equal(new Set(parent.splitKids).size, 3, "три разные задачи: " + parent.splitKids);
    assert.ok(!parent.splitKids.includes("j1105"), "ни одна часть не родитель");
    assert.deepEqual(kids.map((k) => [k.splitOf, k.splitPart, k.input, k.status]), parts.map((p, i) => ["j1105", i + 1, p.input, "queued"]));
    kids.forEach((k, i) => assert.match(log, new RegExp("часть " + (i + 1) + "/3: " + k.id + " ")));
    assert.match(kids[1].label, /часть 2\/3$/);
    // дубль целого деления и ручной прогон части ввода — к родителю, а не к его части
    assert.equal((await enqueue({ treeKey: TREE, cwd: process.cwd(), label: "API", taskId: "api-test", input: whole, lane: "db", steps: [] })).id, "j1105");
    assert.equal(liveTwin(TREE, "api-test", parts[1].input).id, "j1105");
    // встроенный шард: у частей один и тот же ввод — всё равно разные задачи
    const sh = await Promise.all([1, 2].map((n) => enqueue({ treeKey: TREE, cwd: process.cwd(), label: "API", taskId: "api-test", input: whole, lane: "db",
        steps: [], extra: { splitOf: "j1105", splitPart: n, env: { DISPATCHER_SHARD: n + "/2" } } })));
    assert.notEqual(sh[0].id, sh[1].id);
    assert.ok(sh.every((k) => k.id !== "j1105"));
    parent.cancelled = true;
    await assert.rejects(run, /снят/);
    assert.ok(kids.every((k) => k.status === "cancelled"), "снят родитель — сняты части");
});
