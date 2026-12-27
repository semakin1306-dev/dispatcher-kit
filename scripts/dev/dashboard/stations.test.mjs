import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-stations-"));
process.env.DASH_DATA = TMP;
process.env.DASH_DRY = "1";
await import("./wiring.mjs");
const { S } = await import("./state.mjs");
// весь конвейер станций: модули ревью, выката и приёмки включены (в демо-конфиге выкат и приёмка выключены)
(await import("./modules.mjs")).setModuleStates({ review: true, release: true, accept: true });
const { STATIONS, applyReqs, dropEmptyChecks, mergedCarry, markMergedTree, notRequired, deriveStationResults,
    stagesOf, scanSecrets, scanReadability, migrationRollback } = await import("./stations.mjs");
const { frozenAfterCommit } = await import("./autochain.mjs");
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const FP = "6ba8276c1c0ee27e", KEY = "wv0000-sample";
const CHECKS = ["build", "guards", "tests", "review", "regress"];

const tree = (o = {}) => ({ key: KEY, kind: "slot", branch: "dev/wv-0000-sample", exists: true, readOnly: false, ahead: 1, dirtyTracked: 0, dirtyUntracked: 0, hasCode: true, fp: FP, ownerQ: null,
    verdict: { tests: "green", build: "notneeded", guards: "green", regress: "notneeded", note: "", bnote: "", gnote: "", rnote: "" }, ...o });

const greenAuto = () => ({
    impl: "коммитов впереди staging: 1",
    build: "сборка зелёная на текущем коде: apps/api",
    guards: "тайпчек долга зелёный",
    tests: "зелёные на текущем коде",
    review: "независимый ревьюер «ЗА»",
    regress: "соседи зелёные на текущем коде (красное staging не в счёт): API-тесты",
});
const done = (st) => st.filter((x) => x.done).map((x) => x.id);
const MERGE = { sha: "2cb6848a058a4e552dd5e628a218285aef88af6d", ct: 1793880000000, subject: "Merge branch 'dev/wv-0000-sample' into staging" };

describe("dropEmptyChecks — пустая ветка проверки не засчитывает", () => {
    test("ни коммитов, ни правок, не влита — зелёное staging не «Гарды» и не «Тесты» волны", () => {
        const t = tree({ ahead: 0, hasCode: false }), auto = { ...greenAuto(), plan: "найден файл плана волны" };
        delete auto.impl;
        dropEmptyChecks(t, auto, {});
        for (const k of CHECKS)
            assert.equal(k in auto, false, k);
        assert.equal(auto.plan, "найден файл плана волны");
        const st = stagesOf(t, auto, {});
        assert.deepEqual(done(st), ["plan"], "нет результата — не пройдено");
    });
    test("влитая ветка (своего кода впереди staging нет) — отметки остаются", () => {
        const t = tree({ ahead: 0, hasCode: false }), auto = { ...greenAuto(), commit: "влито в staging", staging: "влито: 2cb6848a05" };
        dropEmptyChecks(t, auto, {});
        for (const k of CHECKS)
            assert.ok(auto[k], k);
        const only = { ...greenAuto(), staging: "влито: 2cb6848a05" };
        dropEmptyChecks(t, only, {});
        for (const k of CHECKS)
            assert.ok(only[k], "только «В staging»: " + k);
    });
    test("закоммиченная или отмеченная вручную «Коммит»/«В staging» — отметки остаются", () => {
        for (const [a, mk] of [[{ commit: "коммитов впереди staging: 1, дерево чистое" }, {}], [{}, { commit: true }], [{}, { staging: true }]]) {
            const auto = { ...greenAuto(), ...a };
            dropEmptyChecks(tree({ ahead: 0, hasCode: false }), auto, mk);
            for (const k of CHECKS)
                assert.ok(auto[k], k + " " + JSON.stringify(mk));
        }
    });
    test("есть код или слот разведки — правило не действует", () => {
        let auto = greenAuto();
        dropEmptyChecks(tree({ ahead: 0, dirtyTracked: 2, hasCode: true }), auto, {});
        for (const k of CHECKS)
            assert.ok(auto[k], k);
        auto = greenAuto();
        dropEmptyChecks(tree({ ahead: 0, hasCode: false, readOnly: true }), auto, {});
        for (const k of CHECKS)
            assert.ok(auto[k], k);
    });
});

describe("mergedCarry — влитая ветка засчитывает проверки, прошедшие до влива", () => {
    test("влита и после влива ничего нет — тесты/гарды/регресс зелёные, сборка ok, пояснения сняты, merged", () => {
        const t = tree({
                ahead: 0,
                hasCode: false,
                verdict: {
                    tests: "stale",
                    build: "stale",
                    guards: "none",
                    regress: "notneeded",
                    note: "зелёные тесты шли на другом коде",
                    bnote: "x",
                    gnote: "y",
                    rnote: "z",
                },
            }),
            auto = {};
        mergedCarry(t, auto, MERGE);
        assert.deepEqual(t.verdict, { tests: "green", build: "ok", guards: "green", regress: "notneeded", note: "", bnote: "", gnote: "", rnote: "", merged: true });
        for (const k of CHECKS)
            assert.equal(auto[k], "влито в staging: проверки шли до влива", k);
        for (const k of ["plan", "red", "impl", "commit"])
            assert.equal(auto[k], "влито в staging: станция пройдена до влива", k);
        dropEmptyChecks(t, { ...auto, staging: "влито" }, {});
        const upTo = STATIONS.slice(0, STATIONS.findIndex((s) => s.id === "staging") + 1).map((s) => s.id);
        // Мягкие станции идут вне очереди «до staging»: они информационные, а не ворота.
        const soft = new Set(STATIONS.filter((s) => s.soft).map((s) => s.id));
        assert.deepEqual(done(stagesOf(t, { ...auto, staging: "влито" }, {})).filter((id) => !soft.has(id)), upTo.filter((id) => !soft.has(id)));
    });
    test("ручное «снято» сильнее «влито» и для станций до проверок", () => {
        const t = tree({ ahead: 0, hasCode: false }), auto = {};
        mergedCarry(t, auto, MERGE);
        assert.ok(!done(stagesOf(t, auto, { impl: false })).includes("impl"));
    });
    test("своя авто-отметка сильнее «влито»; notneeded остаётся notneeded", () => {
        const t = tree({ ahead: 0, verdict: { tests: "notneeded", build: "notneeded", guards: "green", regress: "notneeded" } }), auto = { review: "независимый ревьюер «ЗА»" };
        mergedCarry(t, auto, MERGE);
        assert.equal(auto.review, "независимый ревьюер «ЗА»");
        assert.equal(t.verdict.tests, "notneeded");
        assert.equal(t.verdict.build, "notneeded");
    });
    test("после влива доделка (коммиты или правки) — проверки заново, вердикт не трогается (влита, впереди 2 коммита)", () => {
        for (const o of [{ ahead: 2 }, { ahead: 0, dirtyTracked: 1 }, { ahead: 0, dirtyUntracked: 1 }]) {
            const t = tree({
                    ...o,
                    verdict: {
                        tests: "stale",
                        build: "ok",
                        guards: "green",
                        regress: "green",
                        note: "зелёные тесты шли на другом коде",
                    },
                }),
                before = JSON.stringify(t.verdict),
                auto = {};
            mergedCarry(t, auto, MERGE);
            assert.equal(JSON.stringify(t.verdict), before);
            assert.deepEqual(auto, {});
        }
    });
    test("не влита — ничего", () => {
        const t = tree({ ahead: 0 }), auto = {};
        mergedCarry(t, auto, null);
        assert.deepEqual(auto, {});
        assert.equal(t.verdict.merged, undefined);
    });
});

describe("applyReqs и frozenAfterCommit — закоммиченная волна не зовёт перепрогнать", () => {
    const req = (task, input = "") => ({ id: "r" + task, task, input, at: 1 });
    const doneOn = (fp) => {
        S.slotDone = { since: 0, slots: { [KEY]: { fp, at: 1 } } };
    };
    test("frozenAfterCommit: закоммичена, агент доложил ГОТОВО, код с коммита тот же, станция «Коммит» пройдена — да", () => {
        doneOn(FP);
        const t = tree({ stages: [{ id: "commit", done: true }] });
        S.snap = { trees: [t] };
        assert.match(frozenAfterCommit(KEY, FP), /волна закоммичена/);
        assert.equal(frozenAfterCommit(KEY, "другой"), "", "код сменился");
        for (const o of [{ dirtyTracked: 1 }, { dirtyUntracked: 1 }, { ahead: 0 }, { verdict: { merged: true } }, { stages: [{ id: "commit", done: false }] }]) {
            S.snap = { trees: [tree({ stages: [{ id: "commit", done: true }], ...o })] };
            assert.equal(frozenAfterCommit(KEY, FP), "", JSON.stringify(o));
        }
        S.snap = { trees: [] };
        assert.equal(frozenAfterCommit(KEY, FP), "", "ветки нет в снимке");
    });
    test("с задачей ворота держат только повтор уже проверенного на этом коде", () => {
        doneOn(FP);
        S.snap = { trees: [tree({ stages: [{ id: "commit", done: true }] })] };
        S.jobs = [];
        assert.equal(frozenAfterCommit(KEY, FP, "lint"), "", "на этом коде гард не гонялся (слили staging после коммита) — пропустить");
        assert.equal(frozenAfterCommit(KEY, FP, "*"), "", "ни одной проверки на этом коде — толчок нужен");
        S.jobs = [{ id: "j1", tree: KEY, task: "lint", status: "ok", fpStart: FP }];
        assert.match(frozenAfterCommit(KEY, FP, "lint"), /волна закоммичена/, "уже проверено на этом коде — держим");
        assert.match(frozenAfterCommit(KEY, FP, "*"), /волна закоммичена/);
        assert.equal(frozenAfterCommit(KEY, FP, "typecheck"), "", "другая задача на этом коде не гонялась");
        S.jobs = [{ id: "j2", tree: KEY, task: "lint", status: "ok", fpStart: "старый" }];
        assert.equal(frozenAfterCommit(KEY, FP, "lint"), "", "результат на старом коде не в счёт");
        S.jobs = [];
    });
    test("станция задачи не пройдена — заморозка не держит: поезд влива сам ни ревью, ни регресс, ни тесты волны не ставит", () => {
        doneOn(FP);
        const stages = [{ id: "commit", done: true }, { id: "tests", done: true }, { id: "review", done: false }, { id: "regress", done: false }];
        S.snap = { trees: [tree({ stages, regress: [{ task: "api-test", input: "a\\.spec\\.ts" }] })] };
        S.jobs = [{ id: "j1", tree: KEY, task: "api-test", input: "a\\.spec\\.ts", status: "ok", fpStart: FP }, { id: "j2", tree: KEY, task: "lint", status: "ok", fpStart: FP }];
        assert.equal(frozenAfterCommit(KEY, FP, "api-test", "a\\.spec\\.ts"), "", "регресс на нынешнем коде не засчитан — ставить");
        assert.equal(frozenAfterCommit(KEY, FP, "*", null, "regress"), "", "толчок по непройденному регрессу");
        assert.equal(frozenAfterCommit(KEY, FP, "review", null, "review"), "");
        assert.match(frozenAfterCommit(KEY, FP, "lint"), /волна закоммичена/, "станция гардов пройдена — повтор держится");
        S.jobs = [];
    });
    test("закоммичена — «Тесты» и «Сборка» остаются пройденными, в пояснении «проверит поезд влива»", () => {
        const t = tree(), auto = greenAuto();
        applyReqs(t, auto, [req("api-test", "wv-0000"), req("build")], "волна закоммичена, код с коммита не менялся");
        assert.ok(auto.tests);
        assert.ok(auto.build);
        assert.equal(t.verdict.tests, "green");
        assert.equal(t.verdict.build, "notneeded");
        assert.match(t.verdict.note, /^просили перепрогнать после коммита: API: тесты по шаблону wv-0000 — проверит поезд влива$/);
        assert.match(t.verdict.bnote, /^просили пересобрать после коммита: .* — проверит поезд влива$/);
        const st = stagesOf(t, auto, {});
        assert.ok(st.find((x) => x.id === "tests").done);
        assert.ok(st.find((x) => x.id === "build").done);
    });
    test("не закоммичена — «попросили»: отметка снята, станция ждёт прогона", () => {
        const t = tree({ ahead: 0, dirtyTracked: 3 }), auto = greenAuto();
        applyReqs(t, auto, [req("web-test", "wv-0000-a")], "");
        assert.equal(auto.tests, undefined);
        assert.equal(t.verdict.tests, "requested");
        assert.equal(t.verdict.note, "попросили перепрогнать: Витрина: тесты по фильтру wv-0000-a");
        const s = stagesOf(t, auto, {}).find((x) => x.id === "tests");
        assert.equal(s.done, false);
        assert.equal(s.hint, t.verdict.note);
    });
    test("просьбы про гарды станцию «Тесты» не держат; просьб нет — ничего не меняется", () => {
        const t = tree({ ahead: 0, dirtyTracked: 1 }), auto = greenAuto(), v = JSON.stringify(t.verdict);
        applyReqs(t, auto, [req("lint"), req("typecheck")], "");
        assert.equal(JSON.stringify(t.verdict), v);
        assert.deepEqual(auto, greenAuto());
        applyReqs(t, auto, [], "");
        assert.equal(JSON.stringify(t.verdict), v);
    });
    test("build — просьба пересобрать, а не перепрогнать", () => {
        const t = tree({ ahead: 0, dirtyTracked: 1 }), auto = greenAuto();
        applyReqs(t, auto, [req("build")], "");
        assert.equal(t.verdict.build, "requested");
        assert.equal(auto.build, undefined);
        assert.ok(auto.tests);
    });
});

describe("stagesOf — ручная отметка сильнее автоматической", () => {
    test("снято вручную: не пройдено, источник manual, в подсказке прежняя авто-отметка", () => {
        const st = stagesOf(tree(), greenAuto(), { regress: false }), r = st.find((x) => x.id === "regress");
        assert.equal(r.done, false);
        assert.equal(r.source, "manual");
        assert.equal(r.hint, "снято вручную (авто: соседи зелёные на текущем коде (красное staging не в счёт): API-тесты)");
    });
    test("отмечено вручную без авто; без отметок — «не пройдено · авто: как»; порядок станций — STATIONS", () => {
        const st = stagesOf(tree({ manualReviewStamp: "current" }), {}, { review: true, review_stamp: "current" });
        assert.deepEqual(st.map((x) => x.id), STATIONS.map((x) => x.id));
        const rv = st.find((x) => x.id === "review");
        assert.equal(rv.done, true);
        assert.equal(rv.source, "manual");
        assert.equal(rv.hint, "отмечено вручную");
        assert.match(st.find((x) => x.id === "site").hint, /^не пройдено · авто: только вручную/);
    });
    test("«Разведки» среди станций нет; открытый вопрос владельцу — «?» на «Плане» с текстом вопроса", () => {
        assert.equal(STATIONS.some((s) => s.id === "recon"), false);
        const st = stagesOf(tree({ ownerQ: "1. Какой срок держать?" }), { plan: "найден файл плана волны" }, {}), r = st.find((x) => x.id === "plan");
        assert.equal(r.q, true);
        assert.equal(r.done, true, "план есть — пройден");
        assert.equal(r.hint, "вопрос владельцу: 1. Какой срок держать?");
        assert.equal(st.filter((x) => x.q).length, 1, "вопрос — на одной станции");
    });
});

test("ветка влита, но после влива дописан коммит (впереди staging 1) — волна не «влитая»; без новых коммитов — влитая", async () => {
    const { mergeLanded } = await import("./stations.mjs");
    const m = { sha: "244c92493863d98263b28c8f55ae822b18df386e", ct: 1 };
    assert.equal(mergeLanded({ ahead: 1 }, m), false, "правка после влива");
    assert.equal(mergeLanded({ ahead: 0 }, m), true);
    assert.equal(mergeLanded({ ahead: 0 }, null), false);
});

test("STAGING_MERGE_RE: влив ветки в staging — да, подтягивание staging в ветку — нет (вливы с боковой линии staging)", async () => {
    const { STAGING_MERGE_RE } = await import("./stations.mjs");
    for (const s of ["merge: dev/wv-0010-orders-list — П1", "merge: dev/tr-web-c4 — поезд Т1#4: WV-0015", "merge: hotfix/login-redirect — PUT", "Merge branch 'dev/wv-0900-x' into staging"])
        assert.ok(STAGING_MERGE_RE.test(s), s);
    for (const s of [
        "merge: staging в dev/wv-0010-x",
        "merge: staging -> dev/wv-0010-x",
        "Merge branch 'staging' into dev/tr-web-guards",
        "merge: main -> staging (хотфикс)",
        "hotfix: staging -> main (сайт)",
        "release: staging -> main",
    ])
        assert.ok(!STAGING_MERGE_RE.test(s), s);
});

test("станции модулей: без модуля выката нет «На стенде», «В проде», «На сайте»; без приёмки — «Приёмки»; без ревью — «Ревью»", async () => {
    const M = await import("./modules.mjs");
    try {
        M.setModuleStates({ review: false, release: false, accept: false });
        const ids = stagesOf({}, {}, {}).map((x) => x.id);
        for (const id of ["review", "stand", "prod", "site", "accept"]) assert.ok(!ids.includes(id), id);
        for (const id of ["plan", "build", "guards", "tests", "regress", "commit", "staging"]) assert.ok(ids.includes(id), id);
        M.setModuleStates({ review: true, release: true, accept: true });
        assert.deepEqual(stagesOf({}, {}, {}).map((x) => x.id), STATIONS.map((x) => x.id));
    } finally { M.setModuleStates({ review: true, release: true, accept: true }) }
});

test("план волны: файл с номером волны, но не .md — не план; поиск один для слота, вагона и признака «план есть»", async () => {
    const { planExists, planFileOf, wagonPlanFile } = await import("./stations.mjs");
    const dir = path.join(TMP, "plan-slot"), waves = path.join(dir, ".claude", "plans", "waves");
    fs.mkdirSync(waves, { recursive: true });
    const t = { key: "wv9876-plan", path: dir, wave: "WV-9876" };
    fs.writeFileSync(path.join(waves, "WV-9876-notes.txt"), "черновик\n");
    assert.equal(planFileOf(t), null);
    assert.equal(wagonPlanFile(t, "WV-9876"), null);
    assert.equal(planExists(t), false, "заметка рядом с планом — не план");
    fs.writeFileSync(path.join(waves, "WV-9876-plan.md"), "# план\n");
    assert.equal(planFileOf(t), path.join(waves, "WV-9876-plan.md"));
    assert.equal(wagonPlanFile(t, "wv-9876"), path.join(waves, "WV-9876-plan.md"));
    assert.equal(planExists(t), true);
});

test("влив ветки в staging: точное имя ветки, у поезда — вагон дерева; префикс чужой ветки не совпадает", async () => {
    const { treeMerge, treeMerges, standFor, prodFor, stagingFor } = await import("./stations.mjs");
    const { branchOfMerge, trainMergeMessage } = await import("./train-rules.mjs");
    // Все темы merge-коммитов, которые пишет сама диспетчерская (pipeline.recipe, кнопка «влить всё», поезд проверки) и git.
    assert.equal(branchOfMerge("merge: dev/wv-0001-a"), "dev/wv-0001-a");
    assert.equal(branchOfMerge("merge: dev/wv-0010-orders-list — П1"), "dev/wv-0010-orders-list");
    assert.equal(branchOfMerge(trainMergeMessage("dev/tr-web", "Т1", 4, ["WV-0015", "WV-0016"])), "dev/tr-web");
    assert.equal(branchOfMerge("Merge branch 'dev/wv-0900-x' into staging"), "dev/wv-0900-x");
    assert.equal(branchOfMerge("train: dev/wv-0002-b"), "dev/wv-0002-b");
    assert.equal(branchOfMerge("release: staging -> main"), "");
    const at = (subject, ct) => ({ sha: String(ct).padStart(40, "0"), ct, subject });
    const merges = [
        at("merge: dev/wv-0001-ab", 5),
        at(trainMergeMessage("dev/tr-x", "Т1", 2, ["WV-0002"]), 4),
        at(trainMergeMessage("dev/tr-x", "Т1", 1, ["WV-0001"]), 3),
        at("merge: dev/tr-xy", 2),
    ];
    assert.equal(treeMerge({ branch: "dev/wv-0001-a" }, merges), null, "dev/wv-0001-a внутри dev/wv-0001-ab — не влив");
    assert.equal(treeMerge({ branch: "dev/wv-0001-ab" }, merges).ct, 5);
    assert.equal(treeMerge({ branch: "dev/tr-x", train: true, wagon: "WV-0001" }, merges).ct, 3, "у поезда — влив своего вагона");
    assert.equal(treeMerge({ branch: "dev/tr-x", train: true, wagon: "WV-0003" }, merges), null, "вагон ещё не влит");
    assert.equal(treeMerge({ branch: "staging" }, [at("merge: staging", 1)]), null);
    assert.deepEqual(treeMerges({ branch: "dev/tr-x" }, merges).map((x) => x.ct), [4, 3], "dev/tr-xy — другая ветка");
    // Станции «В staging», «На стенде», «В проде» берут тот же влив (чек-листов стенда в тесте нет — загрузку заменяет {}).
    S.checklists ||= {};
    const lone = { key: "wv0001-a", branch: "dev/wv-0001-a", ahead: 1, dirtyTracked: 0 }, tail = [at("merge: dev/wv-0001-ab", 5)];
    assert.match((await stagingFor(lone, tail)).blocks[0].text, /ещё не влита/);
    assert.deepEqual((await standFor(lone, tail)).blocks.find((b) => b.kind === "kv").items[1], ["слияние ветки в staging", "нет"]);
    assert.deepEqual((await prodFor(lone, tail)).blocks[0].items[0], ["ветка в main", "не влита даже в staging"]);
    const wagon3 = { key: "tr-x", branch: "dev/tr-x", train: true, wagon: "WV-0003", ahead: 0, dirtyTracked: 0 };
    assert.deepEqual((await standFor(wagon3, merges)).blocks.find((b) => b.kind === "kv").items[1], ["слияние ветки в staging", "нет"]);
});

test("толчок автопоезда: у станции без названия в причине — её id, а не undefined", async () => {
    const { kickWhy } = await import("./autochain.mjs");
    assert.equal(kickWhy("проверка простоя", { id: "regress" }), "проверка простоя: поезд стоял на «regress»");
    assert.equal(kickWhy("проверка простоя", { id: "commit", label: "Коммит" }), "проверка простоя: поезд стоял на «Коммит»");
});

describe("сканеры станций «Секреты», «Тексты», «Миграции»", () => {
    test("секреты: ключи и токены в добавленных строках ловятся, в удалённых — нет", () => {
        assert.deepEqual(scanSecrets("+const key = 'AKIAABCDEFGHIJKLMNOP'"), ["AKIAABCDEFGH…"]); // publish-check: allow — учебный ключ
        assert.deepEqual(scanSecrets("+password: 'hunter2hunter2'"), ["password: 'h…"]);
        assert.deepEqual(
            scanSecrets("-const old = 'AKIAABCDEFGHIJKLMNOP'"), [], "удалённый секрет уже не в коде"); // publish-check: allow — учебный ключ
        assert.deepEqual(scanSecrets("+const x = 1"), []);
    });

    test("вычитка: запретные слова, коды джоб и TODO в добавленных строках", () => {
        assert.deepEqual(scanReadability("+Черновик"), []);
        assert.deepEqual(scanReadability("+Черновик", ["чернов"]), ["запретное слово"]);
        assert.deepEqual(scanReadability("+см. OWN-03"), ["код джобы"]);
        assert.deepEqual(scanReadability("+TODO: дописать"), ["TODO"]);
        assert.deepEqual(scanReadability("+нормальный текст"), []);
    });

    test("миграции: SQL без отката — находка, с down — обратимы", () => {
        assert.deepEqual(migrationRollback("+ ALTER TABLE users ADD COLUMN x int;"), { touched: true, ok: false });
        assert.deepEqual(migrationRollback("diff --git a/db/migrations/003.sql b/db/migrations/003.sql\n+-- down: drop column x"), { touched: true, ok: true });
        assert.deepEqual(migrationRollback("diff --git a/app.ts b/app.ts\n+const x = 1"), { touched: false, ok: true });
    });
});

describe("станции, которых правка не касается, в путь не выводятся (владелец 05.12.2026)", () => {
    test("каждая авто-отметка «проверять нечего» убирает станцию из stagesOf", () => {
        const auto = {
            build: notRequired("сборка не нужна: правка не касается областей со сборкой"),
            guards: notRequired("продуктовый код не тронут — гарды не нужны (их проверит поезд влива)"),
            tests: notRequired("у вагона WV-0002 нет своих тестов — станция не нужна (гарды — своя станция)"),
            review: notRequired("быстрый путь: правка только спек и документов — ревью не нужно"),
            regress: notRequired("тронутые пути не задевают соседей"),
            secrets: notRequired("секретов в правке нет"),
            copy: notRequired("читательских текстов не касались"),
            a11y: notRequired("экранов не касались — доступность не проверяется"),
            perf: notRequired("бандл и страницы не трогались"),
            migrations: notRequired("миграций и SQL нет"),
            rollback: notRequired("решается перед выкатом в прод"),
        };
        const ids = stagesOf(tree(), auto, {}).map((x) => x.id);
        for (const id of Object.keys(auto))
            assert.ok(!ids.includes(id), id + " не участвует в правке — не должен выводиться");
        assert.ok(ids.includes("impl") && ids.includes("commit") && ids.includes("staging"), "путь самой работы остался");
    });
    test("ручная отметка владельца возвращает станцию в путь", () => {
        const st = stagesOf(tree(), { migrations: notRequired("миграций и SQL нет") }, { migrations: true });
        assert.ok(st.some((x) => x.id === "migrations"), "отметил вручную — станция видна");
    });
    test("«сборка не нужна» и быстрый путь по спекам: станции нет, но станции самой работы на месте", () => {
        const st = stagesOf(tree(), { build: notRequired("быстрый путь: правка только спек — сборка не нужна"),
            review: notRequired("быстрый путь: правка только спек и документов — ревью не нужно") }, {});
        assert.deepEqual(st.map((x) => x.id).filter((id) => ["build", "review"].includes(id)), []);
        assert.ok(st.some((x) => x.id === "tests"), "тесты остаются, пока спека не сказала иначе");
    });
});

test("неприменимость не выводится, но сохраняется для допуска; текст не управляет результатом", () => {
    const hint = "совершенно другой текст", auto = { regress: notRequired(hint), tests: "быстрый путь: обычная подсказка" };
    const all = deriveStationResults(tree(), auto, {});
    assert.equal(all.find(s => s.id === "regress").outcome, "not_required");
    assert.equal(all.find(s => s.id === "regress").hint, hint);
    assert.equal(all.find(s => s.id === "tests").outcome, "passed");
    assert.equal(all.find(s => s.id === "build").outcome, "pending");
    assert.equal(all.find(s => s.id === "review").outcome, "pending");
    const marked = deriveStationResults(tree({ manualReviewStamp: "current" }), auto, { review: true, review_stamp: "current", tests: false });
    assert.equal(marked.find(s => s.id === "review").outcome, "overridden");
    assert.equal(marked.find(s => s.id === "tests").outcome, "failed");
});

test("оптимистичный влив не красит проверки зелёным для нового файла", () => {
    const t = tree({ dirtyUntracked: 1, verdict: { tests: "stale" } });
    t.stationResults = deriveStationResults(t, {}, {});
    t.stages = t.stationResults.filter(s => !s.optional);
    const merged = markMergedTree(t);
    assert.equal(merged.verdict.tests, "stale");
    assert.equal(merged.stationResults.find(s => s.id === "tests").outcome, "pending");
});

test("ручной вердикт не переносится с прошлой версии диффа или старого формата", () => {
    const outcome = (stamp) => deriveStationResults(tree({ manualReviewStamp: "current" }), {}, {
        review: true, review_stamp: stamp,
    }).find(x => x.id === "review").outcome;
    assert.equal(outcome("current"), "overridden");
    assert.equal(outcome("previous"), "pending");
    assert.equal(outcome(undefined), "pending");
});

test("штамп ручного ревью меняется при смене базы; грязное дерево не принимается", async () => {
    const { manualReviewStamp } = await import("./stations.mjs");
    let dirty = false, base = "b".repeat(40);
    const run = async (_, args) => ({ ok: true, out: args[0] === "status" ? (dirty ? " M tracked" : "")
        : args[1] === "HEAD" ? "a".repeat(40) : base });
    const original = await manualReviewStamp("fixture", run);
    assert.ok(original);
    base = "c".repeat(40);
    assert.notEqual(await manualReviewStamp("fixture", run), original);
    dirty = true;
    assert.equal(await manualReviewStamp("fixture", run), "");
});

test("ручные отметки проверок актуальны только для записанного отпечатка", () => {
    for (const id of ["build", "tests", "guards", "regress"]) {
        const state = (fp, value) => deriveStationResults(tree(), {}, { [id]: value, [id + "_fp"]: fp })
            .find((s) => s.id === id);
        assert.equal(state(FP, true).outcome, "overridden");
        assert.equal(state("previous", true).outcome, "pending");
        assert.equal(state(undefined, true).outcome, "pending");
        assert.equal(state(undefined, false).outcome, "failed");
    }
});

test("строгое ревью: даже свежая ручная отметка не заменяет недостающий отчёт до влива", () => {
    const t = tree({ manualReviewStamp: "current", reviewProofIssue: "Нет полного отчёта" });
    const mk = { review: true, review_stamp: "current" };
    const review = (landed) => deriveStationResults(t, greenAuto(), mk, landed).find(x => x.id === "review");
    assert.equal(review(false).outcome, "failed");
    assert.equal(review(false).done, false);
    assert.match(review(false).hint, /Нет полного отчёта/);
    assert.equal(review(true).done, true);
});

test("для строгого ревью доступен повтор без ручного зачёта", async () => {
    const { stationInfo } = await import("./stations.mjs");
    const t = { key:"proof", reviewProofIssue:"12/12", review:{jobId:"j2",fresh:false,verdict:"ВОПРОСЫ"} };
    const r = await stationInfo(t,"review");
    assert.equal(r.reviewStamp,undefined);
    assert.equal(r.actions[0].id,"run-review");
    assert.match(r.blocks[1].title,/j2/);
    t.review.fresh = true;
    assert.ok(!(await stationInfo(t,"review")).actions.some(a => a.id === "run-review"));
});

test("пульт показывает регресс до платного ревью, в том числе в строгом режиме",()=>{
    const order=STATIONS.map(s=>s.id)
    assert.ok(order.indexOf("build")<order.indexOf("tests"))
    assert.ok(order.indexOf("tests")<order.indexOf("regress"))
    assert.ok(order.indexOf("regress")<order.indexOf("review"))
    assert.ok(order.indexOf("review")<order.indexOf("commit"))
})
test("постоянный отказ до вызова модели не зацикливает автопоезд на том же снимке",async()=>{
    const {preflightSession,preflightBlock}=await import("./review-scope.mjs")
    const {untriedSteps}=await import("./idle.mjs")
    const {automaticHold}=await import("./autochain.mjs")
    const t={fp:"v1",reviewDocs:"d",reviewScope:"p"}
    const j={status:"fail",fpStart:"v1",fpEnd:"v1",reviewDocs:"d",preflightScope:"p",preflightSession,
        summary:"✗ В правках найдены заглушки или возможные секреты — demo.ts:4"}
    const reason=preflightBlock(j,t)
    assert.match(reason,/demo.ts:4/)
    const blocked={...t,review:{jobId:"j7",preflightBlock:reason}}
    assert.equal(automaticHold(blocked),reason)
    assert.deepEqual(untriedSteps(blocked,["review"],new Set()),[])
    for(const delta of [{fp:"v2"},{reviewDocs:"d2"},{reviewScope:"p2"}])
        assert.equal(preflightBlock(j,{...t,...delta}),"")
    for(const delta of [{preflightSession:"old"},{reviewInvoked:true},{summary:"✗ Сетевой сбой"},{fpStart:"old"}])
        assert.equal(preflightBlock({...j,...delta},t),"")
    assert.match(preflightBlock({...j,summary:"✗ За границами волны: lib.ts"},t),/lib.ts/)
})

test("после правки красный гард устарел, текущий либо неизвестный снимок остаётся красным",async()=>{
    const {guardStatus}=await import("./stations.mjs")
    const j={status:"fail",fpStart:"old",fpEnd:"old"}
    assert.equal(guardStatus(j,tree()),"stale")
    assert.equal(guardStatus({...j,fpStart:null},tree()),"stale")
    assert.equal(guardStatus({...j,fpEnd:FP},tree()),"stale")
    assert.equal(guardStatus(j,tree({fp:"old"})),"fail")
    assert.equal(guardStatus({status:"fail"},tree()),"fail")
    assert.equal(guardStatus(undefined,tree()),"none")
})
