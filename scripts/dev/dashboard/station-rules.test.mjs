// station-rules.test.mjs — путь вагона по станциям: где он сейчас, что пройдено раньше (возврат назад),
// что снято вручную. Владелец 04.12.2026: «странно прописываются станции при возвращении назад — может надо
// как-то иначе показывать, что тест вернулся назад».
//   node --test scripts/dev/dashboard/station-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { liveStations, wagonPosition, stationActivity, nextEarlyCheck, LEAD_STAGES, SOFT_STAGES, backText, behindCount, stageGlyph, stageHint, stationMarks } from "./station-rules.mjs";

const st = (id, done, extra = {}) => ({ id, label: id, done, source: done ? "auto" : "none", hint: "", ...extra });
// обычный ход: подготовка и код пройдены, проверки идут — cur = tests (4)
const FWD = [
    st("plan", true), st("red", true), st("impl", true), st("build", true), st("tests", false),
    st("review", false), st("commit", false), st("staging", false), st("stand", false),
];
// возврат назад: агент правил код после проверок — cur = impl (2), а build/tests/review/commit/staging уже были пройдены
const BACK = [
    st("plan", true), st("red", true), st("impl", false), st("build", true), st("tests", true),
    st("review", true), st("commit", true), st("staging", true), st("stand", false),
];

test("вагон идёт вперёд: указатель на первой непройденной, ничего не «позади»", () => {
    const m = stationMarks(FWD, 4);
    assert.deepEqual(m.map((x) => x.pointer), FWD.map((_, i) => i === 4));
    assert.equal(m.filter((x) => x.behind).length, 0);
    assert.equal(behindCount(FWD, 4), 0);
    assert.equal(backText(FWD, 4), "");
});

test("вагон вернулся назад: станции после указателя — «пройдено раньше», а не просто зелёные", () => {
    const m = stationMarks(BACK, 2);
    const behind = m.filter((x) => x.behind).map((x) => x.id);
    assert.deepEqual(behind, ["build", "tests", "review", "commit", "staging"]);
    assert.equal(behindCount(BACK, 2), 5);
    assert.match(backText(BACK, 2), /вернулся на «impl»/);
    assert.match(backText(BACK, 2), /пройдены раньше/);
    assert.equal(m.find((x) => x.id === "build").stale, true);
    assert.equal(m.find((x) => x.id === "stand").behind, false, "непройденная станция позади указателя — не «пройдена раньше»");
});

test("галочка станции: ✓ пройдено, ↩ пройдено раньше, ✕ снято вручную, ? вопрос, пусто — не пройдено", () => {
    const m = stationMarks([st("plan", true), st("impl", false), st("build", true), st("tests", false, { source: "manual" }), st("review", false, { q: true })], 1);
    assert.deepEqual(m.map(stageGlyph), ["✓", "", "↩", "✕", "?"]);
    assert.equal(stageGlyph({ done: false, source: "none" }), "");
});

test("снятая вручную станция — «снято вручную», а не «не пройдено»", () => {
    const m = stationMarks([st("plan", true), st("impl", true), st("tests", false, { source: "manual", hint: "снято вручную" })], 3);
    assert.equal(m[2].cancelled, true);
    assert.match(stageHint(m[2]), /снято вручную/);
});

test("мягкая станция «проверять нечего» — свой глиф · и подсказка, а не ✓ проверки", () => {
    const m = stationMarks([st("secrets", true, { optional: true, hint: "секретов в правке нет" })]);
    assert.equal(stageGlyph(m[0]), "·", "нечего проверять — не та же галочка, что проверено");
    assert.match(stageHint(m[0]), /проверять нечего: секретов в правке нет/);
    assert.equal(stageGlyph({ done: true, optional: false }), "✓", "честная проверка остаётся ✓");
});

test("подсказка возврата говорит, к чему относится отметка", () => {
    const m = stationMarks(BACK, 2);
    const h = stageHint(m.find((x) => x.id === "tests"), "impl");
    assert.match(h, /пройдено раньше/);
    assert.match(h, /до возврата на «impl»/);
    assert.match(h, /на нынешнем коде проверка ещё не шла/);
});

test("всё пройдено (cur за концом) — ни указателя, ни возврата; пустой путь не падает", () => {
    const m = stationMarks(BACK, BACK.length);
    assert.equal(m.some((x) => x.pointer), false);
    assert.equal(backText(BACK, BACK.length), "");
    assert.deepEqual(stationMarks([], -1), []);
    assert.equal(backText([], -1), "");
    assert.deepEqual(LEAD_STAGES, ["plan", "red"]);
    assert.ok(SOFT_STAGES.includes("rollback") && SOFT_STAGES.includes("copy"));
});

test("мягкие станции («правка не касается») не считаются пройденными раньше — у них нет проверки на прошлом круге", () => {
    // вагон вернулся на «Код»: проверки позади пройдены, а мягкие станции — «не касается», их ↩ не рисуем
    const path = [...BACK.slice(0, 8), st("secrets", true, { hint: "секретов в правке нет" }), st("rollback", true, { hint: "решается перед выкатом" })];
    const m = stationMarks(path, 2);
    assert.equal(m.find((x) => x.id === "secrets").behind, false);
    assert.equal(m.find((x) => x.id === "rollback").behind, false);
    assert.equal(m.find((x) => x.id === "tests").behind, true);
});

test("карточка предлагает только первую незакрытую проверку перед сборкой", () => {
    const tasks = { lint: {}, typecheck: {} };
    const t = { kind: "slot", hasCode: true, stages: ["impl", "lint", "typecheck", "build"].map(id => ({ id })) };
    assert.equal(nextEarlyCheck(t, tasks).id, "lint");
    for (const change of [{ readOnly: true }, { hasCode: false }, { verdict: { merged: true } }, { stages: [] }])
        assert.equal(nextEarlyCheck({ ...t, ...change }, tasks), null);
    t.stages[1].done = true;
    assert.equal(nextEarlyCheck(t, tasks).id, "typecheck");
    t.stages[2].done = true;
    assert.equal(nextEarlyCheck(t, tasks), null);
});

test("одновременные гарды и тесты показаны отдельно, очередь не скрывает прогон", () => {
    const jobs = ["security", "suite", "suite", "lint", "build"].map((task,i) => ({ task, tree:i===4?"b":"a", status:i<2?"running":"queued" }));
    const live = stationActivity({key:"a"}, jobs, [{id:"lint"},{id:"build"}], ["security"], ["suite"], "W");
    assert.deepEqual([...live.keys()], ["guards", "tests", "lint"]);
    assert.equal(live.get("tests").status, "running");
});

test("вагон на тестах при незакрытых гардах, после тестов возвращается к гардам", () => {
    const st = [{ id: "guards" }, { id: "tests" }];
    const jobs = new Map([["tests", { status: "running" }]]);
    assert.equal(wagonPosition(st, 0, jobs), 1);
    jobs.set("guards", { status: "queued" });
    assert.equal(wagonPosition(st, 0, jobs), 1);
    jobs.set("guards", { status: "running" });
    assert.equal(wagonPosition(st, 0, jobs), 0);
    jobs.clear();
    assert.equal(wagonPosition(st, 0, jobs), 0);
});

test("параллельные прогоны: дополнительный гард и тесты вне маршрута, две задачи одной станции", () => {
    const route = ["typecheck","build","guards","commit"].map(id => st(id,false));
    const tasks = {gate:{group:"Гарды"}, extra:{group:"Гарды"}, suite:{group:"Тесты"}};
    const jobs = ["typecheck","extra","suite","suite","suite"].map((task,i) => ({task,tree:"a",status:i===4?"queued":"running"}));
    const active = stationActivity({key:"a"},jobs,route,["gate"],["extra","suite"],"W",tasks);
    const display = liveStations(route,active);
    assert.deepEqual([...active.keys()],["typecheck","guards","tests"]);
    assert.equal(active.get("tests").count,2);
    assert.equal(active.get("tests").list.length,3);
    assert.equal(display[3].id,"tests");
    assert.equal(display[3].transient,true);
    assert.deepEqual(liveStations(route,new Map()).map(x=>x.id), ["typecheck","build","guards","commit"]);
});

test("при укороченной линии появляется запущенная проверка перед сборкой", () => {
    const route = [st("build",true)], early = ["lint","types"], tasks = {types:{label:"Проверка типов"}};
    const active = stationActivity({key:"a"},[{task:"types",tree:"a",status:"running"}],route,[],[],"W",tasks,early);
    const line = liveStations(route,active,early,tasks);
    assert.equal(line[0].label,"Проверка типов");
    assert.equal(line[0].transient,true);
});

test("проверки текущего кода не становятся старыми из-за незакрытой реализации", async () => {
    const { currentChecks } = await import("./station-rules.mjs");
    const stages = [{id:"impl",done:false}, ...["lint","typecheck"].map(id=>({id,done:true,source:"auto"}))];
    const job = {id:"j1",task:"lint",tree:"slot",fpStart:"a",fpEnd:"a",status:"ok",summary:"Линт · Файлов 0"};
    const path = currentChecks({key:"slot",fp:"a"},stages,["lint","typecheck"],[job,{...job,tree:"other",summary:"чужой"}]);
    const marks = stationMarks(path,0);
    assert.deepEqual(marks.map(stageGlyph),["","✓","✓"]);
    assert.equal(stageHint(marks[1]),"j1 · Файлов 0");
    assert.equal(backText(path,0),"");
});

test("вагон на линии не дублируется в очереди до выдачи и после неё", async () => {
    const { waitingCars } = await import("./station-rules.mjs");
    const current = {wave:"WV-1001",commits:0}, next = {wave:"WV-1002",tone:"wait"};
    const t = {wave:"wv-1001",wagonsView:[current]};
    assert.deepEqual(waitingCars(t),[]);
    t.wagonsView.push(next);
    assert.deepEqual(waitingCars(t),[next]);
    assert.deepEqual(waitingCars({...t,issued:current.wave,wagon:current.wave}),[next]);
});

test("разделённый регресс показывает один работающий прогон на станции родителя", () => {
    const parent = {id:"p",tree:"a",task:"suite",input:"a|b",splitParent:{n:2},status:"running"};
    const child = {id:"c",tree:"a",task:"suite",input:"a",splitOf:"p",status:"running"};
    const live = stationActivity({key:"a",regress:[parent]},[parent,child],[],[],["suite"],"W");
    assert.equal(live.size,1);
    assert.equal(live.get("regress").count,1);
});
