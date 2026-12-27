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
    assert.equal(R.reviewFastDeath({ ...fast, reviewPreflight:true }), false);
    for (const summary of ["Бюджет токенов — нет резерва", "Лимит ревью — слот остановлен, исчерпаны попытки Flash (3/3)", "Лимит автора — исчерпан предел ходов волны"])
        assert.equal(R.reviewFastDeath({...fast,summary}),false);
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
    g("add", "-A"); g("commit", "-q", "-m", "feat: первый, подготовка к WV-0002\n\nWave: WV-0001");
    fs.writeFileSync(path.join(repo, "w2.txt"), "второй вагон\n");
    g("add", "-A"); g("commit", "-q", "-m", "feat: второй\n\nWave: WV-0002");

    const all = await R.reviewDiff(repo, {});
    assert.match(all.patch, /w1\.txt/, "без вагона — вся ветка против staging");
    assert.match(all.patch, /w2\.txt/);

    const w2 = await R.reviewDiff(repo, { wave: "WV-0002" });
    assert.match(w2.what, /WV-0002/, "в задании видно, что это дифф вагона");
    assert.match(w2.patch, /w2\.txt/);
    assert.doesNotMatch(w2.patch, /w1\.txt/, "чужой вагон в патч не попадает");
    g("checkout", "-q", "staging");
    fs.writeFileSync(path.join(repo, "neighbor.txt"), "сосед\n");
    g("add","-A"); g("commit","-qm","соседняя волна");
    g("checkout","-q","dev/wv-0001-x"); g("merge","--no-edit","staging");
    const after = await R.reviewDiff(repo, {wave:"WV-0002"});
    assert.match(after.patch,/w2\.txt/);
    assert.doesNotMatch(after.patch,/neighbor|w1\.txt/);
    assert.deepEqual(after.foreign, ["neighbor.txt"]);
    fs.writeFileSync(path.join(repo,"w2.txt"), "a".repeat(9000));
    fs.writeFileSync(path.join(repo,"z.sql"), "select 1");
    g("add","z.sql");
    const large = await R.reviewDiff(repo,{ wave:"WV-0002" });
    assert.ok(large.size > 9000 && large.truncated && large.risky && !large.patch.includes("z.sql"));
    fs.mkdirSync(path.join(repo,"apps/support/src/pages"),{recursive:true});
    fs.writeFileSync(path.join(repo,"apps/support/src/pages/news.astro"),"test");
    const loose = await R.reviewDiff(repo,{ wave:"WV-0002" });
    assert.deepEqual(loose.routes,["/news"]);
    assert.equal(loose.untracked,1);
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
    const probe = { ...j, summary: "✗ Модель ревью недоступна — снят по времени" };
    assert.equal(R.reviewDelay([probe,probe], "a", now), 60000);
    assert.equal(R.reviewDelay([probe,probe], "a", now + 60000), 0);
    const scope = { ...j, summary: "✗ За границами волны: lock.yaml" };
    assert.equal(R.reviewDelay([j,scope], "a", now), 0);
    assert.equal(R.reviewDelay([scope,j], "a", now), 0);
    const preflight = { ...j, summary: "✗ В правках найдены заглушки или возможные секреты" };
    assert.equal(R.reviewDelay([preflight,preflight], "a", now), 0);
    assert.equal(R.reviewDelay([j,{ ...j, reviewPreflight:true }], "a", now), 0);
    assert.equal(R.reviewCapped("x", [j,j]), false);
    const q = { ...j, review: { verdict: "ВОПРОСЫ" } };
    assert.equal(R.reviewDelay([j,q], "a", now), 0);
    assert.equal(R.reviewCapped("x", [q,q]), true);
});

test("повтор замечаний требует подтверждения от каждого голосующего и изменённого кода после двух отказов", () => {
    const vote = { verdict: "ЗА", text: "ПРОВЕРЕНО rc-j1-0 проверка в файле a.js" };
    assert.deepEqual(R.unchecked(["rc-j1-0"], [vote, vote]), []);
    assert.deepEqual(R.unchecked(["rc-j1-0"], [vote, { ...vote, text: "ЗА" }]), ["rc-j1-0"]);
    const j = { tree: "x", task: "review", fpEnd: "a", endedAt: Date.now(), status: "fail",
        review: { verdict: "ПРОТИВ", findings: [{ id: "rc-j1-0", severity: "blocking", status: "open" }] } };
    assert.equal(R.reviewCapped("x", [j,j], { fp: "a" }), true);
    assert.equal(R.reviewCapped("x", [j,j], { fp: "b" }), true);
    assert.equal(R.reviewCapped("x", [j,j,j], { fp: "b" }), true);
});

test("запись коммита по плану сохраняет чужой индекс и отклоняет изменения после снимка", async () => {
    const { execFileSync } = await import("node:child_process");
    const { commitPlan, fileStamp, writeSlotCommit } = await import("./native-commit.mjs");
    const { workChanges } = await import("./changes.mjs");
    const cwd = fs.mkdtempSync(path.join(DATA, "repo-")), branch = "dev/wv-0010";
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q", "-b", branch);
    git("config", "user.name", "Demo");
    git("config", "user.email", "demo@localhost");
    git("commit", "--allow-empty", "-qm", "base");
    const write = (p, s) => fs.writeFileSync(path.join(cwd, p), s);
    write("other", "x");
    git("add", "other");
    write("a.txt", "a");
    const files = await workChanges(cwd);
    const planFor = ids => commitPlan(JSON.stringify({files: ids, message: "fix: WV-0010 правка"}), files, "WV-0010");
    assert.throws(() => planFor([0]));
    assert.throws(() => planFor([1,1]));
    const opt = { cwd, branch, before: git("rev-parse", "HEAD"), stamp: await fileStamp(cwd, files),
        plan: planFor([files.findIndex(f => f.path === "a.txt") + 1]), allowed: () => true };
    write("a.txt", "b");
    await assert.rejects(writeSlotCommit(opt), /содержимое/);
    write("a.txt", "a");
    await writeSlotCommit(opt);
    assert.equal(git("diff", "--cached", "--name-only"), "other");
    assert.equal(git("diff", "HEAD~", "HEAD", "--name-only"), "a.txt");
    assert.match(git("log", "-1", "--format=%B"), /Wave: WV-0010/);
});

test("сессии ревью изолированы по роли, модели, ветке, плану и вагону", async () => {
    const { sessionKey, followup, fragments, reviewRound } = await import("./review-session.mjs");
    const tree = { epic:"one", key:"a", path:DATA, wagon:"WV-0001" };
    const key = (name="A", model="m", br="b", plan="p", t=tree) => sessionKey(t,br,plan,{name,rt:{name:"codex"}},model);
    for (const other of [key("B"),key("A","m2"),key("A","m","c"),key("A","m","b","plan"),key("A","m","b","p",{...tree,wagon:"WV-0002"})])
        assert.notEqual(key(),other);
    const a = "diff --git a/a b/a\n+прежнее\n", b = "diff --git a/b b/b\n+новое\n";
    const previous = {id:"session-1",files:fragments(a)};
    const next = followup(previous,fragments(a+b),"отчёт","замечание",8000);
    assert.doesNotMatch(next,/прежнее/);
    for (const part of ["отчёт","замечание","новое"]) assert.ok(next.includes(part));
    const calls = [];
    const go = result => reviewRound({ previous, full:"полное", next, cancelled:()=>false, run:async (prompt,id)=>{
        calls.push([prompt,id]); return id ? result : {ok:true};
    }});
    assert.ok((await go({ok:true,sessionId:previous.id})).continued);
    assert.deepEqual(calls,[[next,previous.id]]);
    assert.ok((await go({ok:false,err:"session not found"})).reset);
    assert.deepEqual(calls.at(-1),["полное",undefined]);
    await go({ok:false,err:"rate limit"});
    assert.equal(calls.length,4);
});

test("разовый CLI восстанавливает только нужную сессию с режимом чтения", async () => {
    const { runtime, onceSession } = await import("../runtimes/index.mjs");
    const id = "12345678-0000-0000-0000-123456789012";
    for (const name of ["codex","claude"]) {
        const raw = JSON.stringify(name==="codex"?{type:"thread.started",thread_id:id}:{type:"result",session_id:id});
        assert.equal(onceSession(name,raw),id);
        assert.equal(onceSession(name,'{"type":"item.completed","session_id":"bad"}'),null);
        const {args} = runtime(name).onceCommand({resume:id,readOnly:true,bin:{cmd:"demo",pre:[]}});
        assert.ok(args.includes(id));
        assert.ok(args.includes(name==="codex"?"resume":"--resume"));
        assert.ok(args.includes(name==="codex"?"read-only":"--disallowedTools"));
    }
});

test("лимит отделяет волны и учитывает вызов без ответа, но не отказ до запуска", () => {
    const j = {tree:"x", task:"review", reviewWave:"WV-0010", reviewInvoked:true, status:"fail"};
    const other = {...j,reviewWave:"WV-0011"};
    const current = {wave:j.reviewWave};
    assert.equal(R.reviewCapped("x",[j,other,{...j,reviewInvoked:false}],current),false);
    assert.equal(R.reviewCapped("x",[j,other,j],current),true);
    assert.equal(R.reviewCapped("x",[j,other,j],{train:true,wagon:other.reviewWave}),false);
});

test("правка документа меняет ревью, но не проверки кода, добавление в git не старит вердикт", async t => {
    const {execFileSync} = await import("node:child_process");
    const {reviewDocs, sameDocs} = await import("./review-docs.mjs");
    const {codeFp} = await import("./fingerprint.mjs");
    const {reviewStep} = await import("./idle.mjs");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(),"review-doc-"));
    t.after(() => fs.rmSync(repo,{recursive:true,force:true}));
    const g = (...args) => execFileSync("git",args,{cwd:repo,stdio:"pipe"});
    g("init","-q"); g("config","user.email","t@t"); g("config","user.name","t");
    g("commit","--allow-empty","-qm","base"); g("branch","staging"); g("checkout","-qb","work");
    const fp = await codeFp(repo,true);
    assert.ok(fp);
    assert.equal(await reviewDocs(repo),"");
    const file = path.join(repo,"docs","план пилота.md");
    fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file,"v1");
    const first = await reviewDocs(repo);
    assert.ok(first);
    fs.writeFileSync(file,"v2");
    const second = await reviewDocs(repo);
    assert.ok(second);
    assert.notEqual(reviewStep({reviewDocs:first}),reviewStep({reviewDocs:second}));
    assert.equal(sameDocs({},second),false);
    assert.equal(sameDocs({reviewDocs:first,reviewDocsEnd:second},second),false);
    assert.equal(sameDocs({reviewDocs:first,reviewDocsEnd:first},second),false);
    g("add","-A"); g("commit","-qm","docs");
    assert.equal(sameDocs({reviewDocs:second,reviewDocsEnd:second},await reviewDocs(repo)),true);
    fs.writeFileSync(file,"v3");
    assert.notEqual(await reviewDocs(repo),second);
    assert.equal(await codeFp(repo,true),fp);
    assert.equal(sameDocs({},null),false);
});

test("повторное ревью передаёт новые участки, при исчезновении старого — весь файл",async()=>{
    const {followup, fragments} = await import("./review-session.mjs");
    const head = "diff --git a/a b/a\n", old = "@@ -1 +1 @@\n+старое\n", add = "@@ -50 +50 @@\n+новое\n";
    const prev = {files:fragments(head + old)};
    const msg = followup(prev,fragments(head + old + add),"","rc-1",8000);
    assert.match(msg,/новое/);
    assert.doesNotMatch(msg,/старое/);
    assert.match(followup({files:fragments(head+old+add)},fragments(head+old),"","",8000), /старое/);
});

test("обязательный второй голос нельзя заменить молчанием", () => {
    writeLog("j9201", ["── ревьюер A · один ──", "ВЕРДИКТ: ЗА", "── ревьюер B · два ──", "нет ответа"]);
    const job = {id:"j9201", tree:"t", reviewPlan:{required:["A","B"]}};
    R.parseReview(job);
    assert.equal(job.status, "fail");
    assert.match(job.summary, /B/);
    assert.ok(!job.review);
});

test("конец длинного ответа второго ревьюера становится отдельной карточкой", () => {
    writeLog("j9202", ["── ревьюер A · один ──", "ВЕРДИКТ: ЗА", "я".repeat(9000),
        "── ревьюер B · два ──", "ВЕРДИКТ: ПРОТИВ", "- a.ts:3 — ошибка ¦ открыть ¦ test=one"]);
    const job = {id:"j9202", tree:"t", reviewWave:"WV-0001", snap:{"a.ts":"hash"}};
    R.parseReview(job);
    assert.equal(job.review.verdict, "ВОПРОСЫ");
    const [card] = job.review.findings;
    assert.deepEqual([card.author.name, card.before, card.check, card.reproduce], ["B","hash","test=one","открыть"]);
});

test("после краткого сбоя Codex через минуту проверяем маршрут заново", async () => {
    const opts = { model: "retry-probe", rt: { name: "codex" }, cwd: "." };
    const err = "WARNING: This thread is configured to ask a human for approval.\n- To disable prompts\nснят по времени: 1 мин";
    const first = await R.probeReviewer({ ...opts, now: 1, run: async () => ({ ok:false, err }) });
    assert.equal(first.why, "снят по времени: 1 мин");
    const run = async () => ({ ok:true, text:"OK" });
    assert.equal((await R.probeReviewer({ ...opts, now: 50000, run })).ok, false);
    assert.equal((await R.probeReviewer({ ...opts, now: 60001, run })).ok, true);
});

test("правила снимка для ревью не открывают внешние ссылки и маскируют секреты", () => {
    const root = fs.mkdtempSync(path.join(DATA,"rules-"));
    fs.writeFileSync(path.join(root,"CLAUDE.md"),"Правила проекта\ntoken=synthetic-value");
    fs.writeFileSync(path.join(root,"outside"),"внешний документ");
    fs.symlinkSync("outside",path.join(root,"AGENTS.md"));
    const rules = R.snapshotRules(root);
    assert.match(rules,/Правила проекта/);
    assert.doesNotMatch(rules,/внешний документ|synthetic-value/);
});

test("ревью получает только правила областей с изменёнными файлами", () => {
    const root = fs.mkdtempSync(path.join(DATA,"areas-"));
    const rules = path.join(root,".claude","rules");
    fs.mkdirSync(rules,{recursive:true});
    for (const area of ["app","ops"]) fs.writeFileSync(path.join(rules,area+".md"),'---\npaths:\n  - "'+area+'/**"\n---\n'+area);
    const text = R.snapshotRules(root,["app/x.ts"]);
    assert.match(text,/app.md/);
    assert.doesNotMatch(text,/ops.md/);
});

test("подтверждение старого замечания учитывается отдельно от новых вопросов", () => {
    const vote = { verdict: "ВОПРОСЫ", text: "ПРОВЕРЕНО rc-j1-0 проверка в файле a.js" };
    assert.deepEqual(R.unchecked(["rc-j1-0", "rc-j1-1"], [vote, { ...vote, verdict: "ЗА" }]), ["rc-j1-1"]);
    assert.deepEqual(R.unchecked(["rc-j1-0"], []), ["rc-j1-0"]);
});

test("новый отпечаток и зелёные доказательства не обнуляют лимит ревью", () => {
    const j = { id:"j5", tree:"x", task:"review", status:"fail", fpStart:"a", fpEnd:"a",
        endedAt:Date.now(), review:{verdict:"ВОПРОСЫ"} };
    const t = { fp:"b", reviewProofIssue:"12/12", review:{fresh:false, jobId:j.id},
        verdict:{tests:"green"}, proofChecks:[{state:"ok"}] };
    const cap = overrides => R.reviewCapped("x", Array(5).fill(j), {...t,...overrides});
    assert.equal(cap({}),true);
    assert.equal(cap({fp:"a"}),true);
    assert.equal(cap({proofChecks:[{state:"fail"}]}),true);
    assert.equal(cap({review:{fresh:true,jobId:j.id}}),true);
});

test("ссылка на корень снимка допустима, ссылка на чужие правила внутри него запрещена", () => {
    const tmp = fs.mkdtempSync(path.join(DATA,"alias-")), root = path.join(tmp,"root"), alias = path.join(tmp,"alias");
    const rules = path.join(root,".claude","rules");
    fs.mkdirSync(rules,{recursive:true});
    fs.symlinkSync(root,alias,"junction");
    fs.writeFileSync(path.join(rules,"app.md"),'---\npaths:\n  - "app/**"\n---\napp');
    assert.match(R.snapshotRules(alias,["app/x.ts"]),/app.md/);
    const external = path.join(tmp,"external");
    fs.renameSync(rules,external);
    fs.symlinkSync(external,rules,"junction");
    assert.equal(R.snapshotRules(alias,["app/x.ts"]),"");
});

test("после контрольной точки доступен один новый круг без сброса прошлых вердиктов",()=>{
    const policy={reviewAfter:{"WV-0001":"j2"}},t={wave:"wv-0001"};
    const job=id=>({id,tree:"a",task:"review",reviewWave:t.wave,review:{verdict:"ВОПРОСЫ"}});
    assert.equal(R.reviewCapped("a",[job("j1"),job("j2")],t,policy),false);
    assert.equal(R.reviewCapped("a",[job("j1")],t,policy),true);
    assert.equal(R.reviewCapped("a",[job("j2"),job("j3")],t,policy),true);
});

test("предел ревью запрещает пустой повтор и не задерживает одобренный снимок", async () => {
    const {reviewStop} = await import("./review.mjs");
    const t={key:"a",wave:"WV-0001",stages:[{id:"review",done:false}]};
    const b={review:{blocked:true,capped:true,available:68704,need:130000}};
    assert.match(reviewStop(t,b,[],{}),/68704.*130000/);
    assert.equal(reviewStop(t,{review:{blocked:false}},[],{}),"");
    assert.match(reviewStop(t,{error:true},[],{}),/сверки/);
    t.stages[0].done=true;
    assert.equal(reviewStop(t,b,[],{}),"");
});

test("автопоезд учитывает предварительно заданную квоту только в своей волне",()=>{
    const t={wave:"wv-0001"},policy={reviewCalls:{"WV-0001":3}};
    const jobs=["j1","j2","j3"].map(id=>({id,tree:"a",task:"review",reviewWave:t.wave,reviewInvoked:true}));
    assert.equal(R.reviewCapped("a",jobs.slice(0,2),t,policy),false);
    assert.equal(R.reviewCapped("a",jobs,t,policy),true);
    assert.equal(R.reviewCapped("a",jobs.slice(0,2),t,{reviewCalls:{"WV-0002":3}}),true);
    assert.equal(R.reviewCapped("a",jobs.slice(0,2),t,{...policy,reviewAfter:{"WV-0001":"j1"}}),true);
})

test("правила перепроверки выбираются только по однозначным заголовкам Git",()=>{
    const patch="diff --git a/a.ts b/a.ts\n+diff --git a/fake b/fake\ndiff --git a/test/b.ts b/test/b.ts"
    assert.deepEqual(R.deltaRuleFiles(patch),["a.ts","test/b.ts"])
    assert.equal(R.deltaRuleFiles(patch+"\ndiff --git a/old b/new"),null)
    assert.equal(R.deltaRuleFiles("diff --git a/with space b/with space"),null)
    assert.equal(R.deltaRuleFiles(""),null)
})

test("подтверждение одного примера не закрывает ID с оставшимся дефектом", async () => {
    const {findingCards,reviewThreads} = await import("./review-findings.mjs");
    const id = "rc-j1-0";
    const original = {id,jobId:"j1",file:"a.ts",line:1,defect:"пропуск",reproduce:"строка",status:"open",severity:"blocking"};
    const vote = {verdict:"ВОПРОСЫ",text:"- a.ts:2 — rc-j1-0 сохраняется для нуля ¦ ноль ¦ unit\nПРОВЕРЕНО rc-j1-0 строка обработана"};
    const cards = findingCards([vote],{id:"j2"});
    assert.deepEqual(R.unchecked([id],[vote],cards),[id]);
    const [item,...rest] = reviewThreads([original,...cards]);
    assert.deepEqual(rest,[]);
    assert.equal(item.id,id);
    assert.equal(item.reproduce,"ноль / строка");
    assert.deepEqual(R.unchecked([id],[vote],[{...cards[0],severity:"note"}]),[]);
    assert.deepEqual(R.unchecked([id],[vote],[{...cards[0],defect:"см. rc-j1-0"}]),[]);
});

test("у повторного ревью есть указатель на прежние документы, правка правил передаётся целиком",()=>{
    const root=fs.mkdtempSync(path.join(DATA,"index-"))
    const long="## Требования\n"+"детали ".repeat(600)
    fs.writeFileSync(path.join(root,"AGENTS.md"),long)
    fs.writeFileSync(path.join(root,"CONTRIBUTING.md"),"Короткая инструкция")
    const index=R.snapshotRules(root,["api.ts"],true)
    assert.match(index,/AGENTS.md.*Требования/)
    assert.match(index,/Короткая инструкция/)
    assert.doesNotMatch(index,/детали/)
    assert.match(R.snapshotRules(root,["AGENTS.md"],true),/детали/)
    assert.match(R.snapshotRules(root,["api.ts"]),/детали/)
})

test("явный отказ с уточнением в другом файле сохраняет вердикт, ID, оба места и критерий", () => {
    const prior = {id:"rc-j9199-1",jobId:"j9199",wave:"WV-0001",status:"open",severity:"blocking",
        file:"model.ts",line:3,criterion:"одна версия",defect:"разные версии",reproduce:"два чтения"};
    writeLog("j9209",["── ревьюер A · один ──","ВЕРДИКТ: ПРОТИВ",
        "- route.ts:6 — rc-j9199-1. настройка читается раньше ¦ изменить настройку ¦ test=x ¦ один снимок",
        "- route.ts:8 — потеря ошибки ¦ сбой чтения ¦ test=y"]);
    const job = {id:"j9209",tree:"t",reviewWave:prior.wave,recheckIds:[prior.id],reviewCards:[prior]};
    R.parseReview(job);
    assert.equal(job.review.verdict,"ПРОТИВ");
    assert.equal(job.review.findings.length,2);
    const [card]=job.review.findings;
    assert.equal(card.id,prior.id);
    assert.equal(card.criterion,prior.criterion);
    assert.equal(card.file,"route.ts");
    assert.equal(card.related[0].file,prior.file);
    assert.equal(job.review.rechecked[0].confirmed,false);
    assert.equal(job.status,"fail");
});

test("Flash возвращает замечания слоту, не занимает вызов Astra и не может закрыть станцию", async ()=>{
    const {FLASH}=await import("./flash.mjs")
    const {reviewProof}=await import("./evidence.mjs")
    const id="j9913", wave="WV-1199"
    const job={id,task:"review",tree:"slot",status:"ok",requiresFlash:true,flashOnly:true,reviewWave:wave,reviewScope:"scope",
        flashGate:{model:FLASH,status:"red",snapshot:"same",scope:"scope"},audit:{id:"same",complete:false},reviewPlan:{required:["F"]}}
    writeLog(id,["── ревьюер F · "+FLASH+" ──","ВЕРДИКТ: ВОПРОСЫ","- x.ts:4 — ошибка ¦ повтор ¦ не указана ¦ тест"])
    R.parseReview(job)
    assert.equal(job.status,"fail")
    assert.equal(job.review.findings[0].file,"x.ts")
    assert.equal(job.review.findings[0].severity,"blocking")
    assert.ok(reviewProof(job,"scope"))
    const old={tree:"slot",task:"review",reviewWave:wave,reviewInvoked:true}
    const policy={astraWaves:[wave]}
    assert.equal(R.reviewCapped("slot",[old,old,job,job],{wave},policy),false)
    const actual={...old,requiresFlash:true}
    assert.equal(R.reviewCapped("slot",[actual,job,actual],{wave},policy),true)
    writeLog(id,["── ревьюер F · "+FLASH+" ──","ВЕРДИКТ: ЗА"])
    const fake={...job,status:"ok",review:null}
    R.parseReview(fake)
    assert.equal(fake.status,"fail")
    assert.ok(!fake.review)
})

test("автопоезд открывает один цикл по последнему разрешённому отказу и не теряет предел после перезапуска",()=>{
    const wave="WV-0001",t={wave},p={reviewRoundAfter:{[wave]:"paid"},astraWaves:[wave]}
    const j={tree:"x",task:"review",reviewWave:wave,requiresFlash:true,reviewInvoked:true,review:{verdict:"ВОПРОСЫ"}}
    const anchor={...j,reviewReservation:"paid"}
    assert.equal(R.reviewCapped("x",[j,j],t,p),true)
    assert.equal(R.reviewCapped("x",[j,anchor],t,p),false)
    assert.equal(R.reviewCapped("x",[j,anchor,{...j,flashOnly:true},j],t,p),false)
    assert.equal(R.reviewCapped("x",[j,anchor,j,j],t,p),true)
    assert.equal(R.reviewCapped("x",[j,{...anchor,review:{verdict:"ЗА"}}],t,p),true)
})

test("красное повторное ревью Flash подтверждает 13 прежних исправлений и возвращает один новый дефект",async()=>{
    const {screenChanges,flashReviewText}=await import("./flash-review.mjs")
    const {FLASH}=await import("./flash.mjs")
    const reviewCards=Array.from({length:13},(_,i)=>({id:"rc-j10-"+i,jobId:"j10",author:{name:"F",model:FLASH},
        status:"open",severity:"blocking",file:"x.ts",line:i+1,defect:"не проверено поле "+i}))
    const recheckIds=reviewCards.map(f=>f.id)
    const req={files:["x.ts"],plan:"цель",packets:[{block:"старый код".repeat(900)}],previous:recheckIds.join("\n"),
        repeat:{id:"j10",patch:"diff --git a/x.ts b/x.ts\n+исправление"},reviewCards}
    const result=await screenChanges({...req,run:async input=>{
        assert.match(input,/checked/)
        assert.ok(input.includes('"confirmable":'+JSON.stringify(recheckIds)))
        return {text:JSON.stringify({status:"red",findings:[{file:"x.ts",line:25,defect:"нет поля",example:"пусто",fix:"добавить поле"}],
            checked:recheckIds.map((id,i)=>({id,evidence:"x.ts проверяет поле "+i}))})}
    }})
    const job={id:"j9914",task:"review",tree:"slot",status:"ok",requiresFlash:true,flashOnly:true,reviewWave:"WV-1199",reviewCards,recheckIds,
        flashGate:{model:FLASH,status:"red"},audit:{complete:false},reviewPlan:{required:["F"]}}
    writeLog(job.id,[flashReviewText(result)])
    R.parseReview(job)
    assert.equal(job.status,"fail")
    assert.equal(job.review.verdict,"ВОПРОСЫ")
    assert.deepEqual(job.review.rechecked.filter(f=>f.confirmed).map(f=>f.id),recheckIds)
    assert.deepEqual(job.review.findings.map(f=>f.id),["rc-j9914-0"])
})

test("Flash может уточнить замечание Astra, но закрыть его должна сама Astra",async()=>{
    const {reviewThreads}=await import("./review-findings.mjs")
    const {flashVerdict,flashReviewText}=await import("./flash-review.mjs")
    const old={id:"rc-j1-0",jobId:"j1",author:{name:"A"},file:"x.ts",line:1,defect:"сбой",status:"open",severity:"blocking"}
    const update={...old,id:"rc-j2-0",jobId:"j2",author:{name:"F"},defect:old.id+". сбой при пустом вводе"}
    const reviewCards=reviewThreads([old,update])
    assert.equal(reviewCards.length,1)
    const response={status:"red",findings:[{file:"x.ts",line:2,defect:"второй сбой",example:"пусто",fix:"проверка"}],
        checked:[{id:old.id,evidence:"x.ts проверяет вход"}]}
    const result=flashVerdict(JSON.stringify(response),["x.ts"],reviewCards)
    const job={id:"j9915",tree:"slot",flashOnly:true,reviewCards,recheckIds:[old.id]}
    writeLog(job.id,[flashReviewText(result)])
    R.parseReview(job)
    assert.equal(job.review.rechecked[0].confirmed,false)
    assert.deepEqual(job.review.findings.map(f=>f.id),[old.id,"rc-j9915-0"])
    writeLog("j9916",["── ревьюер A · модель ──","ВЕРДИКТ: ЗА","ПРОВЕРЕНО "+old.id+" x.ts проверяет вход"])
    const astra={id:"j9916",tree:"slot",reviewCards,recheckIds:[old.id]}
    R.parseReview(astra)
    assert.equal(astra.review.rechecked[0].confirmed,true)
})
