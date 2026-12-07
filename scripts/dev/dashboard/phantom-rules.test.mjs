// phantom-rules.test.mjs — фантомная станция «Регресс»/«Ревью» без прогона (BL-0216).
//   node --test scripts/dev/dashboard/phantom-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { PHANTOM_QUEUE_MIN, PHANTOM_RUN_MIN, phantomJob } from "./phantom-rules.mjs";

const now = 10_000_000;
const job = (o = {}) => ({ id: "j1", task: "regress", status: "queued", queuedAt: now, ...o });

test("очередь дольше порога — фантом, свежая очередь — нет", () => {
    assert.equal(phantomJob(job(), { now }).phantom, false);
    const old = job({ queuedAt: now - (PHANTOM_QUEUE_MIN + 1) * 60000 });
    const r = phantomJob(old, { now });
    assert.equal(r.phantom, true);
    assert.match(r.why, /в очереди .* мин без прогона/);
});

test("идущий без вывода дольше порога — фантом; свежий вывод — нет", () => {
    const long = job({ status: "running", startedAt: now - (PHANTOM_RUN_MIN + 2) * 60000, lastOutAt: now - (PHANTOM_RUN_MIN + 1) * 60000 });
    assert.equal(phantomJob(long, { now }).phantom, true);
    assert.equal(phantomJob({ ...long, lastOutAt: now - 60000 }, { now }).phantom, false, "вывод был минуту назад");
});

test("только регресс и ревью; законченные и прочие задачи не трогаем", () => {
    const old = { queuedAt: now - 999 * 60000 };
    for (const task of ["review", "regress"])
        assert.equal(phantomJob(job({ task, ...old }), { now }).phantom, true, task);
    for (const task of ["build", "tests", "accept-run"])
        assert.equal(phantomJob(job({ task, ...old }), { now }).phantom, false, task);
    for (const status of ["ok", "fail", "cancelled", "interrupted"])
        assert.equal(phantomJob(job({ status, ...old }), { now }).phantom, false, status);
});
