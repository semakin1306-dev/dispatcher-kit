import test from "node:test";
import assert from "node:assert/strict";
import { cycles, repeated, overBudget, WEEK } from "./triz-rules.mjs";
import { trizWatch } from "./triz-watch.mjs";

const now = 2 * WEEK, checks = new Set(["test"]);
const slot = n => ({ key: "s"+n, wave: "WV-000"+n, tag: "П"+n, kind: "slot" });
const trees = [slot(1),slot(2),slot(3)];
const fail = (n, fp, patch = {}) => ({ tree: "s1", epic: "x", task: "test", id: "j"+n,
    status: "fail", queuedAt: now-100+n, fpStart: fp, fpEnd: fp, ...patch });
const pair = [fail(1,"a"),fail(2,"b")];
const turn = (n, input, patch = {}) => ({ type:"agent.turn", at:now, epic:"x", key:"s"+n, runtime:"codex", in:input, ...patch });

test("повтор требует одинаковой проверки и двух устойчивых версий кода", () => {
    const run = jobs => repeated(trees, jobs, checks, now);
    assert.equal(run(pair).length,1);
    for (const patch of [{ input:"other" }, {task:"commit"}, {fpEnd:"c"}, {envFail:"disk"}, {infra:"ssh"},
        {hung:true}, {timedOut:1}, {baseline:true}, {status:"ok"}, {fpStart:"a",fpEnd:"a"}])
        assert.deepEqual(run([pair[0],fail(2,"b",patch)]),[]);
    assert.deepEqual(run([...pair,fail(3,"b",{status:"ok"})]),[]);
    assert.equal(run([...pair,fail(3,"b")])[0].id,run(pair)[0].id);
    assert.notEqual(run([...pair,fail(3,"b",{status:"ok"}),fail(4,"c"),fail(5,"d")])[0].id,run(pair)[0].id);
    assert.deepEqual(repeated([{...slot(1),fp:"later"}],pair,checks,now),[]);
});

test("разные вагоны на одном слоте не образуют повтор", () => {
    const t = [{ ...slot(1), train:true, current:"WV-0002" }];
    const jobs = pair.map((j,i)=>({...j,trizWave:trees[i].wave}));
    assert.deepEqual(repeated(t,jobs,checks,now),[]);
    jobs[0].trizWave = t[0].current;
    assert.equal(repeated(t,jobs,checks,now).length,1);
});

test("цикл слотов исчезает после влива, цепочка без замыкания молчит", () => {
    const t = trees.map((s,i)=>({...s,deps:[{key:trees[(i+1)%3].key}]}));
    assert.equal(cycles(t).length,1);
    assert.equal(cycles([...t].reverse())[0].id,cycles(t)[0].id);
    t[2].deps[0].merged = true;
    assert.deepEqual(cycles(t),[]);
});

test("цикл поездов учитывает очередь, связь через другой поезд и влитые вагоны", () => {
    const t = [{train:true,tag:"Т1",wagons:[{wave:"WV-0001",after:["WV-0003@Т2"]},{wave:"WV-0002"}]},
        {train:true,tag:"Т2",wagons:[{wave:"WV-0003",after:["WV-0002@Т1"]}]}];
    assert.match(cycles(t)[0].text,/Т1\/WV-0002/);
    t[0].wagons[0].state = "staging";
    assert.deepEqual(cycles(t),[]);
});

test("семь дней, минимум две другие волны, кэш Codex уже во входе", () => {
    const ev = [turn(1,100,{cr:90}), turn(2,30,{runtime:"opencode",cr:70}), turn(3,100)];
    assert.deepEqual(overBudget(trees,ev.slice(0,2),now),[]);
    assert.deepEqual(overBudget(trees,[...ev,turn(3,999,{at:now-WEEK-1})],now),[]);
    const r=overBudget(trees,[...ev,turn(1,5,{out:4})],now);
    assert.equal(r.length,1);
    assert.match(r[0].text,/109 .* 100 /);
    assert.deepEqual(overBudget([{...slot(1),verdict:{merged:true}},...trees.slice(1)],[...ev,turn(1,5)],now),[]);
});

test("история одного поезда разделяется по выдаче вагонов",()=>{
    const t = [{key:"s1",train:true,current:"WV-0003"}];
    const ev = trees.flatMap((s,i)=>[{type:"train.wagon",tree:"s1",wave:s.wave},turn(1,10+i)]);
    assert.equal(overBudget(t,ev,now)[0].id,"tokens/WV-0003");
});

test("обход объединяет поводы, переживает рестарт, не смешивает эпики",async()=>{
    let seen = {}, sends = [], active = true;
    const options = {now:()=>now,checks,state:()=>active?[{epic:"x",trees,jobs:pair}]:[],
        readEvents:async()=>[turn(1,200),turn(2,100),turn(3,100),turn(3,999,{epic:"y"})],
        save:data=>{seen=structuredClone(data)},record:()=>{},send:(a,text)=>sends.push(text),ensure:async()=>({key:"orch"})};
    const scan=trizWatch(options);
    await Promise.all([scan(),scan()]);
    await trizWatch({...options,seen})();
    assert.equal(sends.length,1);
    assert.match(sends[0],/j1, j2/);
    assert.match(sends[0],/200 учтённых/);
    await trizWatch({...options,ensure:async()=>{active=false;return {}}})();
    assert.equal(sends.length,1);
    active=true;
    await trizWatch({...options,ensure:async()=>({busy:true})})();
    assert.equal(sends.length,1);
});

test("если агент не поднялся, повод не потерян",async()=>{
    let attempts=0,sent=0;
    const scan=trizWatch({now:()=>now,checks,state:()=>[{epic:"x",trees,jobs:pair}],readEvents:async()=>[],
        save:()=>{},record:()=>{},send:()=>sent++,ensure:async()=>{if(!attempts++)throw Error("занят");return {}}});
    await scan();await scan();await scan();
    assert.equal(sent,1);
});

test("пропуск показаний не превращается в экономию, кейс с кешем виден отдельно",()=>{
    const list=[turn(1,1000,{cr:900}),turn(2,30),turn(3,40)];
    assert.match(overBudget(trees,list,now)[0].text,/Вне кеша с ответами 100/);
    assert.deepEqual(overBudget(trees,[...list,turn(2,0)],now),[]);
});

test("расход выше среднего без тупика не запускает модель",async()=>{
    let starts=0;
    const scan=trizWatch({now:()=>now,checks,state:()=>[{epic:"x",trees,jobs:[]}],
        readEvents:async()=>[turn(1,200),turn(2,100),turn(3,100)],
        ensure:async()=>{starts++;return {}},save:()=>{},record:()=>{},send:()=>{}});
    await scan();
    assert.equal(starts,0);
});

test("фоновая диагностика отмечает проблему локально без сессии и запроса модели",async()=>{
    const seen=[];
    const scan=trizWatch({localOnly:true,now:()=>now,checks,state:()=>[{epic:"x",trees,jobs:pair}],readEvents:async()=>[],
        ensure:()=>assert.fail("запуск сессии"),send:()=>assert.fail("отправка модели"),save:()=>{},record:name=>seen.push(name)});
    await scan(); await scan();
    assert.deepEqual(seen,["triz.local"]);
});
