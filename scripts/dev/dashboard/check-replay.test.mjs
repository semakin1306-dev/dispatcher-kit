import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {Readable} from "node:stream";
import {EventEmitter} from "node:events";
import {pendingTypeError, stampCheck} from "./check-replay.mjs";
import {waitsForGuardFix} from "./idle.mjs";
import {runGate} from "./loops.mjs";

const error = "src/file.ts(1,2): error TS2552: Cannot find name 'valuee'. Did you mean 'value'?";
const seal = text => ({chars:text.length,hash:createHash("sha256").update(text).digest("hex")});
const temporary = (t, beforeRemove) => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"check-replay-"));
    t.after(async()=>{
        await beforeRemove?.();
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
    });
    return dir;
};

test("возврат ошибки требует совпадения журнала, кода, окружения, задачи и доказательств", async t=>{
    const dir=temporary(t), task="typecheck", steps=[{text:"node check.mjs",cwd:dir}];
    const tree={key:"s",epic:"demo",exists:true,path:dir,tree:"sha",fp:"fp",branch:"b",wave:"WV-0001"};
    const stamp=stampCheck({task,steps},dir);
    const j={id:"j1",task,steps,tree:"s",epic:"demo",status:"fail",code:1,auto:true,endedAt:1,resultPending:true,
        factoryWave:tree.wave,resultBranch:tree.branch,treeSha:tree.tree,fpStart:"fp",fpEnd:"fp",factoryStart:"a",factoryEnd:"a",
        proofInputsStart:{rule:"x"},proofInputsEnd:{rule:"x",extra:"y"},factoryLog:seal(error),
        checkStampStart:stamp,checkStampEnd:stamp};
    const run=(patch={},opts={})=>pendingTypeError({t:tree,jobs:[{...j,...patch}],task,steps,
        read:()=>error,proof:async()=>({content:"a",inputs:{rule:"x"}}),...opts});
    assert.equal((await run()).id,j.id);
    for (const patch of [{reported:true},{auto:false},{resultPending:false},{envFail:"prepare"},{infra:"network"},
        {timedOut:true},{force:true},{cancelled:true},{skipped:true},{quarantine:true},{factoryError:"disk"},
        {fpEnd:"fp2"},{factoryStart:"b"},{resultBranch:"other"},{factoryWave:"WV-0002"},{treeSha:"sha2"},
        {proofInputsStart:{}},{proofInputsEnd:{}},{checkStampStart:undefined},{checkStampEnd:"other"}])
        assert.equal(await run(patch),undefined,JSON.stringify(patch));
    for (const options of [{steps:[{text:"node changed.mjs",cwd:dir}]},{jobs:[j,{...j,id:"j2",code:0,status:"ok"}]},
        {read:()=>error.slice(1)},{proof:async()=>({content:"b",inputs:{rule:"x"}})},
        {proof:async()=>({content:"a",inputs:{rule:"new"}})},{proof:async()=>{throw Error("git")}}])
        assert.equal(await run({},options),undefined);
    const missing="src/file.ts(1,2): error TS2307: Cannot find module";
    assert.equal(await run({factoryLog:seal(missing)},{read:()=>missing}),undefined);
    fs.mkdirSync(path.join(dir,"node_modules"));
    assert.equal(await run(),undefined);
});

test("красный гард останавливает пустые толчки до изменения условий",()=>{
    const tree={fp:"a",verdict:{guards:"fail",guardFailedAt:"a"}};
    const blocked=(t,need=["guards","tests","regress","review"])=>waitsForGuardFix(t,need,["typecheck"]);
    assert.equal(blocked(tree),true);
    assert.equal(blocked({...tree,fp:"b"}),false);
    assert.equal(blocked({...tree,verdict:{guards:"green"}}),false);
    assert.equal(blocked(tree,["typecheck","guards","review"]),false);
    assert.equal(blocked(tree,["build","guards","review"]),false);
});

test("ручная проверка типов сохраняет запрет дубля, зелёного итога и красного staging",()=>{
    const tree="demo",fp="v",task="typecheck";
    const j={tree,task,fpStart:fp,fpEnd:fp,status:"fail"};
    const jobs=[{...j,id:"j1"},{...j,id:"j2"}];
    const can=opts=>runGate({tree,fp,task,jobs,manualTypecheck:true,...opts}).run;
    assert.equal(can({}),true);
    assert.equal(can({manualTypecheck:false}),false);
    assert.equal(can({task:"lint",jobs:jobs.map(x=>({...x,task:"lint"}))}),false);
    assert.equal(can({inherited:()=>true}),false);
    for (const status of ["ok","running","queued","waiting"])
        assert.equal(can({jobs:[...jobs,{...j,id:"j3",status}]}),false);
});

test("после рестарта прежняя ошибка уходит автору один раз, проверка запускается после исправления",async t=>{
    let cleanup;
    const dir=temporary(t,()=>cleanup?.()), main=path.join(dir,"main"), key="slot-demo", epic="demo", branch="dev/wv-0001-demo";
    const cwd=path.join(dir,key), file="apps/web/file.ts", source=path.join(cwd,file), data=path.join(dir,"data");
    fs.mkdirSync(path.join(data,"logs"),{recursive:true});
    fs.mkdirSync(path.join(main,"apps","web"),{recursive:true});
    const git=(...args)=>execFileSync("git",args,{cwd:main});
    git("init","-q","-b","staging");
    git("config","user.name","test");
    git("config","user.email","t@t");
    fs.writeFileSync(path.join(main,file),"export const value = 1\n");
    fs.writeFileSync(path.join(main,"check.mjs"),[
        'import fs from "node:fs"',
        'if(fs.readFileSync("'+file+'","utf8").includes("valuee")){console.log('+JSON.stringify(error)+');process.exit(1)}',
        'console.log("OK")'
    ].join("\n"));
    git("add",".");
    git("commit","-qm","начало");
    git("worktree","add","-qb",branch,cwd);
    fs.appendFileSync(source,"console.log(valuee)\n");
    const project=JSON.parse(fs.readFileSync(new URL("../../../test/fixtures/project.demo.json",import.meta.url)));
    project.stations.beforeBuild=["typecheck"];
    project.tasks={typecheck:{label:"Типы",group:"Проверки",run:"node check.mjs"},lint:{label:"Гард",group:"Гарды",run:"node --check check.mjs",gate:true}};
    project.areas={web:{title:"Витрина",paths:["apps/web/**"],tasks:["typecheck"]}};
    project.repo.main=main;
    project.repo.worktrees=dir;
    process.env.DISPATCHER_PROJECT=path.join(dir,"dispatcher.project.json");
    fs.writeFileSync(process.env.DISPATCHER_PROJECT,JSON.stringify(project));
    Object.assign(process.env,{DASH_DATA:data,DISPATCHER_MAIN:main,DISPATCHER_WT:dir,DASH_FACTORY:"proof",DASH_TOKEN_BUDGET:""});
    await import("./wiring.mjs");
    const {S}=await import("./state.mjs");
    const {loadJobs,jobList}=await import("./jobs.mjs");
    const {inboxCards,loadInbox}=await import("./inbox.mjs");
    const {loadStationMarks,loadSummaries}=await import("./stations.mjs");
    const {rebuildOne}=await import("./snapshot.mjs");
    const {TREES}=await import("./trees.mjs");
    const {agents}=await import("./agents.mjs");
    const {settings,readLog,TOKEN}=await import("./config.mjs");
    const {autoChain,autoRan,kickStalled,waitWatch}=await import("./autochain.mjs");
    const {loadRuns,flushRuns}=await import("./runner.mjs");
    const {restorePendingResults,retryDeferredResults,resultQ}=await import("./relay.mjs");
    const {settled}=await import("./store.mjs");
    const resetTimers=()=>{
        clearTimeout(S.saveTimer);
        for (const q of resultQ.values()) clearTimeout(q.timer);
        resultQ.clear();
    };
    cleanup=async()=>{ resetTimers(); await settled(); };
    loadInbox(); loadJobs([]); loadStationMarks(); loadSummaries();
    S.EPIC={id:epic,slots:[{slot:key,branch}],orch:{path:cwd}};
    S.EPICS=[S.EPIC];
    Object.assign(settings,{autoTrain:true,autoResults:true,autoMerge:false,autoCommit:false});
    TREES.push({key,kind:"slot",tag:"Т1",path:cwd,plannedBranch:branch,epic,area:"web"});
    const messages=[];
    const agent={key,cwd,pending:new Map(),rev:0,items:[],rt:{send:msg=>messages.push(msg)}};
    agents.set(key,agent);
    const waitFor=async ok=>{
        const until=Date.now()+15000;
        while(!ok() && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,25));
        assert.ok(ok(),JSON.stringify(jobList().map(j=>[j.id,j.status,j.summary])));
    };
    await rebuildOne(key);
    await autoChain(key,"первый прогон");
    await waitFor(()=>jobList()[0]?.resultPending);
    const first=jobList()[0];
    assert.equal(first.status,"fail");
    assert.match(readLog(first.id),/TS2552/);
    assert.ok(first.checkStampStart && first.checkStampStart===first.checkStampEnd);
    flushRuns();
    resetTimers();
    loadJobs(loadRuns());
    autoRan.clear();
    restorePendingResults();
    assert.ok(inboxCards().some(c=>c.kind==="result" && c.jobs.includes(first.id)));
    await autoChain(key,"после запуска диспетчерской");
    await retryDeferredResults(key);
    await agent.sendQ;
    assert.deepEqual(jobList().map(j=>j.id),[first.id]);
    assert.equal(messages.length,1);
    assert.match(messages[0],/TS2552/);
    assert.equal(jobList()[0].reported,true);
    const {progress}=await import("./attempts.mjs");
    progress(agent.operation,"returned");
    agent.operation=null;
    agent.busy=false;
    fs.writeFileSync(source,"export const value = 1\nconsole.log(value)\n");
    await autoChain(key,"исправлено");
    settings.autoTrain=false;
    await waitFor(()=>jobList()[1]?.status==="ok");
    assert.equal(jobList()[1].task,"typecheck");
    assert.notEqual(jobList()[1].fpEnd,first.fpEnd);
    const current=await rebuildOne(key);
    assert.equal(current.stages.find(s=>s.id==="typecheck").done,true);

    // Два слота с одинаковой причиной ожидания получали по 41 сигналу.
    settings.autoTrain=true;
    current.verdict={guards:"fail",guardFailedAt:current.fp};
    current.stages=["guards","tests","review"].map(id=>({id,done:false}));
    S.EPIC.slots.push({slot:"slot-other",branch:"other"});
    S.snap.trees.push({...current,key:"slot-other"});
    autoRan.clear();
    for(let i=0;i<41;i++) {
        kickStalled("проверка простоя");
        assert.deepEqual(waitWatch(Date.now()+(i+2)*180000),[]);
    }
    const {readEventJournal}=await import("./event-journal.mjs");
    const events=readEventJournal(path.join(data,"events.jsonl")).rows;
    assert.equal(events.filter(e=>e.type==="chain.kick").length,0);
    assert.equal(jobList().length,2);
    // Изменился один слот. Второй по-прежнему ждёт исправления.
    current.fp="new-input";
    kickStalled("код изменился");
    settings.autoTrain=false;
    const after=readEventJournal(path.join(data,"events.jsonl")).rows;
    assert.deepEqual(after.filter(e=>e.type==="chain.kick").map(e=>e.tree),[key]);

    await t.test("POST /api/run после двух отказов запускает одиночную проверку без force",async()=>{
        const {api}=await import("./http.mjs");
        const post=async extra=>{
            const url=new URL("http://127.0.0.1/api/run");
            const req=Readable.from([JSON.stringify({tree:key,task:"typecheck",...extra})]);
            Object.assign(req,{method:"POST",url:url.pathname,headers:{"x-dash-token":TOKEN,"x-dash-epic":epic}});
            const res=new EventEmitter();
            res.writeHead=code=>{res.code=code;};
            res.end=text=>{res.body=JSON.parse(text);res.emit("finish");};
            await api(req,res,url);
            assert.equal(res.code,200,JSON.stringify(res.body));
            return res.body;
        };
        fs.writeFileSync(source,"export const value = 1\nconsole.log(valuee)\n");
        const {codeFp}=await import("./fingerprint.mjs");
        assert.equal(await codeFp(cwd,true),first.fpEnd);
        await rebuildOne(key);
        const failed={...first,status:"fail",code:1,reported:true,resultPending:false};
        loadJobs([{...failed,id:"j3"},{...failed,id:"j4"}]);
        assert.match((await post({})).message,/дважды красный/);
        const manual=await post({manualTypecheck:true});
        assert.equal(manual.id,"j5");
        assert.equal(jobList().length,3);
        assert.ok(!jobList()[2].force && !jobList()[2].auto);
        await waitFor(()=>jobList()[2]?.status==="fail");
        assert.match(readLog(manual.id),/TS2552/);
        assert.match((await post({})).message,/дважды красный/);
    });
});
