import { test } from "node:test";
import assert from "node:assert/strict";
import { launchLimits } from "./launch-limits.mjs";
import { jobCounts, testRuns, workload, inFlight, queueHeader, resultJobs } from "./ui/now-rules.js";

const local = {
    workers: 8, laneMax: { db: 5 }, memory: { stop: 5, resume: 7 },
    ready: { db: { name: "БД", argv: ["probe", "-q"] } },
    budget: { db: { env: "WORKERS", total: 10, max: 8, per: 2 } },
};
const job = id => ({ id, lane: "db" });
test("память: не запускаем на 4.9 и не дёргаем очередь между двумя порогами", () => {
    let gb = 4.9;
    const g = launchLimits({ local }, { freeGB: () => gb });
    assert.match(g.wait("main"), /память/);
    gb = 6.9;
    assert.match(g.wait("main"), /память/);
    gb = 7;
    assert.equal(g.wait("main"), "");
    gb = 5;
    assert.equal(g.wait("main"), "");
});
test("при старте очередь ждёт успешную пробу, повторяет отказ и замечает повторную потерю БД", () => {
    let now = 0, calls = 0, done;
    const g = launchLimits({ local }, { now: () => now, freeGB: () => 10, probe(cmd, args, opts, cb) {
        assert.equal(cmd, "probe"); assert.deepEqual(args, ["-q"]); calls++; done = cb;
    } });
    assert.equal(g.wait("main"), "");
    for (let i=0; i<25; i++) assert.match(g.wait("db"), /БД/);
    assert.equal(calls, 1);
    done(new Error("отказ")); now = 2999; assert.match(g.wait("db"), /БД/);
    now++; assert.match(g.wait("db"), /БД/); assert.equal(calls, 2);
    done(null); assert.equal(g.wait("db"), "");
    now += 10000; assert.match(g.wait("db"), /БД/);
    done(new Error("отказ")); assert.match(g.wait("db"), /БД/);
});
test("пять мест делят десять процессов, одиночный старт не даёт следующему превысить бюджет", () => {
    const g = launchLimits({ local, other: { ...local, workers: 2 } }, { freeGB: () => 10 });
    assert.equal(g.reserve({ ...job(0), splitParent: {} }, false), null);
    for (let i=1;i<=5;i++) assert.deepEqual(g.reserve(job(i), true), { WORKERS: "2" });
    assert.throws(() => g.reserve(job(6), true));
    assert.deepEqual(g.reserve({ ...job(7), runOn: "other" }, false), { WORKERS: "8" });
    for (let i=1;i<=5;i++) g.release(i);
    assert.deepEqual(g.reserve(job(8), false), { WORKERS: "8" });
    assert.deepEqual(g.reserve(job(9), false), { WORKERS: "2" });
    assert.equal(g.available("local","db"), 0);
    g.release(8);
    assert.equal(g.available("local","db"), 8);
});
test("25 активных записей: 9 раннеров и 16 координаторов", () => {
    const jobs = Array.from({length: 25}, (_,i) => ({ status: "running", splitParent: i < 16 ? { n: 2 } : null }));
    jobs.push({status:"queued"}, {status:"waiting"}, {status:"queued",splitParent:{}}, {status:"fail"});
    assert.deepEqual(jobCounts(jobs), { act: 9, wait: 3 });
});

test("три раннера сервера делят пять процессов как 2 + 2 + 1", () => {
    const server = {workers:3, laneMax:{db:3}, budget:{db:{env:"WORKERS",total:5,max:4,per:2}}};
    const g = launchLimits({local,server}, {freeGB: () => 10});
    assert.deepEqual([1,2,3].map(id => g.reserve({...job(id),runOn:"server"}, true).WORKERS), ["2","2","1"]);
    assert.equal(g.available("server","db"),0);
});

test("разбивка считает прогоны тестов без сборок, ревью и двойного учёта частей", () => {
    const tasks = { suite: {group:"Тесты"}, build:{group:"Сборка"}, "parts-plan":{group:"Тесты"} };
    const jobs = ["suite","suite","build","review","parts-plan"].map(task => ({task,status:"running"}));
    jobs[0].splitParent = {n:2};
    jobs.push({task:"suite",status:"queued"},{task:"suite",status:"waiting",splitParent:{n:2}},{task:"build",status:"queued"});
    assert.deepEqual(jobCounts(testRuns(jobs,tasks)), {act:1,wait:2});
});

test("Общие счётчики не зависят от эпика, а действия остаются в его вкладке", () => {
    const tasks = {test:{group:"Тесты"}};
    const jobs = [
        {epic:"a",task:"test",status:"running",splitParent:{n:2}},
        {epic:"a",task:"test",status:"running"},
        {epic:"a",task:"test",status:"queued"},
        {epic:"b",task:"test",status:"running"},
        {epic:"c",task:"check",status:"waiting"},
        {task:"build",status:"running"},
        {epic:"b",task:"test",status:"ok"},
    ];
    for (const epic of ["a","b","c","empty"]) {
        const w = workload(jobs,tasks,epic);
        assert.deepEqual(w.testCount,{act:2,wait:1});
        assert.deepEqual(w.runners,{act:3,wait:2});
        assert.deepEqual(w.jobs,jobs.filter(j=>!j.epic || j.epic===epic));
        assert.deepEqual(w.active,jobs.slice(1,6));
        assert.equal(inFlight(w).running.length,3);
        assert.equal(inFlight(w).waiting.length,2);
    }
    assert.deepEqual(workload(jobs,tasks,"a").other,{act:1,wait:1});
    assert.deepEqual(workload(jobs,tasks,"b").other,{act:1,wait:2});
    assert.deepEqual(workload([],tasks,"a").runners,{act:0,wait:0});
});

test("Задачи и список всех эпиков показывают текущего ревьюера в одном запуске", () => {
    const job={epic:"a",task:"review",status:"running",requiresFlash:true,label:"Независимый ревьюер Astra"};
    for (const [phase,expected] of [
        [{},"Ревью · подготовка"],
        [{flashReservation:"r"},"Ревью · Flash"],
        [{flashReservation:"r",flashGate:{status:"red"}},"Ревью · Flash"],
        [{flashReservation:"r",flashGate:{status:"green"},reviewReservation:"a"},"Ревью · Astra"],
        [{flashGate:{status:"disputed"},reviewInvoked:true},"Ревью · Astra"],
    ]) {
        const input={...job,...phase};
        const w=workload([input],{},"a");
        assert.equal(w.active[0].label,expected);
        assert.equal(w.jobs[0].label,expected);
        assert.equal(workload([input],{},"b").active[0].label,expected);
        assert.equal(input.label,job.label);
    }
    assert.equal(workload([{...job,requiresFlash:false}]).active[0].label,job.label);
});

test("Итоги отличают сбой подготовки от ответа Flash и не приписывают их Astra", () => {
    const job={epic:"a",task:"review",status:"fail",requiresFlash:true,label:"Независимый ревьюер Astra"};
    const jobs=workload([{...job,id:"j1"},{...job,id:"j2",flashReservation:"r",flashOnly:true},
        {...job,id:"j3",flashGate:{status:"green"},reviewInvoked:true}]).allJobs;
    const card={jobIds:["j2","j1","j3"],jobs:Array.from({length:3},()=>({label:job.label,status:"fail"}))};
    assert.deepEqual(resultJobs(card,jobs).map(j=>j.label),["Ревью · Flash","Ревью · подготовка","Ревью · Astra"]);
    assert.equal(resultJobs(card,[])[0].label,job.label);
    assert.equal(resultJobs({...card,jobIds:["j1"]},jobs)[0].label,job.label);
});

test("В шапке и у раннеров одинаковые итоги для теста и гарда из разных эпиков", () => {
    const jobs = [
        {epic:"a", task:"parts", status:"running"},
        {epic:"b", task:"security", status:"running"},
        {epic:"b", task:"lint", status:"queued", waitReason:"нет места"},
    ];
    for (const epic of ["a","b"]) {
        const w = workload(jobs, {parts:{group:"Тесты"}}, epic);
        const {act,wait,title} = queueHeader(w);
        assert.deepEqual({act,wait},w.runners);
        assert.deepEqual({act,wait},{act:2,wait:1});
        assert.match(title,/в работе 1, в очереди 0/);
        assert.match(title,/нет места/);
    }
});
test("независимая удалённая база не ждёт локальную, но учитывает память отправителя", () => {
    let gb = 10;
    const g = launchLimits({local}, {freeGB:()=>gb, probe:()=>{}});
    assert.match(g.wait("db"), /БД/);
    assert.equal(g.wait("db", {isolatedRemote:true}), "");
    assert.match(g.wait("db"), /БД/);
    gb = 2;
    assert.match(g.wait("db", {isolatedRemote:true}), /память/);
});
