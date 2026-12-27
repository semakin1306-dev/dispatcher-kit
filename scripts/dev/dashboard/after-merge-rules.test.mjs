// Соседние наборы после влива (stations.afterMerge): что гонять и что сказать владельцу волны.
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterMergePlan, afterMergeRedText } from "./after-merge-rules.mjs";

test("наборы после влива: без путей — всегда; с путями — только если влив их тронул (ночь 27.11: демо, справка, эталоны)", () => {
    const E = [{ task: "guards-selftests", input: "", paths: [] }, { task: "support-vitest", input: "", paths: ["apps/support/**", "apps/backend/src/errors/**"] }];
    assert.deepEqual(afterMergePlan(E, ["apps/web/x.vue"]).map((e) => e.task), ["guards-selftests"]);
    assert.deepEqual(afterMergePlan(E, ["apps/backend/src/errors/codes.ts"]).map((e) => e.task), ["guards-selftests", "support-vitest"]);
    assert.deepEqual(afterMergePlan([], ["a"]), []);
});

test("письмо владельцу волны: какой набор, прогон, упавшие, что делать", () => {
    const m = afterMergeRedText({ label: "Справка: vitest", jobId: "j9", log: "/d/logs/j9.log", branches: ["dev/tr-x"], specs: ["a.spec.ts"] });
    assert.match(m, /После влива dev\/tr-x в staging соседний набор «Справка: vitest» на staging КРАСНЫЙ \(прогон j9, лог \/d\/logs\/j9\.log\)/);
    assert.match(m, /- a\.spec\.ts/);
    assert.match(m, /доделкой в своей ветке/);
});

import {regressionBatch, regressionRoute, AFTER_MERGE_DELAY} from "./after-merge-rules.mjs";

test("серия вливов ждёт последний коммит, старые и неуспешные задания не порождают регресс",()=>{
    const a={task:"merge",status:"ok",regressionPending:{at:100}};
    const b={...a,regressionPending:{at:300}};
    const jobs=[a,b,{...b,cancelled:true},{...b,status:"fail"},{...b,task:"commit"},{...b,regressionPending:undefined}];
    assert.deepEqual(regressionBatch(jobs,AFTER_MERGE_DELAY+299),[]);
    assert.deepEqual(regressionBatch(jobs,AFTER_MERGE_DELAY+300),[a,b]);
    assert.deepEqual(regressionBatch([{...b,regressionPending:{at:1,retryAt:100000}}],90000),[]);
});

test("общий регресс только на точном SHA, прогон на паузе не обходим",()=>{
    const sha="a".repeat(40), other="b".repeat(40);
    const route=(run,patch={})=>regressionRoute({sha,run,full:true,neighbors:true,...patch});
    assert.equal(route(null),"full");
    assert.equal(route(null,{full:false}),"neighbors");
    assert.equal(route(null,{full:false,neighbors:false}),"off");
    assert.equal(route(null,{preparing:true}),"wait");
    assert.equal(route({sha:other,status:"running"}),"wait");
    assert.equal(route({sha,paused:true}),"wait");
    for (const status of ["running","cancelled","done"])
        assert.equal(route({sha,status}),"existing");
    assert.equal(route({sha:other,status:"done",passed:true}),"full");
    assert.equal(route({sha:sha.slice(0,10),status:"done",passed:true}),"full");
    assert.equal(route({sha,status:"done",rerunOf:"fr1"}),"full");
    assert.equal(route({sha,status:"done",rerunOf:"fr1",coveredTotal:7}),"existing");
});
