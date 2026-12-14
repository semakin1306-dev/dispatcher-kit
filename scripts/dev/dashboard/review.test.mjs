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

test("ревью A с Codex запускается со штатной моделью, если имя модели пустое", () => {
    const agent = { runtime: "codex", models: { review: "" } };
    const [reviewer] = R.configuredReviewers({}, agent);
    assert.equal(reviewer.name, "A");
    assert.equal(reviewer.rt.name, "codex");
    assert.equal(reviewer.model, "");
    // Проверяем собранные аргументы, а не установленный Codex CLI: `-m` без имени модели не ставится.
    const bin = reviewer.rt.findBin({ bin: "/bin/sh" });
    assert.ok(!reviewer.rt.onceCommand({ model: reviewer.model, bin }).args.includes("-m"));
});

test("в конфиге Claude модель A не включает B, а своя модель B наследуется эпиком", () => {
    const agent = { runtime: "claude", models: { review: "sonnet" } };
    const select = (epic) => R.configuredReviewers(epic, agent).map(({ name, model, rt }) => [name, model, rt.name]);
    assert.deepEqual(select({}), [["A", "sonnet", "claude"]]);
    agent.models.reviewB = "opus";
    assert.deepEqual(select({}), [["A", "sonnet", "claude"], ["B", "opus", "claude"]]);
    const runtimes = { review: "opencode" };
    assert.deepEqual(select({ runtimes, models: { review: "example/model" } }), [
        ["A", "example/model", "opencode"], ["B", "opus", "claude"],
    ]);
    assert.deepEqual(select({ runtimes })[0], ["B", "opus", "claude"]);
});

test("контекст ревью находит план по фактической ветке, когда в реестре ещё нет номера волны", async () => {
    const { S } = await import("./state.mjs");
    const slot = path.join(DATA, "slot-with-plan");
    const directory = path.join(slot, ".claude", "plans", "waves");
    fs.mkdirSync(directory, { recursive: true });
    const evidence = "План и результаты ручной проверки.";
    fs.writeFileSync(path.join(directory, "WV-0001-cover.md"), evidence);
    const previousJobs = S.jobs;
    S.jobs = [];
    try {
        const tree = { key: "slot-with-plan", path: slot, plannedBranch: "dev/wv-0002-other" };
        assert.equal(R.reviewContext(tree, "dev/wv-0001-cover").plan, evidence);
    } finally {
        S.jobs = previousJobs;
    }
});

const writeLog = (id, lines) => {
    fs.mkdirSync(path.join(DATA, "logs"), { recursive: true });
    fs.writeFileSync(path.join(DATA, "logs", id + ".log"), lines.join("\n"));
};

test("голос, погашенный после «ЗА», — «не понадобился», а не воздержание", () => {
    writeLog("j9101", [
        "── ревьюер A · model-a ──",
        "ВЕРДИКТ: ЗА",
        "",
        "── ревьюер B — не понадобился: A дал «ЗА», риска нет ──",
        "",
    ]);
    const job = { id: "j9101", tree: "tree-x", task: "review", startedAt: Date.now() - 1000 };
    R.parseReview(job);
    assert.equal(job.review.verdict, "ЗА");
    assert.deepEqual(job.review.abstain, []);
    assert.deepEqual(job.review.skipped, ["B"]);
    assert.deepEqual(job.review.votes.map((v) => [v.name, v.verdict, !!v.skipped]), [["A", "ЗА", false], ["B", "", true]]);
    assert.match(job.summary, /не понадобились: B/);
});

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

test("дифф ревьюеру сужается до вагона: чужие вагоны в патч не попадают", async () => {
    const { execFileSync } = await import("node:child_process");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rev-diff-"));
    const g = (...a) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
    g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
    fs.writeFileSync(path.join(repo, "a.txt"), "база\n");
    g("add", "-A"); g("commit", "-q", "-m", "base");
    g("branch", "staging");                       // база — как staging в папке слота
    g("checkout", "-q", "-b", "dev/wv-0001-x");   // работа идёт в ветке волны
    fs.writeFileSync(path.join(repo, "w1.txt"), "первый вагон\n");
    g("add", "-A"); g("commit", "-q", "-m", "feat: первый\n\nWave: WV-0001");
    fs.writeFileSync(path.join(repo, "w2.txt"), "второй вагон\n");
    g("add", "-A"); g("commit", "-q", "-m", "feat: второй\n\nWave: WV-0002");

    const all = await R.reviewDiff(repo, {});
    assert.match(all.patch, /w1\.txt/, "без вагона — вся ветка против staging");
    assert.match(all.patch, /w2\.txt/);

    const w2 = await R.reviewDiff(repo, { wave: "WV-0002" });
    assert.match(w2.what, /WV-0002/, "в задании видно, что это дифф вагона");
    assert.match(w2.patch, /w2\.txt/);
    assert.doesNotMatch(w2.patch, /w1\.txt/, "чужой вагон в патч не попадает");
    fs.rmSync(repo, { recursive: true, force: true });
});

test("кворум: оба ревьюера ЗА — станция зелёная, голоса сохранены", () => {
    writeLog("j9101", [
        "── ревьюер A · opencode/seaglass-alpha-free ──",
        "ВЕРДИКТ: ЗА",
        "- чисто",
        "── ревьюер B · opencode/tidepool-alpha-free ──",
        "ВЕРДИКТ: ЗА",
        "- тоже чисто",
        "── ok (код 0) за 60 с ──",
    ]);
    const job = { id: "j9101", tree: "t", summary: "" };
    R.parseReview(job);
    assert.equal(job.review.verdict, "ЗА");
    assert.equal(job.status, "ok");
    assert.deepEqual(job.review.votes.map((v) => v.name + "=" + v.verdict), ["A=ЗА", "B=ЗА"]);
});

test("кворум: расхождение ЗА и ПРОТИВ — итог ВОПРОСЫ, в замечаниях оба ответа", () => {
    writeLog("j9102", [
        "── ревьюер A · opencode/seaglass-alpha-free ──",
        "ВЕРДИКТ: ЗА",
        "- чисто",
        "── ревьюер B · opencode/tidepool-alpha-free ──",
        "ВЕРДИКТ: ПРОТИВ",
        "- apps/support/src/x.ts:3 — дефект",
        "── fail (код 0) за 90 с ──",
    ]);
    const job = { id: "j9102", tree: "t", summary: "" };
    R.parseReview(job);
    assert.equal(job.review.verdict, "ВОПРОСЫ", "расхождение уходит автору вопросами");
    assert.equal(job.status, "fail");
    assert.match(job.review.text, /ревьюер A.*ЗА/);
    assert.match(job.review.text, /ревьюер B.*ПРОТИВ/);
    assert.match(job.review.text, /дефект/);
});

test("кворум: ревьюер без вердикта воздерживается — итог по живому голосу, воздержание видно", () => {
    writeLog("j9103", [
        "── ревьюер A · model-a ──",
        "ВЕРДИКТ: ЗА",
        "- чисто",
        "── ревьюер B · model-b ──",
        "не смог прочитать дифф",
        "── fail (код 0) за 30 с ──",
    ]);
    const job = { id: "j9103", tree: "t", summary: "" };
    R.parseReview(job);
    assert.equal(job.review.verdict, "ЗА", "живой голос решает, воздержавшийся не блокирует");
    assert.deepEqual(job.review.votes.map((v) => v.verdict), ["ЗА", ""]);
    assert.match(job.summary, /воздержались: B/);
});

test("кворум: визуальный приёмщик против — итог ВОПРОСЫ, его пункт виден слоту", () => {
    writeLog("j9104", [
        "── ревьюер A · model-a ──", "ВЕРДИКТ: ЗА", "- код чист",
        "── ревьюер B · model-b ──", "ВЕРДИКТ: ЗА", "- тесты зелёные",
        "── ревьюер V · opencode/nemotron-3.5-super-vl-free ──",
        "ВЕРДИКТ: ПРОТИВ", "- на скриншоте заголовок наезжает на крошки",
        "── ok (код 0) за 120 с ──",
    ]);
    const job = { id: "j9104", tree: "t", summary: "" };
    R.parseReview(job);
    assert.equal(job.review.verdict, "ВОПРОСЫ");
    assert.deepEqual(job.review.votes.map((v) => v.name + "=" + v.verdict), ["A=ЗА", "B=ЗА", "V=ПРОТИВ"]);
    assert.match(job.review.text, /наезжает на крошки/);
});

test("проба модели кворума: ответ OK — жива, ошибка — нет (BL-0211)", async () => {
    assert.equal(R.probeOk({ ok: true, text: "OK" }), true);
    assert.equal(R.probeOk({ ok: true, text: "ВЕРДИКТ: ЗА" }), false);
    const good = await R.probeReviewer({ model: "m-good", cwd: ".", run: async () => ({ ok: true, text: "OK" }) });
    assert.equal(good.ok, true);
    const bad = await R.probeReviewer({ model: "m-bad", cwd: ".", run: async () => ({ ok: false, err: "нет ключа" }) });
    assert.equal(bad.ok, false);
    assert.match(bad.why, /ключ/);
});

test("обрыв по связи (255) повторяем, отказ по делу — нет", () => {
    assert.equal(R.retryableSsh(255, ""), true);
    assert.equal(R.retryableSsh(1, "kex_exchange_identification: Connection closed"), true);
    assert.equal(R.retryableSsh(1, "Connection reset by peer"), true);
    assert.equal(R.retryableSsh(1, "ревьюер завершился с кодом 1"), false, "обычный отказ не повторяем");
    assert.equal(R.retryableSsh(0, ""), false);
});

test("технические сбои тормозят повторы только на прежнем маршруте и не расходуют лимит замечаний", () => {
    const now = Date.now();
    const j = { tree: "x", task: "review", status: "fail", reviewRoute: "a", endedAt: now, startedAt: now - 90000 };
    assert.equal(R.reviewDelay([j,j], "a", now), 1800000);
    assert.equal(R.reviewDelay([j,j], "b", now), 0);
    assert.equal(R.reviewCapped("x", [j,j]), false);
    const q = { ...j, review: { verdict: "ВОПРОСЫ" } };
    assert.equal(R.reviewDelay([j,q], "a", now), 0);
    assert.equal(R.reviewCapped("x", [q,q]), true);
});
