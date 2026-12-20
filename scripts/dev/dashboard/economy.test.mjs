import test from "node:test";
import assert from "node:assert/strict";
import { planChecks,planChecklist } from "./accept-rules.mjs";
import { isSlotNotice, noticeKind } from "./loops.mjs";
import { economyOf } from "./token-stats.mjs";
const wave="WV-0001";
test("план дополняет проверки без дублей и ограничивает набор каталогом",()=>{
    const text = "```dispatcher-checks WV-0001\nsuite=one\nlint\n```";
    const tasks = {lint:{}, suite:{input:true}};
    const r=planChecks(text,wave,tasks,[{task:"old"},{task:"lint"}]);
    assert.deepEqual(r,[{task:"old"},{task:"lint"},{task:"suite",input:"one"}]);
    for (const bad of [text.replace(wave,"WV-0002"),text.replace("=one",""),text.replace("lint","other"),text+"\n"+text])
        assert.throws(()=>planChecks(bad,wave,tasks));
});
test("приёмка берёт только явный полный блок той же волны со всеми метками",()=>{
    const text="```checklist WV-0001\ni1 | /page | открыть | виден отчёт | авто\ni2 | /x | нажать | есть файл | руками\n```";
    assert.ok(planChecklist(text,wave,"test('[i1]')"));
    assert.equal(planChecklist(text,wave,"[i10]"),"");
    for (const bad of [text.replace(wave,"WV-0002"),text.replace("i2","i1"),text.replace("открыть",""),text+"\n"+text])
        assert.equal(planChecklist(bad,wave,"[i1]"),"");
});
test("только две точные квитанции своей волны обходят модель",()=>{
    const msg = "СВЕДЕНИЕ WV-0001 · ОТЧЁТ ПОЛУЧЕН";
    assert.ok(isSlotNotice(msg,wave));
    assert.ok(isSlotNotice("СВЕДЕНИЕ WV-0001 · ИТОГ ЗАПИСАН",wave));
    assert.ok(!isSlotNotice(msg,"WV-0002"));
    for (const other of [msg+"?",msg+"\nСтоп","Ответ не нужен. Запусти проверку","Отчёт получен"])
        assert.ok(!isSlotNotice(other,wave));
});
test("учёт разделяет причины и продолжения ревью, учитывает кеш один раз",()=>{
    const e=economyOf([
        {type:"agent.turn",runtime:"codex",wave,in:100,cr:80,out:5,tools:0,rotationCandidate:true,reason:"relay"},
        {type:"agent.turn",measured:false},
        {type:"review.resume",id:"j1",reviewer:"A",continued:true},
        {type:"agent.service",jobId:"j1",wave,purpose:"review-A",runtime:"codex",in:120,cr:70},
        {type:"relay.notice"},{type:"accept.plan"},{type:"regress.auto"},
    ]);
    assert.equal(e.total.fresh,75);
    assert.equal(e.total.tokens,225);
    assert.equal(e.total.missing,1);
    assert.equal(e.reasons[0].name,"review-A/resume");
    assert.equal(e.contexts[0].fresh,25);
    assert.equal(e.waves[0].fresh,75);
    assert.deepEqual(e.counts,{notices:1,plans:1,checks:1,toolFree:1,resumed:1,reset:0});
});

import { waveBlock, waveChecks } from "./wave-manifest.mjs";
import { scenarioSource } from "./accept-scenario.mjs";
import { evidenceFor } from "./review-findings.mjs";

test("манифест дополняет реестр, не меняет права, область и зависимости", () => {
    const deps = ["WV-0002"], old = [{task:"lint"}], tasks = {test:{input:true}, lint:{}};
    const plan = waveBlock(wave,"ui",deps,[{task:"test",input:"one"}]);
    const read = text => waveChecks(text,wave,tasks,old,"ui",deps);
    assert.deepEqual(read(plan),[...old,{task:"test",input:"one"}]);
    for (const bad of [plan.replace("project","yes"),plan.replace("ui","api"),plan.replace("WV-0002","WV-0003"),plan.replace("test","missing")])
        assert.throws(()=>read(bad));
    const env = process.env.DASH_ECONOMY_OFF;
    try {
        process.env.DASH_ECONOMY_OFF = "plan";
        assert.throws(()=>read(plan), /отключён/);
        assert.equal(waveChecks(plan,wave,tasks,old,"ui",deps,true).length,2);
    } finally {
        if (env === undefined) delete process.env.DASH_ECONOMY_OFF;
        else process.env.DASH_ECONOMY_OFF = env;
    }
});

test("критерий задаёт один сценарий, заголовок, ожидаемый результат и связанный кадр", () => {
    const plan = "```checklist WV-0001\ni1 | /page | Заголовок списка | Отчёт | авто\n```\n```accept-playwright\n" +
        JSON.stringify([{id:"i1",selector:"h1",visual:"i2",visualExpect:"Заголовок виден целиком"}]) + "\n```";
    const spec = scenarioSource(plan,wave);
    for (const key of ["[i1] [кадр i2] Заголовок списка", "/page", "toHaveText(\"Отчёт\")", "page.screenshot()"]) assert.ok(spec.includes(key));
    assert.match(planChecklist(plan,wave,spec),/i2 .*\[визуал i1\].*виден целиком/);
    assert.throws(()=>scenarioSource(plan.replace("i2","i1"),wave));
    assert.throws(()=>scenarioSource(plan,"WV-0002"));
});

test("привязка доказательств требует совпадения кода, вагона и фильтра", () => {
    const f = {file:"a",before:"1",check:"suite=one",at:10};
    const cur = {fp:"x",snap:{a:"2"},wagon:wave};
    const j = {tree:"t",task:"suite",input:"one",fpStart:"x",fpEnd:"x",endedAt:12,status:"ok",id:"j1",wagons:{waves:[wave]}};
    const r = evidenceFor(f,{tree:"t",endedAt:15},cur,[j,{...j,id:"j2",fpStart:"y"},{...j,id:"j3",input:"two"},{...j,id:"j4",wagons:null}]);
    assert.equal(r.evidence,"j1 ok");
    assert.equal(r.change,"изменён");
});

test("сведение и поручение с тем же началом различаются", () => {
    const msg = "СВЕДЕНИЕ WV-0001 · ПРОГОН j91 ЗЕЛЁНЫЙ";
    assert.equal(noticeKind(msg,wave),"info");
    assert.equal(noticeKind(msg+"\nВыполни проверку",wave),"");
    assert.equal(noticeKind(msg,"WV-0002"),"");
});

test("дорогие вызовы, причины и доли карточек без двойного учёта", () => {
    const r = economyOf([
        {type:"agent.turn",in:90,edits:1,findingIds:["a","b"],session:"s",reads:6,rereads:2},
        {type:"agent.service",purpose:"review-B",in:10,findingIds:["a"]},
        {type:"agent.turn",key:"orchestrator@demo",edits:0,reason:"relay",in:1},
        {type:"agent.service",purpose:"accept-ui",repeated:true,in:9},
        {type:"review.verdict",resolved:["a"]},
    ]);
    assert.equal(r.half,1);
    assert.equal(r.wakes[0].name,"relay");
    assert.equal(r.repeated.fresh,9);
    assert.equal(r.idle.fresh,1);
    assert.equal(r.rereads,2);
    assert.equal(r.findings[0].repair,45);
    assert.equal(r.findings[0].review,10);
    assert.equal(r.findings[0].resolved,true);
});

test("доля чтения кеша учитывает разную семантику входа Codex и Claude, без ответа и повторного счёта",()=>{
    const r=economyOf([
        {type:"agent.turn", runtime:"codex", in:100, cr:70, cw:10, out:700},
        {type:"agent.service", runtime:"claude", in:40, cr:50, cw:10, out:300},
        {type:"agent.turn", measured:false, in:300},
    ]);
    assert.deepEqual(r.cache,{read:120,written:20,input:200,percent:60});
    assert.equal(economyOf([]).cache.percent,null);
});
