import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-chain-"));
after(() => fs.rmSync(process.env.DASH_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const { testsDue } = await import("./autochain.mjs");

test("зелёный вердикт или нет пресетов — тесты не ставятся", () => {
    assert.equal(testsDue("green", [false]), false);
    assert.equal(testsDue("none", []), false);
    assert.equal(testsDue("notneeded", []), false);
});

test("вердикт notneeded, тесты волны зелёные на этом коде — станция пройдена, цепочка идёт к ревью, регрессу и коммиту", () => {
    assert.equal(testsDue("notneeded", [true]), false, "раньше здесь цепочка вставала навсегда («станцию уже ставил»)");
    assert.equal(testsDue("notneeded", [true, true]), false);
});

test("notneeded, а тесты волны на этом коде не прошли (нет прогона, красный, устарел) — ставятся как раньше", () => {
    assert.equal(testsDue("notneeded", [false]), true);
    assert.equal(testsDue("notneeded", [true, false]), true);
});

test("обычные вердикты (stale, none, fail) — тесты ставятся независимо от прошлых прогонов", () => {
    for (const v of ["stale", "none", "fail", "partial"])
        assert.equal(testsDue(v, [true]), true, v);
});

test("маршрут до staging — замечание, исправление, один регресс, зависимая ветка", async () => {
    const {execFileSync} = await import("node:child_process");
    const {mergeEnabled,autoMergeAct,mergePin} = await import("./auto-merge-rules.mjs");
    const {dependencyRoute,followingSlots} = await import("./sync-rules.mjs");
    const {deferRegression,checksReady} = await import("./review-scope.mjs");
    const {reviewProof} = await import("./evidence.mjs");
    const {commitPlan,fileStamp,writeSlotCommit} = await import("./native-commit.mjs");
    const {workChanges} = await import("./changes.mjs");
    const {createBudget} = await import("./token-budget.mjs");
    const book = createBudget(path.join(process.env.DASH_DATA,"limits.json"),{
        wave:280000,epic:500000,review:110000,turn:40000,orch:20000,turns:4,orchLimit:40000,epics:{demo:{finishWaves:["WV-0001","WV-0002"]}}});
    const cwd = fs.mkdtempSync(path.join(process.env.DASH_DATA,"slot-"));
    const git = (...args) => execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
    git("init","-q","-b","staging");
    git("config","user.name","test");
    git("config","user.email","test@example.com");
    git("commit","-qm","начало","--allow-empty");
    git("branch","wv-0002");
    git("switch","-qc","wv-0001");
    const settings = {stagingSlots:["one","two"]};
    assert.equal(mergeEnabled(settings,"three"),false);
    assert.equal(mergeEnabled({...settings,autoTrainOff:{one:1}},"one"),false);
    const state = {kind:"slot",exists:true,ahead:1,behind:0,conflict:[],verdict:{build:"ok",guards:"green",tests:"green"},
        proofChecks:[{task:"suite",input:"related",state:"ok"}],regress:[{task:"suite",input:"all"}],
        stages:["build","tests","guards","review","regress"].map((id,i)=>({id,done:i<3}))};
    const dep={...state,key:"two",branch:"wv-0002",after:["one"],deps:[{key:"one",present:false,merged:false}]};
    const slot={plannedBranch:dep.branch};
    assert.equal(dependencyRoute(dep,slot),"preview");
    assert.equal(checksReady(state),false);
    assert.equal(deferRegression(state,"suite","all"),false);
    for(const regress of ["fail","run","none","stale","nobuild"])
        assert.equal(checksReady({...state,verdict:{...state.verdict,regress}}),false);
    state.verdict.regress="green";
    assert.equal(checksReady(state),true);
    assert.equal(deferRegression(state,"suite","related"),false);
    const review = {status:"fail",review:{verdict:"ВОПРОСЫ"},reviewScope:"v1",audit:{strict:true,complete:true,
        votes:[{role:"A",model:"sol",done:1,total:1,marks:"+".repeat(12),allPassed:true}]}};
    const pay = (key,wave,kind,n) => {
        const r = book.reserve({key,wave,epic:"demo",kind});
        r.finish("codex",{in:n,out:0});
        return r.id;
    };
    pay("one","WV-0001","review",80000);
    assert.ok(reviewProof(review,"v1"));
    assert.notEqual(autoMergeAct({t:state,final:true}).act,"merge");
    pay("one","WV-0001","turn",22000);
    const merge = async (key,wave,file) => {
        const branch = wave.toLowerCase(),before = git("rev-parse","HEAD");
        fs.writeFileSync(path.join(cwd,file),wave);
        const id = pay(key,wave,"review",70000);
        const ok = {...review,status:"ok",review:{verdict:"ЗА"}};
        assert.ok(reviewProof(ok,"v2"));
        assert.equal(reviewProof(ok,"v1"),"");
        book.accepted("demo",wave,id);
        state.stages[3].done=true;
        assert.equal(deferRegression(state,"suite","all"),false);
        assert.notEqual(autoMergeAct({t:state,final:true}).act,"merge");
        state.stages[4].done=true;
        const files = await workChanges(cwd);
        const stamp = await fileStamp(cwd,files);
        const plan = commitPlan(JSON.stringify({message:wave+" проверка",files:[1]}),files,wave);
        await writeSlotCommit({cwd,branch,before,stamp,plan,allowed:()=>mergeEnabled(settings,key)});
        const head = git("rev-parse","HEAD");
        assert.equal(mergePin({head,snapSha:before}).ok,false);
        assert.equal(mergePin({head,snapSha:head}).ok,true);
        assert.equal(autoMergeAct({on:mergeEnabled(settings,key),t:state,final:true}).act,"merge");
        git("switch","-q","staging");
        git("merge","--no-ff","-qm",wave,head);
        git("merge-base","--is-ancestor",branch,"staging");
    };
    await merge("one","WV-0001","api.txt");
    assert.deepEqual(followingSlots([{key:"one",branch:"wv-0001"},dep],new Set(["wv-0001"])),["one","two"]);
    git("switch","-q","wv-0002");
    dep.deps[0].merged=true;
    dep.ahead=0; dep.behind=2;
    assert.equal(dependencyRoute(dep,slot),"ff");
    fs.writeFileSync(path.join(cwd,"ui.txt"),"правка");
    git("merge","--ff-only","--no-autostash","--no-overwrite-ignore","-q","staging");
    assert.equal(fs.readFileSync(path.join(cwd,"ui.txt"),"utf8"),"правка");
    assert.equal(fs.readFileSync(path.join(cwd,"api.txt"),"utf8"),"WV-0001");
    state.stages[3].done=state.stages[4].done=false;
    await merge("two","WV-0002","ui.txt");
    assert.equal(book.status("demo","WV-0002").epic.spent,242000);
});

test("общий файл — проверка Git, вызов нужен только при несовместимых изменениях",async()=>{
    const {execFileSync}=await import("node:child_process");
    const {inspectCollision}=await import("./autochain.mjs");
    const {conflictPairs}=await import("./sync-rules.mjs");
    const root=fs.mkdtempSync(path.join(process.env.DASH_DATA,"collide-"));
    const git=(cwd,...args)=>execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
    const a={kind:"slot",epic:"demo",key:"p1",branch:"one",plannedBranch:"one",path:root,fp:"1",exists:true,hasCode:true,touched:["api.js"]};
    const b={...a,key:"p2",branch:"two",plannedBranch:"two",path:root+"-b"};
    assert.equal(conflictPairs([a,b]).length,1);
    assert.deepEqual(conflictPairs([a,{...b,epic:"other"}]),[]);
    assert.deepEqual(conflictPairs([a,{...b,touched:["other.js"]}]),[]);
    git(root,"init","-q","-b","one");
    const write=(t,value)=>fs.writeFileSync(path.join(t.path,"api.js"),value);
    write(a,"a\nb\nc\nd\n");
    git(root,"add","api.js");
    git(root,"-c","user.email=a@example.com","-c","user.name=a","commit","-qm","start");
    git(root,"branch","two");
    git(root,"clone","-qb","two",root,b.path);
    write(a,"A\nb\nc\nd\n");
    write(b,"a\nb\nc\nD\n");
    assert.deepEqual(await inspectCollision(a,b,a.touched),[]);
    write(b,"A\nb\nc\nd\n");
    assert.deepEqual(await inspectCollision(a,b,a.touched),[]);
    write(b,"B\nb\nc\nd\n");
    const hit=await inspectCollision(a,b,a.touched);
    assert.equal(hit.length,1);
    assert.deepEqual(await inspectCollision(a,b,a.touched),hit);
    if (process.platform!=="win32") {
        const alias=root+"-alias";
        fs.symlinkSync(root,alias,"dir");
        assert.deepEqual(await inspectCollision({...a,path:alias},b,a.touched),hit);
        fs.symlinkSync(path.join(root,"api.js"),path.join(root,"link.js"));
        assert.deepEqual(await inspectCollision(a,b,["link.js"]),[]);
    }
    assert.equal(fs.readFileSync(path.join(a.path,"api.js"),"utf8"),"A\nb\nc\nd\n");
});

test("разрешение удалённой песочницы ограничено задачей и машиной", async()=>{
    const {isolatedRunner}=await import("./runner.mjs");
    const run=async()=>"sandbox";
    const hook=({machine,task})=>machine==="worker" && task==="tests" ? run : null;
    const job={task:"tests"};
    assert.equal(isolatedRunner(job,"worker",hook),run);
    assert.equal(isolatedRunner({...job,input:"local.spec"},"worker",({input})=>input==="local.spec" ? null : run),null);
    for(const key of ["local","unknown"]) assert.equal(isolatedRunner(job,key,hook),null);
    for(const changed of [{task:"build"},{remoteCmd:"override"},{pipeline:true},{splitParent:true},{runDir:"other"}])
        assert.equal(isolatedRunner({...job,...changed},"worker",hook),null);
    assert.equal(isolatedRunner(job,"worker",null),null);
});

test("машина только для изоляции не получает Git-снимок staging даже при закреплении",async()=>{
    const {standardMachines,isolatedRunner}=await import("./runner.mjs");
    const machines={local:{},server:{},worker:{sandboxOnly:true}};
    assert.deepEqual(standardMachines(Object.keys(machines),machines,k=>k!=="server"),["local"]);
    assert.deepEqual(standardMachines(["worker"],machines,()=>true),[]);
    const run=()=>{};
    assert.equal(isolatedRunner({task:"test"},"worker",()=>run),run);
});
