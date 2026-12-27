// Вид ветки для страницы (view.mjs): станции, «Дальше», группа, готовность к staging — на демо-проекте
// (гарды — задачи lint и typecheck, тесты — api-test и web-test).
import { describe, test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-view-"));
process.env.DASH_DATA = TMP;
process.env.DASH_DRY = "1";
const { S } = await import("./state.mjs");
// весь конвейер станций: модули ревью, выката и приёмки включены (в демо-конфиге выкат и приёмка выключены)
(await import("./modules.mjs")).setModuleStates({ review: true, release: true, accept: true });
const { stagesOf, notRequired } = await import("./stations.mjs");
const { farOf, nextStep, readyStg, reviewOwed, slotGroup, stagesView } = await import("./view.mjs");
const { settings: dashSettings } = await import("./config.mjs");
const relayMod = await import("./relay.mjs");
after(async () => {
    const st = await import("./store.mjs");
    await st.settled(); st.flushSync(); await st.settled();
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const FP = "08f5cdfc403bd6da", KEY = "wv0000-sample";
const CHECK_AUTO = { ...Object.fromEntries(["secrets", "copy", "a11y", "perf", "migrations", "rollback"].map(id => [id, notRequired("в тесте не применимо")])),

    build: "сборка зелёная на текущем коде: apps/web",
    guards: "гарды зелёные",
    tests: "зелёные на текущем коде",
    review: "независимый ревьюер «ЗА»",
    regress: "соседи зелёные на текущем коде: Витрина",
};

const tree = (o = {}) => ({
    key: KEY,
    kind: "slot",
    tag: "П0",
    branch: "dev/wv-0000-sample",
    exists: true,
    readOnly: false,
    ahead: 1,
    behind: 0,
    dirtyTracked: 0,
    dirtyUntracked: 0,
    hasCode: true,
    fp: FP,
    deps: [],
    conflict: [],
    regress: [],
    verdict: {
        tests: "green",
        build: "notneeded",
        note: "",
        bnote: "",
        guards: "green",
        gnote: "",
        regress: "notneeded",
        rnote: "",
    },
    review: { verdict: "ЗА", fresh: true, jobId: "j1766", reported: true },
    ...o,
});

const AUTO = { committed: { plan: "найден файл плана волны", impl: "коммитов впереди staging: 1", ...CHECK_AUTO, commit: "коммитов впереди staging: 1, дерево чистое" } };
AUTO.merged = { ...AUTO.committed, impl: "код влит в staging", commit: "влито в staging", staging: "влито: 2cb6848a05" };
AUTO.stand = { ...AUTO.merged, stand: "стенд выкачен запуском j1700" };

const view = (t, auto, mk = {}, ag = null) => {
    t.stages = stagesOf(t, auto, mk);
    const st = stagesView(t, ag), far = farOf(st, t, ag);
    return { st, far, cur: st[far + 1] && st[far + 1].id, next: nextStep(t, st, ag, far) };
};

const ctx = (o = {}) => ({ inbox: [], reqs: [], ...o });
let seq = 2000;
const job = (o = {}) => ({ id: "j" + seq++, tree: KEY, task: "lint", label: "Линтер", input: "", status: "ok", fpStart: FP, fpEnd: FP, queuedAt: seq, ...o });

beforeEach(() => {
    S.jobs = [];
    S.snap = { trees: [], orderHints: [] };
    S.train = null;
    S.specHist = {};
});

describe("пустая ветка (нет ни коммитов, ни правок)", () => {
    test("«Дальше» — ждём код агента; к влива не готова; группа «ждёт»", () => {
        const t = tree({ ahead: 0, hasCode: false, review: null }), v = view(t, { plan: "найден файл плана волны" });
        assert.equal(v.cur, "impl");
        assert.deepEqual(v.next, { kind: "info", text: "Кода ещё нет, агент не работает: ждёт сообщения" });
        assert.equal(readyStg(t, v.st), false);
        assert.equal(slotGroup(t, null, v.next, ctx()), "idle");
    });
    test("«кода нет» не врёт: агент пишет / агент остановлен / ход оборвался / вагон не выдан", () => {
        const t = tree({ ahead: 0, hasCode: false, review: null }), auto = { plan: "найден файл плана волны" };
        assert.match(view(t, auto, {}, { running: true, busy: true, pending: 1 }).next.text, /ждёт вашего разрешения/);
        assert.match(view(t, auto, {}, { running: true, busy: true }).next.text, /Агент пишет код/);
        assert.match(view(t, auto, {}, { running: false, dead: true }).next.text, /агент остановлен/);
        assert.match(view(t, auto, {}, { running: true, busy: false, last: { ok: false, why: "ECONNRESET" } }).next.text, /оборвался ход \(ECONNRESET\)/);
        const tr = tree({ ahead: 0, hasCode: false, review: null, train: true, wagon: "WV-1222", issued: "", wagonsView: [{ wave: "WV-1222", state: "wait", waitFor: ["WV-1212@Т2"] }] });
        assert.match(view(tr, auto, {}, { running: true, busy: false }).next.text, /ждёт WV-1212@Т2 в staging/);
        assert.match(view({ ...tr, wagons: tr.wagonsView, wagonsView: undefined }, auto, {}, {}).next.text, /ждёт WV-1212@Т2 в staging/);
    });
    test("папки слота ещё нет — «нужен ты», а пока идёт подготовка — «работает»", () => {
        const t = tree({ exists: false });
        assert.equal(slotGroup(t, null, null, ctx()), "need");
        S.jobs = [job({ task: "slot-up", status: "running" })];
        assert.equal(slotGroup(t, null, null, ctx()), "work");
    });
});

describe("закоммичена, проверки зелёные, не влита (П12)", () => {
    test("слияние на staging видно на карточке своего поезда и исключает повтор",()=>{
        const t=tree();
        S.jobs=[job({id:"j88",tree:"orchestrator-staging",slot:KEY,task:"merge",status:"running"})];
        const v=view(t,AUTO.committed);
        assert.equal(v.next.text,"Идёт влив в staging · j88");
        assert.equal(readyStg(t,v.st),false);
        assert.equal(slotGroup(t,null,v.next,ctx()),"work");
        assert.equal(view(tree({key:"other"}),AUTO.committed).next.act,"merge");
    });
    test("«Можно вливать в staging», готова к staging, группа «нужен ты»", () => {
        const t = tree(), v = view(t, AUTO.committed);
        assert.equal(v.cur, "staging");
        assert.deepEqual(v.next, { kind: "go", text: "Можно вливать в staging", act: "merge" });
        assert.equal(readyStg(t, v.st), true);
        assert.equal(readyStg({ ...t, behind: 1 }, v.st), false);
        assert.equal(slotGroup(t, null, v.next, ctx()), "need");
    });
    test("при отставании влив проверяется в копии, отказ и повтор относятся к одной паре коммитов",()=>{
        const t=tree({behind:2,staleRisk:[],last:{sha:"a".repeat(8)}});
        S.snap.pl={staging:"b".repeat(8)};
        const v=view(t,AUTO.committed);
        assert.equal(v.next.act,"merge");
        assert.match(v.next.text,/отдельной копии/);
        assert.ok(readyStg(t,v.st));
        const overlap={...t,staleRisk:["a.ts"]};
        assert.equal(view(overlap,AUTO.committed).next.act,"slotsync");
        assert.equal(readyStg(overlap,v.st),false);
        const mergeCandidate={branch:t.branch,source:"a".repeat(40),base:"b".repeat(40),status:"checking",checks:[{task:"lint",status:"failed"}]};
        S.jobs=[job({id:"j99",task:"merge",tree:"orchestrator-staging",slot:KEY,mergeCandidate,status:"running"})];
        assert.match(view(t,AUTO.committed).next.text,/Проверяем совместимость/);
        mergeCandidate.status="failed";
        S.jobs[0].status="fail";
        const retry=view(t,AUTO.committed);
        assert.equal(readyStg(t,retry.st),false);
        assert.equal(retry.next.jobId,"j99");
        assert.equal(retry.next.act,"merge");
        assert.match(retry.next.text,/Линтер/);
        S.snap.pl.staging="c".repeat(8);
        assert.ok(readyStg(t,v.st));
        assert.equal(view(t,AUTO.committed).next.jobId,undefined);
    });
    test("не готова: незакоммиченные правки, зависимость не влита, слот разведки, нет коммитов", () => {
        const st = view(tree(), AUTO.committed).st;
        assert.equal(readyStg(tree({ dirtyTracked: 2 }), st), false);
        assert.equal(readyStg(tree({ deps: [{ tag: "П3", merged: false }] }), st), false);
        assert.equal(readyStg(tree({ readOnly: true }), st), false);
        assert.equal(readyStg(tree({ ahead: 0 }), st), false);
        assert.equal(readyStg(null, st), false);
    });
    test("поезд: станции зелёные, доклада «ГОТОВО» нет — кнопка «Влить» не горит и влив откажет", () => {
        const prev = dashSettings.selfCommit;
        dashSettings.selfCommit = "station";
        try {
            const t = tree({ train: true, wagon: "WV-1219" }), v = view(t, AUTO.committed);
            assert.equal(v.cur, "staging");
            assert.match(v.next.text, /не доложил «ГОТОВО»/);
            assert.equal(v.next.act, undefined, "кнопки влива нет — обещать нечего");
            assert.equal(readyStg(t, v.st), false, "«готова к staging» без доклада не горит");
            // доклад на этом же коде — вагон закончен, вливать можно (как и решает проверка влива)
            S.slotDone = { since: 0, slots: { [KEY]: { fp: FP, at: Date.now() } } };
            const v2 = view(tree({ train: true, wagon: "WV-1219" }), AUTO.committed);
            assert.equal(readyStg(tree({ train: true, wagon: "WV-1219" }), v2.st), true);
        }
        finally {
            dashSettings.selfCommit = prev;
            S.slotDone = { since: 0, slots: {} };
        }
    });
    test("зависимость не влита — «Вливать после П3», без кнопки", () => {
        const t = tree({ deps: [{ tag: "П3", merged: false }] }), v = view(t, AUTO.committed);
        assert.equal(v.next.kind, "warn");
        assert.match(v.next.text, /^Вливать после П3: /);
        assert.equal(v.next.act, undefined);
    });
    test("в поезде влива — «в поезде»; идут её прогоны — «Идут или ждут запуски», группа «работает»", () => {
        const t = tree(), v = view(t, AUTO.committed);
        S.train = { status: "run", keys: [KEY] };
        assert.equal(slotGroup(t, null, v.next, ctx()), "train");
        S.train = null;
        S.jobs = [job({ status: "queued" })];
        assert.deepEqual(nextStep(t, v.st, null, v.far), { kind: "info", text: "Идут или ждут запуски этого слота" });
        assert.equal(slotGroup(t, null, v.next, ctx()), "work");
    });
});

describe("влита в staging (П5) и на стенде (П10)", () => {
    const merged = (o = {}) =>
        tree({
            ahead: 0,
            hasCode: false,
            conflict: undefined,
            verdict: {
                tests: "green",
                build: "notneeded",
                guards: "green",
                regress: "notneeded",
                note: "",
                bnote: "",
                gnote: "",
                rnote: "",
                merged: true,
            },
            ...o,
        });
    test("влита: «Выкатить staging на стенд», группа «влито», к staging не готова", () => {
        const t = merged(), v = view(t, AUTO.merged);
        assert.equal(v.cur, "stand");
        assert.deepEqual(v.next, { kind: "go", stand: true, text: "Выкатить staging на стенд и принять", act: "stand" });
        assert.equal(readyStg(t, v.st), false);
        assert.equal(slotGroup(t, null, v.next, ctx()), "merged");
    });
    test("влитая ветка без своего кода — не «Кода ещё нет» (проверки засчитаны до влива)", () => {
        const v = view(merged(), AUTO.merged);
        assert.notEqual(v.next.text, "Кода ещё нет: агент пишет — ждём его отчёт");
    });
    test("на стенде: «Принять на стенде»", () => {
        const v = view(merged(), AUTO.stand);
        assert.equal(v.cur, "accept");
        assert.deepEqual(v.next, { kind: "go", text: "Принять на стенде: чек-лист в панели «Приёмка»", act: "accept" });
    });
    test("агент пишет код во влитой ветке — станции не сбрасываются", () => {
        const t = merged();
        t.stages = stagesOf(t, AUTO.merged, {});
        assert.equal(stagesView(t, { coding: true }), t.stages);
    });
    test("влита, но после влива доделка (П2: впереди 2 коммита, тесты на другом коде) — «Прогнать тесты» с пояснением", () => {
        const note = "зелёные тесты шли на другом коде: файлы менялись после прогона. Прогоните заново.";
        const t = tree({
                ahead: 2,
                verdict: {
                    tests: "stale",
                    build: "ok",
                    note,
                    bnote: "",
                    guards: "green",
                    gnote: "",
                    regress: "green",
                    rnote: "",
                },
            }),
            a = {
                ...AUTO.merged,
                impl: "коммитов впереди staging: 2",
                commit: "коммитов впереди staging: 2, дерево чистое",
            };
        delete a.tests;
        const v = view(t, a);
        assert.equal(v.cur, "tests");
        assert.deepEqual(v.next, { kind: "go", text: note, act: "tests" });
        assert.equal(readyStg(t, v.st), false);
    });
});

describe("ревью «ВОПРОСЫ»", () => {
    const noReview = () => {
        const a = { ...AUTO.committed };
        delete a.review;
        return a;
    };
    test("при смене базы показываем причину и действие вместо ссылки на журнал",()=>{
        const t=tree({review:{verdict:null,fresh:false,jobId:"j2",previousBaseApproval:"j1"}});
        const next=view(t,noReview()).next;
        assert.match(next.text,/j1.*база staging/);
        assert.equal(next.act,"review");
    });
    test("отказ до вызова модели показывает файл вне границ волны", () => {
        const t = tree({ review: { verdict: null, fresh: false, jobId: "j967" } });
        S.jobs = [job({ id: "j967", task: "review", status: "fail", summary: "✗ За границами волны: lock.yaml" })];
        assert.match(view(t, noReview()).next.text, /За границами волны: lock.yaml/);
        S.jobs = [];
        assert.match(view(t, noReview()).next.text, /Проверьте журнал/);
    });
    test("замечания не отданы агенту — reviewOwed, «bad»: повторять ревью незачем", () => {
        const t = tree({ review: { verdict: "ВОПРОСЫ", fresh: true, jobId: "j967", reported: false } }), v = view(t, noReview());
        assert.equal(reviewOwed(t), true);
        assert.equal(v.cur, "review");
        assert.equal(v.next.kind, "bad");
        assert.equal(v.next.act, "review");
        assert.match(v.next.text, /^Ревьюер: ВОПРОСЫ\. Замечания ещё НЕ отданы агенту волны/);
        assert.equal(slotGroup(t, null, v.next, ctx()), "need");
    });
    test("замечания у агента — ждём правку («info»), не долг", () => {
        const t = tree({ review: { verdict: "ВОПРОСЫ", fresh: true, jobId: "j967", reported: true } }), v = view(t, noReview());
        assert.equal(reviewOwed(t), false);
        assert.equal(v.next.kind, "info");
        assert.match(v.next.text, /Замечания у агента — ждём правку/);
        assert.equal(slotGroup(t, null, v.next, ctx()), "idle");
    });
    test("смену задания без правки кода не выдаём за повод повторить ревью",()=>{
        const t=tree({review:{verdict:"ВОПРОСЫ",fresh:false,feedbackBase:"base",jobId:"j967",reported:true}})
        const v=view(t,noReview())
        assert.match(v.next.text,/Задание изменилось.*Код прежний.*j967/)
        assert.equal(v.next.act,undefined)
    })
    test("при нехватке прав видна причина текущего отказа, старый отказ не мешает",()=>{
        const t=tree({review:{verdict:"ВОПРОСЫ",fresh:true,jobId:"j967",reported:false}})
        const ag={reviewBlock:{jobs:["j967"],reason:"Недоступен исходник a.ts:1"}}
        const v=view(t,noReview(),{},ag)
        assert.equal(v.next.text,ag.reviewBlock.reason)
        assert.equal(v.next.act,undefined)
        ag.reviewBlock.jobs=["j123"]
        assert.equal(view(t,noReview(),{},ag).next.act,"review")
    })
    test("код менялся после ревью — «повторить»; вердикт не свежий — не долг", () => {
        const t = tree({ review: { verdict: "ВОПРОСЫ", fresh: false, jobId: "j967", reported: false } }), v = view(t, noReview());
        assert.equal(reviewOwed(t), false);
        assert.deepEqual(v.next, { kind: "go", text: "Код менялся после ревью — повторить", act: "review" });
    });
    test("reviewOwed: «ЗА», без вердикта, без ревью и reported не задан — не долг", () => {
        assert.equal(reviewOwed(tree({ review: { verdict: "ЗА", fresh: true, reported: false } })), false);
        assert.equal(reviewOwed(tree({ review: { verdict: null, fresh: true, reported: false } })), false);
        assert.equal(reviewOwed(tree({ review: null })), false);
        assert.equal(reviewOwed(tree({ review: { verdict: "ВОПРОСЫ", fresh: true } })), false);
    });
});

describe("регресс снят вручную", () => {
    test("станция стоит на «Регрессе», «Дальше» — прогнать соседей, к staging не готова", () => {
        const t = tree({ regress: [{ task: "web-test", input: "", label: "Витрина: тесты по фильтру" }] }), v = view(t, AUTO.committed, { regress: false });
        const r = v.st.find((x) => x.id === "regress");
        assert.equal(r.done, false);
        assert.equal(r.source, "manual");
        assert.equal(v.cur, "regress");
        assert.deepEqual(v.next, { kind: "go", text: "Прогнать регресс: соседи по тронутым путям — Витрина: тесты по фильтру", act: "regress" });
        assert.equal(readyStg(t, v.st), false);
    });
    test("если бы дошло до «В staging» — «Вливать рано», мягкий влив (не сборка и не тесты)", () => {
        const t = tree(), st = stagesOf(t, AUTO.committed, { regress: false }), far = st.findIndex((x) => x.id === "staging") - 1;
        const n = nextStep(t, st, null, far);
        assert.equal(n.kind, "warn");
        assert.equal(n.act, "regress");
        assert.equal(n.mergeSoft, true);
        assert.match(n.text, /не пройдено «Регресс»/);
        const st2 = stagesOf(t, AUTO.committed, { tests: false });
        assert.equal(nextStep(t, st2, null, far).mergeSoft, false);
    });
    test("агент пишет код — ручное «снято» остаётся, авто-отметки от «Кода» до «Коммита» ждут конца хода", () => {
        const t = tree();
        t.stages = stagesOf({ ...t, manualReviewStamp: "current" }, AUTO.committed, { regress: false, review: true, review_stamp: "current" });
        const st = stagesView(t, { coding: true }), by = (id) => st.find((x) => x.id === id);
        assert.equal(by("impl").done, false);
        assert.equal(by("impl").hint, "агент сейчас пишет код");
        for (const id of ["build", "tests", "guards", "commit"])
            assert.equal(by(id).done, false, id);
        assert.equal(by("review").done, true, "ручная отметка не трогается");
        assert.equal(by("regress").source, "manual");
        assert.equal(by("plan").done, true, "до «Кода» — как было");
        assert.equal(farOf(st, t, { coding: true }), st.findIndex((x) => x.id === "impl") - 1);
        assert.equal(nextStep(t, st, { coding: true }, farOf(st, t, { coding: true })).text, "Агент пишет код — сборку и тесты автопоезд запустит сам, когда он допишет");
        assert.equal(stagesView(t, { coding: false }), t.stages);
        assert.equal(stagesView(t, null), t.stages);
    });
});

describe("упавший прогон и «нужен ты»", () => {
    test("красный гард без совета по слоту — «Упал …», act advice, группа «нужен ты»", () => {
        const t = tree(), v0 = view(t, AUTO.committed), j = job({ status: "fail", summary: "✗ lint: причина" });
        S.jobs = [j];
        const n = nextStep(t, v0.st, null, v0.far);
        assert.equal(n.kind, "bad");
        assert.equal(n.act, "advice");
        assert.equal(n.jobId, j.id);
        assert.match(n.text, /^Упал «Линтер»\. /);
        assert.equal(slotGroup(t, null, n, ctx()), "need");
    });
    test("поезд, чей код целиком в staging, — старое падение не висит «Упал …» (сверху «Сборка» у влитого Т1)", () => {
        const t = tree({ train: true, ahead: 0, aheadLanded: 7, buildNeeded: true, fp: "new", verdict: { merged: true } });
        S.snap = { trees: [t], orderHints: [] };
        const v0 = view(t, AUTO.committed), j = job({ task: "api-test", label: "API: тесты по шаблону", status: "fail", fpEnd: "old" });
        S.jobs = [j];
        const { failAdvice } = relayMod;
        assert.equal(failAdvice(j).act, "obsolete");
        assert.ok(!/^Упал/.test(nextStep(t, v0.st, null, v0.far).text || ""));
        t.ahead = 1;
        assert.notEqual(failAdvice(j).act, "obsolete", "следующий вагон в работе — падение снова значит");
    });
    test("красный поезда влива — унаследованный: «Дальше» по станции, а не «Упал»", () => {
        const t = tree(), v0 = view(t, AUTO.committed);
        S.jobs = [job({ status: "fail", train: true })];
        assert.equal(nextStep(t, v0.st, null, v0.far).act, "merge");
    });
    test("автор отрабатывает ревью и поезд проверяется при старом итоге прогонов", () => {
        const t = tree(), agent = {busy:true,fixingReview:true};
        const inbox = [{tree:KEY,kind:"result"}];
        const n = nextStep(t,[],agent,-1);
        assert.match(n.text,/Автор разбирает замечания/);
        assert.equal(slotGroup(t,agent,n,ctx({inbox})), "work");
        assert.equal(slotGroup(t,{...agent,pending:1},n,ctx({inbox})), "need");
        assert.equal(slotGroup(t,agent,n,ctx({inbox:[...inbox,{tree:KEY,kind:"ownerq"}]})), "need");
        S.jobs = [job({status:"running",task:"review"})];
        assert.equal(slotGroup(t,null,n,ctx({inbox})), "work");
    });
    test("«нужен ты»: просьба агента, вопрос владельцу, открытая просьба прогона, порядок вливов", () => {
        const t = tree(), info = { kind: "info", text: "x" };
        assert.equal(slotGroup(t, { pending: 1 }, info, ctx()), "need");
        for (const kind of ["relay", "verify", "result", "slotstart", "ownerq"])
            assert.equal(slotGroup(t, null, info, ctx({ inbox: [{ tree: KEY, kind }] })), "need", kind);
        assert.equal(slotGroup(t, null, info, ctx({ inbox: [{ tree: "другой", kind: "relay" }] })), "idle");
        assert.equal(slotGroup(t, null, info, ctx({ reqs: [{ tree: KEY, items: [{ status: "todo" }] }] })), "need");
        assert.equal(slotGroup(t, null, info, ctx({ reqs: [{ tree: KEY, items: [{ status: "ok" }, { status: "run" }] }] })), "idle");
        S.snap.orderHints = [{ a: "другой", b: KEY }];
        assert.equal(slotGroup(t, null, info, ctx()), "need");
        S.snap.orderHints = [];
        assert.equal(slotGroup(t, { busy: true }, info, ctx()), "work");
    });
    test("путь пройден — 🏁", () => {
        const t = tree(), st = stagesOf(t, {}, {});
        assert.deepEqual(nextStep(t, st, null, st.length - 1), { kind: "done", text: "Путь пройден 🏁" });
    });
});

describe("зелёный влив — карточка «влита» сразу, без git (markMergedTree / markMergedNow)", async () => {
    await import("./wiring.mjs");
    const { markMergedTree } = await import("./stations.mjs");
    const { markMergedNow, snapNow } = await import("./snapshot.mjs");
    const SHA = "2cb6848a058a4e552dd5e628a218285aef88af6d";
    const ready = () => {
        const t = tree();
        t.stages = stagesOf(t, AUTO.committed, {});
        return t;
    };
    const look = (t) => {
        const st = stagesView(t, null), far = farOf(st, t, null);
        return { st, cur: st[far + 1] && st[far + 1].id, next: nextStep(t, st, null, far) };
    };
    test("до влива — «Можно вливать», после отметки — как у влитой по снимку: стенд, группа «влито», к staging не готова", () => {
        const t = ready(), a = look(t);
        assert.equal(a.next.text, "Можно вливать в staging");
        assert.equal(readyStg(t, a.st), true);
        const m = markMergedTree(t, { sha: SHA, at: 1700000000000 }), b = look(m);
        assert.notEqual(m, t);
        assert.equal(t.ahead, 1, "исходная ветка не тронута");
        assert.equal(m.ahead, 0);
        assert.deepEqual(m.merge, { sha: SHA, ct: 1700000000000, all: [SHA], optimistic: true });
        assert.equal(m.stages.find((s) => s.id === "staging").done, true);
        assert.match(m.stages.find((s) => s.id === "staging").hint, /^влито: 2cb6848a05/);
        assert.equal(m.verdict.merged, true);
        assert.equal("reconGate" in m, false, "разведки нет — поля нет");
        const real = tree({ ahead: 0, hasCode: false, verdict: { ...t.verdict, merged: true } }), r = look(Object.assign(real, { stages: stagesOf(real, AUTO.merged, {}) }));
        assert.equal(b.cur, r.cur);
        assert.deepEqual(b.next, r.next);
        assert.equal(b.cur, "stand");
        assert.equal(readyStg(m, b.st), false);
        assert.equal(slotGroup(m, null, b.next, ctx()), "merged");
    });
    test("ручное «снято» не перекрывается; грязное дерево — только «В staging», проверки как были; невлитая/чужая — без изменений", () => {
        const t = tree({ dirtyTracked: 2 });
        t.stages = stagesOf(t, { ...AUTO.committed, tests: "" }, { review: false });
        const m = markMergedTree(t, { sha: null });
        assert.equal(m.stages.find((s) => s.id === "review").done, false);
        assert.equal(m.stages.find((s) => s.id === "tests").done, false);
        assert.equal(m.stages.find((s) => s.id === "staging").done, true);
        assert.match(m.stages.find((s) => s.id === "staging").hint, /только что/);
        assert.ok(!m.verdict.merged);
        assert.deepEqual(m.merge.all, []);
        const z = tree({ ahead: 0 });
        assert.equal(markMergedTree(z, { sha: SHA }), z);
        const o = { key: "orchestrator", kind: "orch", ahead: 3 };
        assert.equal(markMergedTree(o, { sha: SHA }), o);
    });
    test("markMergedNow: по шагам влива — только слоты влитых веток, sha из шага, версия состояния растёт", async () => {
        const { stateVerNow } = await import("./events.mjs");
        const t = ready(), other = { ...ready(), key: "wv0001-x", branch: "dev/wv-0001-x" };
        S.snap = { trees: [t, other], orderHints: [] };
        const v0 = stateVerNow();
        const keys = markMergedNow({
            task: "merge",
            status: "ok",
            endedAt: Date.now(),
            steps: [
                { cmd: "git", args: ["merge", "--no-ff", t.branch, "-m", "merge: " + t.branch] },
                { show: "merge-коммит", js: () => {} },
            ],
            mergeSha: { [t.branch]: SHA },
        });
        assert.deepEqual(keys, [KEY]);
        assert.ok(stateVerNow() > v0, "версия состояния поднята");
        const [a, b] = snapNow().trees;
        assert.equal(a.ahead, 0);
        assert.equal(a.merge.sha, SHA);
        assert.equal(b, other, "чужая ветка не тронута");
        assert.deepEqual(markMergedNow({ steps: [] }), []);
    });
    test("снимок, начатый ДО влива, отметку не затирает; начатый после — правда git, отметка снята", async () => {
        const { keepMerged } = await import("./snapshot.mjs");
        const t = ready(), at = Date.now();
        S.snap = { trees: [t], orderHints: [] };
        markMergedNow({ endedAt: at, steps: [{ cmd: "git", args: ["merge", "--no-ff", t.branch] }], mergeSha: { [t.branch]: SHA } });
        const stale = ready(), [s1] = keepMerged([stale], at - 5000);
        assert.equal(s1.ahead, 0);
        assert.equal(s1.merge.sha, SHA);
        const fresh = { ...ready(), ahead: 0 }, [s2] = keepMerged([fresh], at + 1);
        assert.equal(s2, fresh);
        const again = ready();
        assert.equal(keepMerged([again], at - 5000)[0], again, "после сверки отметка снята");
    });
});

test("разведка показывает ход чтения и отчёт без обещания сборки", () => {
    const next = ag => nextStep(tree({ readOnly:true, exists:true }), [], ag, -1);
    assert.match(next({busy:true,coding:true}).text,/изучает/);
    assert.equal(next({last:{ok:true}}).kind,"done");
    assert.equal(next({last:{ok:false}}).kind,"warn");
    assert.equal(next({pending:1}).kind,"warn");
});

test("после перезапуска учитывается только исход своей разведки и текущей сессии", async () => {
    const { reconStatus } = await import("./view.mjs");
    const agent = {hasLast:true,lastAt:20}, t = {readOnly:true,wave:"wv-1001"};
    const last = {wave:"WV-1001",ok:true,at:30};
    assert.equal(reconStatus(t,agent,last).last,last);
    assert.equal(reconStatus(t,agent,{...last,at:10}),agent);
    assert.equal(reconStatus(t,agent,{...last,wave:"WV-1002"}),agent);
    assert.equal(reconStatus({...t,readOnly:false},agent,last),agent);
});

test("уже выданный вагон с кодом ждёт зависимость вместо повторной правки гарда",async()=>{
    const {issuedWait}=await import("./train-rules.mjs")
    const w={wave:"WV-0004",state:"wait",waitFor:["WV-0003@Т3"]}
    const t={key:"waiting-slot",exists:true,train:true,hasCode:true,wagon:w.wave,issued:w.wave,wagons:[w]}
    const n=nextStep(t,[],null,-1)
    assert.equal(n.text,"Вагон WV-0004 ждёт WV-0003@Т3 в staging")
    assert.equal(slotGroup(t,null,n,{reqs:[],inbox:[{tree:t.key,kind:"result"}]}),"idle")
    assert.equal(issuedWait({...t,issued:""}),"")
    assert.equal(issuedWait({...t,wagons:[{...w,state:"work",waitFor:[]}]}),"")
})

test("ответ оркестратору не мешает показывать исправление гардов и новые прогоны",()=>{
    const t=tree(), ag={busy:true,fixingGuards:true}
    const inbox=[{tree:KEY,kind:"relay",to:"orchestrator@sample"}]
    const n=nextStep(t,[],ag,-1)
    assert.match(n.text,/исправляет замечания гардов/)
    assert.equal(slotGroup(t,ag,n,ctx({inbox})),"work")
    assert.equal(slotGroup(t,null,n,ctx({inbox})),"need")
    assert.equal(slotGroup(t,ag,n,ctx({inbox:[...inbox,{tree:KEY,kind:"ownerq"}]})),"need")
    assert.equal(slotGroup(t,ag,n,ctx({inbox:[{tree:KEY,kind:"relay",to:"another"}]})),"need")
    S.jobs=[job({status:"running",task:"lint"})]
    try { assert.equal(slotGroup(t,null,n,ctx({inbox})),"work") } finally { S.jobs=[] }
})

test("неподтверждённый ход виден вместо ожидания правок",()=>{
    const operationHold="Проверьте изменения слота"
    assert.deepEqual(nextStep(tree(),[],{operationHold},-1),{kind:"warn",text:operationHold})
})
