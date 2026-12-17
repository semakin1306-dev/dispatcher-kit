// Приёмка (accept.mjs): прогон с поддельной командой приёмки (настоящий процесс, без сети), окружение команды,
// итоги на пункты записей волн, ответ агента с чек-листом, спеки по шаблону, напоминания «ПОСЛЕ ВЫКАТА».
//   node --test scripts/dev/dashboard/accept.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dk-accept-"));
process.env.DASH_DATA = path.join(TMP, "data");
fs.mkdirSync(process.env.DASH_DATA, { recursive: true });
after(async () => {
    const st = await import("./store.mjs");
    await st.settled();
    st.flushSync();
    await st.settled();
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const A = await import("./accept.mjs");
const { S } = await import("./state.mjs");
const { settled } = await import("./store.mjs");
A.loadAcceptance();
A.loadReminders();
if (!Array.isArray(S.jobs))
    (await import("./jobs.mjs")).loadJobs([]);

// Запуск шага как у раннера: строка — в оболочку, окружение — поверх своего.
const run = (step, write) => new Promise((res) => {
    const c = cp.spawn(step.text, { cwd: step.cwd, shell: true, env: { ...process.env, ...(step.env || {}) }, windowsHide: true });
    c.stdout.on("data", (d) => write(String(d)));
    c.stderr.on("data", (d) => write(String(d)));
    c.on("close", (code) => res(code));
});
const fakeCmd = (body) => {
    const f = path.join(TMP, "fake-accept-" + Math.random().toString(36).slice(2) + ".mjs");
    fs.writeFileSync(f, body);
    return "node \"" + f.replace(/\\/g, "/") + "\"";
};

test("прогон с поддельной командой: окружение доходит до команды, метки [iN] из вывода — на пункты, код возврата сохраняется", async () => {
    const cmd = fakeCmd(`
const e = process.env;
console.log("stand=" + e.DISPATCHER_STAND_URL + " waves=" + e.DISPATCHER_ACCEPT_WAVES + " items=" + (e.DISPATCHER_ACCEPT_ITEMS || "-"));
console.log("  ✓  1 › e2e/wv-0001.accept.spec.ts:3:1 › [i1] список (1.0s)");
console.log("  ✘  2 › e2e/wv-0001.accept.spec.ts:7:1 › [i2] форма (2.0s)");
console.log("  ✓  3 › e2e/wv-0002.accept.spec.ts:3:1 › [i1] поиск (0.5s)");
process.exit(1);
`);
    let log = "";
    const env = { DISPATCHER_STAND_URL: "https://stand.example.com", DISPATCHER_ACCEPT_WAVES: "WV-0001 WV-0002" };
    const r = await A.runAcceptCommand({ cmd, cwd: TMP, env, waves: ["WV-0001", "WV-0002"], write: (s) => { log += s; }, run });
    assert.equal(r.code, 1);
    assert.match(log, /stand=https:\/\/stand\.example\.com waves=WV-0001 WV-0002 items=-/);
    assert.deepEqual(r.results.map((x) => [x.wave, x.id, x.st]), [["WV-0001", "i1", "ok"], ["WV-0001", "i2", "bad"], ["WV-0002", "i1", "ok"]]);

    S.acc["wv0001-a|s1"] = {
        key: "wv0001-a",
        merges: ["s1"],
        items: [
            { id: "i1", where: "/", todo: "a", expect: "b", how: "auto", state: "todo", comment: "" },
            { id: "i2", where: "/", todo: "c", expect: "d", how: "auto", state: "todo", comment: "" },
        ],
    };
    const sum = A.applyAcceptRun({ id: "j7" }, r.results, { "0001": "wv0001-a|s1", "0002": "wv0002-b|s2" });
    assert.deepEqual(sum, { ok: 2, bad: 1, skip: 0, stray: 1, lost: 0 }, "у второй волны чек-листа нет — итог «без пункта»");
    assert.equal(S.acc["wv0001-a|s1"].items[0].auto.st, "ok");
    assert.equal(S.acc["wv0001-a|s1"].items[1].auto.st, "bad");
    assert.equal(S.acc["wv0001-a|s1"].items[1].auto.job, "j7");
    assert.deepEqual(S.acc["wv0002-b|s2"].autoStray.map((a) => a.title), ["[i1] поиск"]);
    await settled();
    assert.ok(fs.existsSync(A.ACC_FILE), "записи сохранены в папке данных");
});

test("UI-аудит: кадры упавших тестов не идут в приговор, от прошедшего — последний кадр", () => {
    // ⚠ Дефект 06.12.2026: брались первые .png обхода вместе с test-failed-*; кадр падения (скелетон, анимация)
    // vision-модель читала как «пустой экран» и ставила ПРОТИВ. Волна краснела по кадру падения, а не по продукту.
    const root = path.join(process.env.DASH_DATA, "accept-rec", "WV-9901");
    const put = (dir, file) => {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
        fs.writeFileSync(path.join(root, dir, file), "png");
    };
    put("a-failed", "test-failed-1.png");
    put("a-failed", "test-finished-1.png");
    put("b-passed", "test-finished-1.png");
    put("b-passed", "test-finished-2.png");
    put("c-passed", "test-finished-1.png");
    const shots = A.uiShots("WV-9901");
    assert.deepEqual(shots.map((p) => path.basename(path.dirname(p))), ["b-passed", "c-passed"], "упавший тест — без кадра; прошедшие — по одному");
    assert.match(path.basename(shots[0]), /test-finished-2\.png$/, "от теста берётся последний кадр, а не первый");
    assert.deepEqual(A.uiShots("WV-9901", 1).length, 1, "предел кадров соблюдается");
    fs.rmSync(root, { recursive: true, force: true });
});

test("перепрогон одного пункта: прежние итоги остальных пунктов остаются", () => {
    const e = S.acc["wv0001-a|s1"];
    A.applyAcceptRun({ id: "j8", accItem: "i2" }, [{ wave: "WV-0001", id: "i2", st: "ok", title: "[i2] форма" }], { "0001": "wv0001-a|s1" });
    assert.equal(e.items[1].auto.st, "ok");
    assert.equal(e.items[0].auto.job, "j7");
});

test("шард «только красные»: сбрасываются отметки только перезапущенных пунктов (дефект 04.12)", () => {
    const e = S.acc["wv0001-a|s1"];
    const results = [{ wave: "WV-0001", id: "i2", st: "bad", title: "[i2] форма" }];
    const only = A.onlyMapForShard({ id: "j9", accShard: true, accOnlyRed: true }, results);
    assert.deepEqual(only, { "0001": ["i2"] }, "карта — только перезапущенные пункты");
    A.applyAcceptRun({ id: "j9", accShard: true, accOnlyRed: true }, results, { "0001": "wv0001-a|s1" }, only);
    assert.equal(e.items[1].auto.st, "bad", "перезапущенный пункт обновился");
    assert.equal(e.items[1].auto.job, "j9");
    assert.equal(e.items[0].auto.st, "ok", "пункт, который не перезапускали, остался зелёным");
    assert.equal(e.items[0].auto.job, "j7");
});

test("полный шард волны по-прежнему сбрасывает прошлые авто-отметки", () => {
    const e = S.acc["wv0001-a|s1"];
    const results = [{ wave: "WV-0001", id: "i1", st: "ok", title: "[i1] список" }];
    assert.equal(A.onlyMapForShard({ id: "j10", accShard: true }, results), null, "у полного прогона карты нет");
    A.applyAcceptRun({ id: "j10", accShard: true }, results, { "0001": "wv0001-a|s1" }, null);
    assert.equal(e.items[0].auto.st, "ok");
    assert.equal(e.items[1].auto, undefined, "неперезапущенный пункт полного прогона теряет старую отметку");
});

test("окружение команды: адрес стенда, волны, метки пунктов; спеки — только когда задан accept.specGlob", () => {
    const ws = [{ key: "wv0001-a", wave: "WV-0001" }, { key: "tr-x#WV-0002", wave: "WV-0002" }];
    const env = A.acceptEnv(ws, { items: "\\[i2\\]", standUrl: "https://stand.example.com", specs: () => ["e2e/x.spec.ts"] });
    assert.equal(env.DISPATCHER_STAND_URL, "https://stand.example.com");
    assert.equal(env.DISPATCHER_ACCEPT_WAVES, "WV-0001 WV-0002");
    const deployment = {treeSha:"a123456789"};
    assert.equal(A.acceptEnv(ws, {deployment}).DISPATCHER_STAND_SHA, deployment.treeSha);
    assert.equal(A.acceptEnv(ws, {deployment, standUrl:"https://other.invalid"}).DISPATCHER_STAND_SHA, undefined);
    assert.equal(env.DISPATCHER_ACCEPT_ITEMS, "\\[i2\\]");
    assert.equal("DISPATCHER_ACCEPT_SPEC" in env, false, "у демо-проекта нет accept.specGlob");
    assert.equal("DISPATCHER_ACCEPT_ITEMS" in A.acceptEnv(ws, { standUrl: "" }), false);
});

test("спеки приёмки по шаблону: обход от неизменной части пути, служебные папки пропускаются", () => {
    const root = path.join(TMP, "repo");
    for (const f of [
        "e2e/accept/wv-0001.accept.spec.ts",
        "e2e/accept/sub/wv-0002.accept.spec.ts",
        "e2e/accept/helpers.ts",
        "e2e/other/wv-0003.accept.spec.ts",
        "node_modules/e2e/accept/wv-0004.accept.spec.ts",
    ]) {
        fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
        fs.writeFileSync(path.join(root, f), "");
    }
    assert.deepEqual(A.acceptSpecFiles(root, "e2e/accept/**/*.accept.spec.ts"), ["e2e/accept/sub/wv-0002.accept.spec.ts", "e2e/accept/wv-0001.accept.spec.ts"]);
    assert.deepEqual(A.acceptSpecFiles(root, ""), []);
});

test("ответ агента: чек-лист принят — пункты и ранние итоги на них; без блока — «не принят», пункты прежние", () => {
    S.acc["wv0005-c|s5"] = { key: "wv0005-c", autoStray: [{ st: "ok", title: "[i1] главная", job: "j1", at: 1 }] };
    const a = {
        capture: { kind: "accept", tree: "wv0005-c", accKey: "wv0005-c|s5", startRev: 1, wave: "" },
        items: [
            { rev: 1, t: "user", text: "просьба" },
            { rev: 2, t: "assistant", text: "сейчас посмотрю" },
            { rev: 3, t: "tool" },
            {
                rev: 4,
                t: "assistant",
                text: "```checklist\n- i1 | / | открыть | видна главная | авто\n- i2 | /x | нажать | ок | руками\n```",
            },
        ],
    };
    A.captureReply(a);
    const e = S.acc["wv0005-c|s5"];
    assert.equal(a.capture, null);
    assert.deepEqual(e.items.map((x) => x.id), ["i1", "i2"]);
    assert.equal(e.items[0].auto.st, "ok", "итог, пришедший раньше чек-листа, лёг на пункт");
    assert.ok(e.gotAt);
    const gotAt = e.gotAt;
    A.acceptGot({ tree: "wv0005-c", accKey: "wv0005-c|s5", wave: "" }, "чек-лист такой: открыть главную");
    assert.match(e.raw, /^Ответ не принят: нет блока/);
    assert.equal(e.items.length, 2);
    assert.equal(e.gotAt, gotAt);
    A.acceptGot({ tree: "tr#WV-0006", accKey: "tr#WV-0006|s6", wave: "WV-0006" }, "WV-0007\n```checklist\n- i1 | / | a | b | авто\n```");
    assert.match(S.acc["tr#WV-0006|s6"].raw, /спрашивали WV-0006/, "чек-лист чужого вагона не принимается");
});

test("свободный чек-лист станции «На стенде» — по ключу слот|ветка", () => {
    const a = { capture: { kind: "stand-checklist", tree: "wv0001-a", branch: "dev/wv-0001", startRev: 0 }, items: [{ rev: 1, t: "assistant", text: "1. Сделать: … Ожидаемо: …" }] };
    A.captureReply(a);
    assert.match(A.checklistOf(A.chkKey("wv0001-a", "dev/wv-0001")).text, /Ожидаемо/);
});

test("напоминания: строки «ПОСЛЕ ВЫКАТА» из ответа агента; с кнопки — только задача проекта без ввода; без повторов", async () => {
    const n = A.remAddFromText("wv0001-a", "ПОСЛЕ ВЫКАТА: прогнать линтер на стенде :: lint\nПОСЛЕ ВЫКАТА: почистить кеш :: rm -rf /tmp/x\nПОСЛЕ ВЫКАТА: нет");
    assert.equal(n, 2);
    const [r1, r2] = A.remindersList();
    assert.deepEqual([r1.cmd, r1.cmdRaw], ["lint", ""]);
    assert.deepEqual([r2.cmd, r2.cmdRaw], ["", "rm -rf /tmp/x"], "произвольная команда — только текстом");
    assert.equal(A.remAddFromText("wv0001-a", "ПОСЛЕ ВЫКАТА: прогнать линтер на стенде :: lint"), 0);
    assert.ok(A.REM_CMD.test("typecheck"));
    assert.equal(A.REM_CMD.test("api-test"), false, "задача с вводом с кнопки не запускается");
    await assert.rejects(A.remRun(r2), /запуск на стенде не настроен \(release\.stand\.exec\)/);
    const add = await A.remindersOp({ op: "add", text: "проверить", cmd: "curl x" });
    assert.equal(add.code, 200, "команда стенда — в карточку текстом; кнопка запуска — по release.stand.exec");
    assert.equal(A.remindersList().find((x) => x.id === add.body.id).cmdRaw, "curl x");
    assert.equal((await A.remindersOp({ op: "add", text: "проверить", cmd: "a\nb" })).code, 400, "многострочная — нет");
    assert.equal((await A.remindersOp({ op: "done", id: r1.id })).code, 200);
    assert.equal(r1.status, "done");
});

test("напоминания: одна команда — одна карточка; кнопка, ran и «Сделано» закрывают все ждущие с этой командой (28.11: три «пересева вики»)", async () => {
    S.reminders.length = 0;
    const seed = "cd apps/backend && TS_NODE_TRANSPILE_ONLY=true WIKI_SEED_APPLY=1 npx medusa exec ./src/scripts/seed-wiki-articles.ts";
    A.remAddFromText("wv0001-a", "ПОСЛЕ ВЫКАТА: пересев вики-справки :: " + seed);
    const seed2 = "cd apps/backend &&  WIKI_SEED_APPLY=1 TS_NODE_TRANSPILE_ONLY=true npx medusa exec ./src/scripts/seed-wiki-articles.ts";
    A.remAddFromText("orchestrator@demo", "ПОСЛЕ ВЫКАТА: пересев вики, статья postback-setup :: " + seed2);
    A.remAddFromText("orchestrator@demo", "ПОСЛЕ ВЫКАТА: пересев вики ещё раз :: `" + seed + "`");
    assert.equal(A.remindersList().length, 1, "дубли слились");
    const [r] = A.remindersList();
    assert.deepEqual([r.from, r.froms], ["wv0001-a", ["orchestrator@demo"]]);
    assert.deepEqual(A.remindersPublic()[0].fromTags.length, 2, "на странице — «от П1, ОРК»");
    // карточки, заведённые до слияния (старый код), закрываются вместе
    A.addReminder({ id: "old1", text: "пересев (старая)", cmd: "", cmdRaw: seed + " ", from: "x", at: 1, status: "wait" });
    A.addReminder({ id: "old2", text: "другая команда", cmd: "", cmdRaw: "WV0413_BACKFILL_DAYS=120 npx medusa exec ./b.ts", from: "x", at: 1, status: "wait" });
    A.remJobDone({ id: "j9", reminder: r.id, status: "ok" });
    assert.deepEqual(A.remindersList().map((x) => x.status), ["done", "done", "wait"]);
    assert.equal(A.remindersList()[1].doneHow, "button");
    // мимо кнопки: код не 0 — карточки остаются; 0 — закрыты, событие в журнале
    let x = await A.remindersOp({ op: "ran", cmd: "npx medusa exec ./b.ts  WV0413_BACKFILL_DAYS=120", where: "stand", by: "главный агент", code: 0 });
    assert.equal(x.body.closed, 0, "другая команда — не та");
    x = await A.remindersOp({ op: "ran", cmd: "WV0413_BACKFILL_DAYS=120  npx medusa exec ./b.ts", by: "главный агент", code: 1 });
    assert.equal(A.remindersList()[2].status, "wait", "код 1 — не сделано");
    x = await A.remindersOp({ op: "ran", cmd: "WV0413_BACKFILL_DAYS=120  npx medusa exec ./b.ts", by: "главный агент", code: 0 });
    assert.deepEqual([x.code, x.body.closed, A.remindersList()[2].status, A.remindersList()[2].doneBy], [200, 1, "done", "главный агент"]);
    // агент повторил строку в следующем докладе — команда уже выполнена после последнего выката: карточка не возвращается
    assert.equal(A.remAddFromText("orchestrator@demo", "ПОСЛЕ ВЫКАТА: пересев вики :: " + seed), 0);
    assert.equal(A.remindersList().filter((y) => y.status === "wait").length, 0);
    await A.remindersOp({ op: "dismiss", id: A.remindersList()[0].id });
    assert.equal((await A.remindersOp({ op: "ran", cmd: "x", where: "moon" })).code, 400);
    assert.equal((await A.remindersOp({ op: "ran", cmd: "" })).code, 400);
});

test("напоминания: карточка помнит выкат; после нового sha кнопка требует force", async () => {
    S.reminders.length = 0;
    S.jobs.push({ id: "dep-a", task: "deploy-staging", status: "ok", endedAt: 1000, sha: "aaa" });
    const add = await A.remindersOp({ op: "add", text: "прогнать линтер", cmd: "lint" });
    const r = A.remindersList().find((y) => y.id === add.body.id);
    assert.equal(r.deploySha, "aaa");
    S.jobs.push({ id: "dep-b", task: "deploy-staging", status: "ok", endedAt: 2000, sha: "bbb" });
    const x = await A.remindersOp({ op: "run", id: r.id });
    assert.equal(x.code, 409, "старая карточка не запускается после перевыката");
    assert.equal(x.body.stale, true);
    const forced = await A.remindersOp({ op: "run", id: r.id, force: true });
    assert.notEqual(forced.code, 409, "force проходит дальше проверки устаревания");
});

test("напоминания: шаг и для прода — после стенда переезжает в шаги прода, закрывается на проде (поле prod главнее текста)", async () => {
    S.reminders.length = 0;
    let x = await A.remindersOp({ op: "add", text: "открыть заголовок в CORS", cmd: "bash scripts/cors.sh", prod: true, from: "orchestrator@demo" });
    const r = A.remindersList().find((y) => y.id === x.body.id);
    assert.equal(r.prod, true);
    A.remAddFromText("wv0001-a", "ПОСЛЕ ВЫКАТА: пересев вики; после выката прода — тот же шаг на проде :: npx seed-wiki");
    A.remAddFromText("wv0001-a", "ПОСЛЕ ВЫКАТА И НА ПРОДЕ: перестроить индекс :: npx reindex");
    x = await A.remindersOp({ op: "add", text: "на проде не нужно, только стенд", cmd: "npx only-stand", prod: false });
    assert.deepEqual(A.remindersList().map((y) => !!y.prod), [true, true, true, false], "явное поле, текст «на проде», пометка строки; prod:false главнее текста");
    x = await A.remindersOp({ op: "ran", cmd: "bash  scripts/cors.sh", where: "stand", by: "run-on-stand", code: 0 });
    assert.deepEqual([x.body.closed, x.body.moved, r.status, r.stage], [0, 1, "wait", "prod"]);
    const pub = A.remindersPublic().find((y) => y.id === r.id);
    assert.deepEqual([pub.stage, pub.st], ["prod", "prodwait"]);
    await assert.rejects(A.remRun(r), /шаг прода кнопка не выполняет/);
    x = await A.remindersOp({ op: "ran", cmd: "bash scripts/cors.sh", where: "stand", code: 0 });
    assert.equal(x.body.moved + x.body.closed, 0, "на стенде уже сделано — повтор ничего не меняет");
    x = await A.remindersOp({ op: "ran", cmd: "bash scripts/cors.sh", where: "prod", by: "владелец", code: 0 });
    assert.deepEqual([x.body.closed, r.status], [1, "done"]);
    // «Сделано» на стенде у шага прода — переезд; второе «Сделано» — закрыт
    const s2 = A.remindersList()[1];
    x = await A.remindersOp({ op: "done", id: s2.id });
    assert.deepEqual([x.body.moved, s2.stage, s2.status], [1, "prod", "wait"]);
    x = await A.remindersOp({ op: "done", id: s2.id });
    assert.equal(s2.status, "done");
    // сделано на проде раньше стенда: после стенда — закрыт сразу
    const s3 = A.remindersList()[2];
    await A.remindersOp({ op: "ran", cmd: "npx reindex", where: "prod", code: 0 });
    assert.equal(s3.status, "wait");
    await A.remindersOp({ op: "ran", cmd: "npx reindex", code: 0 });
    assert.equal(s3.status, "done");
});

test("напоминания: проба check — поле карточки; без пробы кнопка «Проверить» отказывает, без release.stand.exec команда не проба", async () => {
    S.reminders.length = 0;
    A.remAddFromText("wv0001-a", "ПОСЛЕ ВЫКАТА: засеять справку :: npx seed :: проверка: test -f /tmp/seeded");
    const [r] = A.remindersList();
    assert.equal(r.check, "test -f /tmp/seeded");
    const pub = A.remindersPublic()[0];
    assert.equal(pub.checkMode, "", "у демо нет release.stand.exec — пробу не на чем выполнить");
    assert.equal((await A.remindersOp({ op: "check", id: r.id })).code, 400);
    assert.equal((await A.remindersOp({ op: "check" })).body.id, null, "проверять нечего — задачи нет");
});

test("модуль выключен (у демо-проекта нет accept.run) — действия панели отвечают 404, опрос агентов не идёт", async () => {
    assert.equal(A.acceptEnabled(), false);
    assert.equal((await A.acceptOp({ op: "ask" })).code, 404);
    assert.deepEqual(await A.acceptAsk(null), []);
    await assert.rejects(A.acceptRunJob(null, false, null, null), /accept\.run/);
});

test("статистика эпика скрывает чужие прогоны и общий итог смешанного запуска", async () => {
    const { scopedRuns } = await import("./accept.mjs");
    const run = { task: "accept-run", accWaves: ["x","y"], summary: "общий итог", status: "ok", prog: { done: 2 } };
    assert.deepEqual(scopedRuns([run, { ...run, accWaves: ["y"] }], [{key:"x"}], "a"),
        [{ ...run, accWaves:["x"], summary:"", status:"mixed", prog:null }]);
});

test("приёмка показывает живой шард своего эпика и использует провайдера визуальной роли", () => {
    const run = { task:"accept-shard", accWaves:["x"], status:"running" };
    assert.deepEqual(A.scopedRuns([run],[{key:"x"}],"a"),[run]);
    assert.deepEqual(A.scopedRuns([run],[{key:"y"}],"b"),[]);
    const cfg = {runtime:"opencode",runtimes:{visual:"codex"},models:{visual:"vision"}};
    assert.deepEqual(A.auditRoute(cfg),{runtimeName:"codex",primary:"vision"});
    assert.equal(A.auditRoute(cfg,{models:{visual:"other"}}).primary,"other");
});

test("нет результатов тестов — неполная приёмка, не зелёная", () => {
    const key = "wv0099-a|s1";
    S.acc[key] = { items:[{id:"i1",how:"auto"}] };
    A.applyAcceptRun({id:"j99",accShard:true},[],{"0099":key});
    assert.match(S.acc[key].incomplete.why,/i1/);
    delete S.acc[key];
});

test("массовый запуск и повтор ограничены волнами выбранного эпика", () => {
    const w = { epic:"a", key:"one", onStand:true, items:[{how:"auto"}] };
    const waves = [w,{...w,key:"two",verdict:"accepted"},{...w,key:"three",epic:"b"},{...w,key:"four",items:[{how:"manual"}]}];
    assert.deepEqual(A.runKeys(waves,"a",null),["one"]);
    assert.deepEqual(A.runKeys(waves,"a",["two","three"]),["two"]);
    assert.deepEqual(A.runKeys(waves,"b",null,true),["three"]);
    assert.deepEqual(A.runKeys(waves,"absent",null,true),[]);
});

test("после успешного выката старые шаги стенда уходят в архив, эпики разделены", async () => {
    S.reminders.length = 0;
    const make = (id, fields = {}) => ({ id, from: "orchestrator@alpha", status: "wait", at: 3000, text: id, ...fields });
    const old = make("old");
    S.reminders.push(old, make("prod", { prod: true }), make("probe", { check: "lint" }),
        make("fresh", { at: 5000 }), make("busy", { jobId: "active" }));
    S.jobs.push({ id: "active", status: "running" }, { id: "bad", task: "deploy-staging", status: "fail", endedAt: 4000 });
    A.archiveStandReminders();
    assert.equal(old.status, "wait");
    S.jobs.push({ id: "good", task: "deploy-staging", status: "ok", endedAt: 4000 });
    A.archiveStandReminders();
    assert.equal(old.dismissedByDeploy, "good");
    assert.equal((await A.remindersOp({ op: "run", id: old.id, force: true })).code, 409);
    assert.deepEqual(A.remindersPublic("alpha").map(r => r.id), ["prod", "probe", "fresh", "busy"]);
    assert.deepEqual(A.remindersPublic("beta"), []);
});
