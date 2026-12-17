import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { observe, close, repairOwner, affected } from "./quarantine-rules.mjs";

const point = (at, ok, code = "slot:a", probe = false) => ({ at, ok, code, probe, job: "j" + at });
const start = () => observe(null, [point(1, false)], point(2, true));

test("карантин требует двух прогонов одного известного кода", () => {
    assert.equal(observe(null, [point(1,false)], point(2,true,"slot:b")), null);
    assert.equal(observe(null, [point(1,false,"slot:")], point(2,true,"slot:")), null);
    assert.equal(start().green, 1);
    assert.equal(start().lastFail, 1);
});
test("окно истории не снимает карантин, последовательность сохраняется до восьми", () => {
    let q = start();
    for (let i=3;i<30;i++) q=observe(q, [], point(i, false, "slot:"+i));
    for (let i=30;i<37;i++) q=observe(q, [], point(i, true));
    assert.equal(q.green, 7);
    assert.equal(observe(q, [], point(36,true)), q);
    const released = observe(q, [], point(37,true));
    assert.equal(released.active, false);
    assert.equal(observe(released, [point(1,false)], point(38,true)).active, false);
    assert.equal(close(q, 45, "удалено").closed, 45);
});
test("подтверждение падения требует двух проверок одного дерева", () => {
    let q = start();
    for (const i of [3,4,5]) q = observe(q, [], point(i,false, i===3?"stg:a":"stg:b",true));
    assert.deepEqual(q.failures, ["j4","j5"]);
    assert.deepEqual(observe(q, [], point(6,true,"stg:b",true)).failures, []);
});
test("изменённый тест и регресс по коду нельзя игнорировать", () => {
    const f = "a/b.spec.ts";
    assert.ok(affected({snap:{"tests/b.spec.ts":"hash"}}, f));
    assert.ok(affected({affectedPlans:[{input:"a|b\\.spec\\.ts"}]},f));
    assert.ok(!affected({affectedPlans:[{input:"other.spec.ts"}]},f));
});
test("выбор поезда по истории, без угадывания по тегу", () => {
    const e = [{id:"demo",slots:["a","b"].map(slot=>({slot,trainArea:"api",wagons:[]}))}];
    assert.equal(repairOwner(e,["api"],[]), null);
    assert.equal(repairOwner(e,["api"],[point(1,true,"b:abc")]).slot, "b");
    assert.equal(repairOwner(e,["web"],[point(1,true,"b:abc")]), null);
});

test("после выхода повторно нужен новый конфликт, старый не считается", () => {
    const released = close(start(), 10, "закрыто");
    assert.equal(observe(released,[point(8,true)],point(11,false)).active,false);
    assert.equal(observe(released,[point(11,false)],point(12,true)).active,true);
});

test("свободное окно: архив удалённого, узкая проба и вагон с планом на два падения", async t => {
    const {default:fs} = await import("node:fs");
    const {default:os} = await import("node:os");
    const {execFileSync} = await import("node:child_process");
    const tmp = fs.mkdtempSync(os.tmpdir()+"/dk-probe-");
    const root = tmp+"/main";
    Object.assign(process.env, { DISPATCHER_MAIN:root, DISPATCHER_WT:tmp+"/wt", DASH_DATA:tmp+"/data",
        DASH_EPIC_FILE:tmp+"/epics.json", DISPATCHER_PROJECT:fileURLToPath(new URL("../../../test/fixtures/project.demo.json",import.meta.url)) });
    const {settled} = await import("./store.mjs");
    t.after(async()=>{ await settled(); fs.rmSync(tmp,{recursive:true,force:true}); });
    fs.mkdirSync(root+"/apps/api",{recursive:true});
    fs.mkdirSync(tmp+"/data");
    const git = (...args) => execFileSync("git",args,{cwd:root}).toString().trim();
    git("init","-b","staging");
    for(const f of ["a","b"]) fs.writeFileSync(root+"/apps/api/"+f+".spec.ts","test");
    git("add","apps");
    git("-c","user.name=Demo","-c","user.email=test@example.org","commit","-m","init");
    const {S} = await import("./state.mjs");
    const {quarantineTick} = await import("./quarantine.mjs");
    const {quarantine} = await import("./regress.mjs");
    const {loadEpics,saveEpics} = await import("../slots.mjs");
    S.jobs=[]; S.inbox=[]; S.specHist={};
    S.EPICS=[{id:"demo",title:"demo",status:"open",orch:{path:tmp+"/orch",branch:"dev/demo"},
        slots:[{slot:"api-demo",tag:"Т1",kind:"train",trainArea:"api",branch:"dev/api-demo",title:"API",wagons:[]}]}];
    saveEpics(Object.assign(loadEpics(), {active:"demo",epics:S.EPICS}));
    quarantine["a.spec.ts"]={...start(),since:Date.now()};
    quarantine["b.spec.ts"]={...start(),failures:["j3","j4"],probeCode:"stg:"+git("rev-parse","HEAD^{tree}")};
    quarantine["gone.spec.ts"]={...start(),path:"apps/api/gone.spec.ts"};
    let run;
    const enqueue=async a=>{run=a;return a.extra;};
    await quarantineTick(()=>false,enqueue);
    assert.equal(run,undefined);
    await quarantineTick(()=>true,enqueue);
    assert.equal(quarantine["gone.spec.ts"].active,false);
    assert.equal(run.taskId,"api-test");
    assert.ok(run.input.includes("a"));
    assert.equal(loadEpics().epics[0].slots[0].wagons.length,1,quarantine["b.spec.ts"].action);
    const dir=tmp+"/orch/.claude/plans/waves/";
    const plan=fs.readFileSync(dir+fs.readdirSync(dir)[0],"utf8");
    assert.match(plan,/j3,j4/);
    assert.doesNotMatch(plan,/кто и что запросил/);
});
