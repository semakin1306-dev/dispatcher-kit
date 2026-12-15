import { test } from "node:test";
import assert from "node:assert/strict";
import { checkIndex, repeatInfo } from "./check-scopes.mjs";

function setup() {
    const index = checkIndex({ smoke: { a: /^web\//, b: /^api\// } }, { smoke: { input: true } });
    for (const [fp, web, api] of [["base",1,1],["ui",2,1],["server",1,2],["both",2,2]]) {
        const h = index.begin();
        h.add("web/view", "web:" + web);
        h.add("api/routes", "api:" + api);
        h.finish(fp);
    }
    const job = { id:"j1", tree:"t", task:"smoke", input:"a,b", auto:true, status:"ok", fpStart:"base", fpEnd:"base" };
    job.checks = Object.fromEntries(index.plan(job, []).map(p => [p.name, { hash:p.hash, ok:true }]));
    return { index, job };
}

test("каждый фильтр имеет свой отпечаток, общая проверка требует оба", () => {
    const {index,job} = setup();
    for (const [fp, expected] of [["base",["j1","j1"]],["ui",["j1",null]],["server",[null,"j1"]],["both",[null,null]],["missing",[null,null]]]) {
        assert.deepEqual(index.plan({...job,id:"j2",fpStart:fp},[job]).map(x=>x.from), expected);
        assert.equal(index.fresh(job,fp), fp === "base");
    }
    assert.equal(index.fresh({...job,input:"a"},"ui"), true);
});
test("отдельный красный результат перекрывает прошлый успех, соседний зелёный остаётся", () => {
    const {index,job} = setup();
    const fail = {...job,id:"j2",status:"fail",checks:{...job.checks,b:{ok:false}}};
    assert.deepEqual(index.plan({...job,id:"j3"},[job,fail]).map(p=>p.from),["j2",null]);
});
test("неизвестный ввод, ручная, адресная проверка и смена кода во время прогона не сокращаются", () => {
    const {index,job} = setup();
    for (const more of [{input:"a,unknown"},{auto:false},{force:true},{targetMachine:"here"},{runOn:"away"},{envRetryOf:"j0"}])
        assert.deepEqual(index.plan({...job,id:"j2",...more},[job]),[]);
    for (const more of [{fpEnd:"ui"},{envFail:"infra"},{tree:"other"},{status:"cancelled"},{checks:null}])
        assert.ok(index.plan({...job,id:"j2"},[{...job,...more}]).every(x=>!x.from));
});
test("время повторов не включает первый запуск и соседние слоты", () => {
    const {job} = setup();
    const old = {...job,startedAt:1,endedAt:10001};
    const jobs = [old,{...old,id:"j2",tree:"x"},{...old,id:"j3",endedAt:301}];
    assert.deepEqual(repeatInfo({...job,id:"j4"},jobs,"ui"),{why:"изменился код",previous:"j3",count:2,ms:300});
});
