import test from "node:test";
import assert from "node:assert/strict";
import { changeRisk, fullRunGate, releaseRisk } from "./change-risk.mjs";
import { carryParts, summarize } from "./full-run-rules.mjs";
import { limitUntil } from "./balancer.mjs";
import { slowJobs } from "./efficiency.mjs";
import { runGate, verdictJob } from "./loops.mjs";

test("классификация зависит от полного состава изменений и видит удалённые строки", () => {
    const risk = (...files) => changeRisk(files,"+описание");
    assert.equal(risk("README.md", "docs/use.md").kind,"docs");
    assert.equal(risk("src/cards.css").kind,"style");
    assert.equal(risk("src/a.css","src/card.ts").level,"normal");
    assert.equal(risk("docs/tool.js").level,"normal");
    assert.equal(risk("docs/a.md","src/auth/session.ts").level,"high");
    assert.equal(risk("src/ui.scss","db/migrations/1.ts").level,"critical");
    for (const f of ["package.json","packages/ui/a.ts","src/roles/edit.ts"]) assert.ok(risk(f).elevated,f);
    for (const f of ["billing/a.ts",".github/workflows/release.yml",".env","schema.sql"]) assert.equal(risk(f).level,"critical",f);
    assert.ok(changeRisk(["view.ts"],"-if (hasPermission) return").elevated);
    assert.equal(changeRisk(["a.ts"],"+db.deleteMany()").level,"critical");
    assert.equal(changeRisk([], "",{readOnly:true}).level,"read");
    assert.equal(changeRisk(["README.md"],"Binary files a and b differ").level,"high");
    assert.equal(changeRisk(["README.md"],"+abc",{unknown:true}).level,"high");
});

test("релиз требует текущую полную проверку при риске, падение не пропускает даже для документации", async () => {
    const git = async (_,args) => ({ok:true,out:args.includes("-z") ? "README.md\0src/payments/a.ts\0" : "+ok"});
    const risk = await releaseRisk(git,".");
    const docs = changeRisk(["README.md"],"+ok");
    const ok = {sha:"current",passed:true};
    assert.equal(fullRunGate(risk,ok,"current",true).ok,true);
    assert.equal(fullRunGate(risk,ok,"new",true).ok,false);
    assert.equal(fullRunGate(risk,null,"new",true).ok,false);
    assert.equal(fullRunGate(docs,null,"new",true).ok,null);
    assert.equal(fullRunGate(docs,{sha:"new",fail:1},"new",true).ok,false);
    assert.equal(fullRunGate(risk,null,"new",false),null);
    assert.ok((await releaseRisk(async () => ({ok:false}),".")).elevated);
});

test("широкий прогон и повторная выдача совпадают по версии, полному набору и последнему отказу", () => {
    const p = {tree:"w", task:"check",input:"a",fp:"v",covers:j => j.input.split(",").includes("a")};
    const old = {...p,status:"ok",fpStart:"u",fpEnd:"u"};
    const wide = {...old,input:"a,b",fpStart:"v",fpEnd:"v"};
    const verdict = jobs => verdictJob({...p,jobs:[...jobs].reverse(),fresh:j=>j.fpEnd==="v"});
    assert.equal(verdict([old,wide]),wide);
    assert.equal(runGate({...p,jobs:[old,wide]}).run,false);
    for (const k of [{input:"aa,b"},{fpStart:"u"},{fpEnd:"u"}]) {
        assert.equal(verdict([old,{...wide,...k}]),old);
        assert.equal(runGate({...p,jobs:[old,{...wide,...k}]}).run,true);
    }
    const fail = {...wide,input:"a",status:"fail"};
    assert.equal(verdict([wide,fail]),fail);
    assert.equal(runGate({...p,jobs:[wide,fail]}).run,true);
    assert.equal(runGate({...p,jobs:[{...wide,status:"queued"}]}).run,false);
    assert.equal(runGate({...p,task:"build",jobs:[{...wide,input:"a",task:"build"}],missingBuild:true}).run,true);
});

test("повтор целой части дополняет тот же каталог, сокращённый повтор или смена ревизии — нет", () => {
    const prev = {id:"old",sha:"a",configId:"c",status:"done",order:["x","y"],
        parts:{x:{id:"x",jobs:["jx"]},y:{id:"y",jobs:["jy"]}}};
    const run = {id:"new",rerunOf:"old",sha:"a",configId:"c",order:["y"],parts:{y:{id:"y",jobs:["new"]}}};
    const jobs = new Map(["jx","jy","new"].map(id=>[id,{id,status:id==="jy"?"fail":"ok"}]));
    assert.equal(summarize(run,jobs).outcome,"partial");
    const coverage = carryParts(prev,run,jobs);
    assert.deepEqual(coverage,{all:["x","y"],inherited:{x:"jx"}});
    assert.equal(summarize({...run,coverage},jobs).passed,true);
    for (const k of [{sha:"b"},{configId:"d"},{parts:{}},{parts:{y:{narrow:true}}},{parts:{y:{input:"changed"}}}])
        assert.equal(carryParts(prev,{...run,...k},jobs),null);
    assert.equal(summarize({...prev,order:["x","y","z"],parts:{x:prev.parts.x}},jobs).passed,false);
    jobs.get("new").status="fail";
    assert.equal(summarize({...run,coverage},jobs).passed,false);
});

test("лимит ждёт последнего исчерпанного окна, очередь отмечает ожидание от 15 минут", () => {
    const w = [{status:"limited",resetsAt:500},{status:"allowed",resetsAt:900},{status:"rejected",resetsAt:700}];
    assert.equal(limitUntil(w,100),700);
    assert.equal(limitUntil(w,701),0);
    assert.equal(limitUntil(undefined),0);
    const jobs = [{status:"waiting",queuedAt:1}];
    assert.equal(slowJobs(jobs,900000)[0].urgent,false);
    assert.equal(slowJobs(jobs,900001)[0].urgent,true);
});
