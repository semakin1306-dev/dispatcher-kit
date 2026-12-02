// review.test.mjs — разбор вердикта ревьюера. В логе прогона лежат и ответ, и (при провале) вывод рантайма; у DSH
// в stderr идёт поток рассуждений, и «ВЕРДИКТ:» из черновика не должен перебивать настоящий (так вышло 02.12.2026:
// в замечания слотам уходил черновик из мыслей модели, а не ревью).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "review-parse-"));
process.env.DASH_DRY = "1";
process.env.DASH_DATA = DATA;
{
    const demo = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "fixtures", "project.demo.json"), "utf8"));
    const file = path.join(DATA, "project.json");
    fs.writeFileSync(file, JSON.stringify({ ...demo, modules: { ...(demo.modules || {}), review: true } }));
    process.env.DISPATCHER_PROJECT = file;
    process.env.DISPATCHER_MAIN = path.join(DATA, "main");
    process.env.DISPATCHER_WT = path.join(DATA, "wt");
}
let R;
before(async () => {
    R = await import("./review.mjs");
});

const writeLog = (id, lines) => {
    fs.mkdirSync(path.join(DATA, "logs"), { recursive: true });
    fs.writeFileSync(path.join(DATA, "logs", id + ".log"), lines.join("\n"));
};

test("вердикт берётся из ответа, а не из рассуждений в stderr", () => {
    writeLog("j9001", [
        "",
        "$ разовый агент (ревьюер, только чтение)",
        "ВЕРДИКТ: ВОПРОСЫ",
        "",
        "- apps/backend/src/x.ts:10 — дефект: функция читает флаг до его установки",
        "",
        "── вывод рантайма (stderr) ──",
        "dsh: reasoning: Let me draft. ВЕРДИКТ: ЗА — но я ещё подумаю",
        "- черновик, не ревью",
        "── fail (код 0) за 12 с ──",
    ]);
    const job = { id: "j9001", tree: "t", summary: "" };
    R.parseReview(job);
    assert.equal(job.review.verdict, "ВОПРОСЫ", "черновик из рассуждений не перебивает ответ");
    assert.match(job.review.text, /x\.ts:10 — дефект/);
    assert.doesNotMatch(job.review.text, /черновик|reasoning/, "вывод рантайма в замечания не попадает");
    assert.equal(job.status, "fail");
});

test("ЗА — станция зелёная, без вердикта — падение с пустым вердиктом", () => {
    writeLog("j9002", ["ВЕРДИКТ: ЗА", "", "- всё чисто", "", "── ok (код 0) за 5 с ──"]);
    const ok = { id: "j9002", tree: "t", summary: "" };
    R.parseReview(ok);
    assert.equal(ok.review.verdict, "ЗА");
    assert.equal(ok.status, "ok");

    writeLog("j9003", ["что-то пошло не так", "", "── fail (код 1) за 3 с ──"]);
    const bad = { id: "j9003", tree: "t", summary: "причина" };
    R.parseReview(bad);
    assert.equal(bad.status, "fail");
    assert.equal(bad.review, undefined);
    assert.match(bad.summary, /не дал вердикта/);
});

test("быстрая смерть ревьюера — не вердикт: повторяем сами, в потолок не считаем", () => {
    const fast = { id: "j1", tree: "t", task: "review", status: "fail", startedAt: 1000, endedAt: 4000, summary: "ревьюер завершился с кодом 1" };
    const slow = { id: "j2", tree: "t", task: "review", status: "fail", startedAt: 1000, endedAt: 400000, review: { verdict: "ВОПРОСЫ", text: "x" } };
    assert.equal(R.reviewFastDeath(fast), true);
    assert.equal(R.reviewFastDeath(slow), false, "долгий прогон с вердиктом — обычный отказ");
    assert.equal(R.reviewFastRetryDue("t", 10_000), true, "первый повтор — можно");
    assert.equal(R.reviewFastRetryDue("t", 20_000), false, "второй сразу — нельзя");
    assert.equal(R.reviewFastRetryDue("t", 10_000 + 31 * 60e3), true, "через полчаса — снова можно");
});
