// Деление задачи по машинам: замеры сьютов, корзины равной длительности, число частей, родитель и его части.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-split-"));
process.env.DASH_DRY = "1";
after(() => fs.rmSync(process.env.DASH_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const R = await import("./split-rules.mjs");
const { provide } = await import("./late.mjs");
const { logPath } = await import("./config.mjs");
const SP = await import("./split.mjs");
fs.mkdirSync(path.dirname(logPath("k0")), { recursive: true });

test("замеры сьютов из журнала: строки jest «PASS путь (12.3 s)» и сводка jest-batch «· 12с»", () => {
    const t = R.parseSuiteTimes("PASS __tests__/a.spec.ts (27.98 s)\n  FAIL  __tests__/b.spec.ts  2 ✗ / 3 ✓ · 14с\nPASS __tests__/c.spec.ts\nTests: 3");
    assert.deepEqual(t, { "__tests__/a.spec.ts": 27.98, "__tests__/b.spec.ts": 14 });
});

test("корзины равной длительности: долгие файлы разнесены, новые — по средней, порядок стабилен", () => {
    const times = { "__tests__/a.spec.ts": 100, "__tests__/b.spec.ts": 90, "__tests__/c.spec.ts": 10, "__tests__/d.spec.ts": 10 };
    const files = ["apps/x/__tests__/a.spec.ts", "apps/x/__tests__/b.spec.ts", "apps/x/__tests__/c.spec.ts", "apps/x/__tests__/d.spec.ts", "apps/x/__tests__/new.spec.ts"];
    const b = R.bucketize(files, times, 2);
    assert.equal(b.length, 2);
    assert.ok(b.every((x) => Math.abs(x.sec - 126) <= 30), JSON.stringify(b));
    assert.ok(!b.some((x) => x.files.includes("apps/x/__tests__/a.spec.ts") && x.files.includes("apps/x/__tests__/b.spec.ts")), "два долгих — в разных корзинах");
    assert.deepEqual(R.bucketize(["a"], {}, 4).length, 1, "корзин не больше файлов");
});

test("делить ли: порог файлов и времени, одна машина, предел частей", () => {
    assert.equal(R.splitCount({ files: 20, sec: 600, places: 3 }).parts, 3);
    assert.equal(R.splitCount({ files: 20, sec: 600, places: 1 }).parts, 1, "одна машина");
    assert.equal(R.splitCount({ files: 5, sec: 600, places: 3 }).parts, 1, "меньше 6 файлов");
    assert.equal(R.splitCount({ files: 20, sec: 90, places: 3 }).parts, 1, "короче 2 мин");
    assert.equal(R.splitCount({ files: 20, sec: 600, places: 8, maxParts: 4 }).parts, 4);
    assert.equal(R.splitCount({ files: 6, sec: 600, places: 8 }).parts, 2, "каждой части — не меньше половины порога файлов");
    assert.equal(R.splitCount({ sec: 88, places: 3, mode: "shard" }).parts, 1, "vitest витрины 88 с — не делится");
});

test("процессы задачи на машине: одна задача и свободные места — больше процессов, но не выше потолка", () => {
    const cfg = { env: "JEST_MAX_WORKERS", per: 1, max: 3 };
    assert.deepEqual(R.procsFor({ cfg, places: 2, busy: 1 }), { JEST_MAX_WORKERS: "2" });
    assert.deepEqual(R.procsFor({ cfg, places: 6, busy: 1 }), { JEST_MAX_WORKERS: "3" });
    assert.equal(R.procsFor({ cfg, places: 6, busy: 2 }), null, "не одна — умолчание машины");
    assert.equal(R.procsFor({ cfg: null, places: 6, busy: 1 }), null);
    assert.equal(SP.envPrefix({ JEST_MAX_WORKERS: "3", "bad name": "x" }), "export JEST_MAX_WORKERS='3'; ");
});

test("родитель деления: ставит части, собирает их журналы, зелёный — только если зелёные все", async () => {
    const made = [];
    provide({ "runner.mjs": {
        enqueue: async (a) => {
            const k = { id: "k" + (made.length + 1), status: "queued", ...a, ...a.extra };
            made.push(k);
            fs.writeFileSync(logPath(k.id), "PASS __tests__/" + k.id + ".spec.ts (1 s)\n");
            setTimeout(() => { k.status = made.length === 2 && k.id === "k2" && a.input === "bad" ? "fail" : "ok"; }, 30);
            return k;
        },
        cancelJobNow: async (k) => { k.status = "cancelled"; },
    } });
    const plan = { mode: "files", why: "тест", parts: [{ input: "a", files: ["a"], sec: 5, env: {} }, { input: "b", files: ["b"], sec: 5, env: {} }] };
    const st = SP.coordinatorStep(plan, { treeKey: "s1", cwd: "/x", label: "Тесты", taskId: "api-test", lane: "main", stepFor: (inp) => ({ cmd: "t", args: [inp], show: "t" }) });
    let log = "";
    const job = { id: "p1" };
    await st.js((x) => { log += x; }, job);
    assert.deepEqual(job.splitKids, ["k1", "k2"]);
    assert.deepEqual(made.map((k) => [k.label, k.input, k.splitOf, k.splitPart]), [["Тесты · часть 1/2", "a", "p1", 1], ["Тесты · часть 2/2", "b", "p1", 2]]);
    assert.match(log, /часть 1\/2: k1 /);
    assert.match(log, /часть 2\/2: k2 /);
    assert.match(log, /PASS __tests__\/k1\.spec\.ts/);
    assert.match(log, /PASS __tests__\/k2\.spec\.ts/);
    assert.match(log, /2 из 2 частей зелёные/);
    made.length = 0;
    const bad = { ...plan, parts: [plan.parts[0], { ...plan.parts[1], input: "bad" }] };
    const st2 = SP.coordinatorStep(bad, { treeKey: "s1", cwd: "/x", label: "Т", taskId: "api-test", lane: "main", stepFor: () => ({}) });
    await assert.rejects(st2.js(() => { }, { id: "p2" }), /красные или оборванные части: k2 fail/);
});

test("файлы задачи по вводу-шаблону — только в каталоге split.dir (одноимённые спеки витрины не берутся)", async () => {
    const { execFileSync } = await import("node:child_process");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "dash-split-repo-"));
    const all = ["apps/backend/__tests__/wv-1188-a.spec.ts", "apps/backend/__tests__/wv-1188-b.spec.ts", "apps/backend/__tests__/fixtures/wv-1188-data.ts",
        "apps/storefront/tests/wv-1188-c.spec.ts"];
    for (const f of all) {
        fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        fs.writeFileSync(path.join(repo, f), "x");
    }
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const PROJ = (await import("../slots.mjs")).PROJECT, id = Object.keys(PROJ.tasks).find((k) => PROJ.tasks[k].parser === "jest" && PROJ.tasks[k].input);
    const got = await SP.filesFor(repo, id, "wv-1188", { from: "input", dir: "apps/backend" });
    assert.deepEqual(got.sort(), ["apps/backend/__tests__/wv-1188-a.spec.ts", "apps/backend/__tests__/wv-1188-b.spec.ts"]);
    fs.rmSync(repo, { recursive: true, force: true });
});

test("часть не поставилась своей задачей (очередь вернула родителя или отказала) — родитель сразу красный, поставленные части сняты", async () => {
    const plan = { mode: "files", why: "тест", parts: ["a", "b", "c"].map((x) => ({ input: x, files: [x], sec: 5, env: {} })) };
    const step = () => SP.coordinatorStep(plan, { treeKey: "s1", cwd: "/x", label: "Т", taskId: "api-test", lane: "main", stepFor: () => ({}) });
    const made = [];
    const parent = { id: "p3", status: "running" };
    provide({ "runner.mjs": {
        // вторая часть «сведена» к родителю — как защита от дублей на живом дашборде 28.11
        enqueue: async (a) => {
            if (a.extra.splitPart === 2)
                return parent;
            const k = { id: "k" + (made.length + 1), status: "queued", ...a, ...a.extra };
            made.push(k);
            return k;
        },
        cancelJobNow: async (k) => { k.status = "cancelled"; },
    } });
    let log = "";
    await assert.rejects(step().js((x) => { log += x; }, parent), /часть 2\/3 не поставлена \(вместо части вернулся сам родитель p3\)/);
    assert.deepEqual(made.map((k) => [k.id, k.status]), [["k1", "cancelled"]], "первая часть снята, третья не ставилась");
    assert.match(log, /часть 2\/3 не поставлена/);
    made.length = 0;
    provide({ "runner.mjs": {
        enqueue: async (a) => {
            if (a.extra.splitPart === 3)
                throw new Error("область закрыта");
            const k = { id: "k" + (made.length + 1), status: "queued", ...a, ...a.extra };
            made.push(k);
            return k;
        },
        cancelJobNow: async (k) => { k.status = "cancelled"; },
    } });
    await assert.rejects(step().js(() => { }, { id: "p4" }), /часть 3\/3 не поставлена \(очередь отказала: область закрыта\)/);
    assert.deepEqual(made.map((k) => k.status), ["cancelled", "cancelled"]);
});
