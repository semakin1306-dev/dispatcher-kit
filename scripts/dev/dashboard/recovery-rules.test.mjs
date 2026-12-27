import { test } from "node:test";
import assert from "node:assert/strict";
import { technicalRetry, restoreReason, restoreViaChain } from "./recovery-rules.mjs";
import { tokenParts } from "./token-stats.mjs";
import { onceUsage } from "../runtimes/once-usage.mjs";

test("один повтор сетевого сбоя и только на прежнем вагоне", () => {
    const stations = { tests:["unit"], guards:[] };
    const j = { task:"unit", status:"fail", envFail:"network", pausedWave:"WV-1", pausedEpic:"e", pausedBranch:"a" };
    assert.equal(technicalRetry(j, stations), true);
    for (const patch of [{envRetryOf:"j0"}, {summary:"AssertionError"}, {task:"commit"}, {pipeline:true}, {cancelled:true}])
        assert.equal(technicalRetry({...j,...patch}, stations), false);
    const t = { kind:"slot", epic:"e", plannedBranch:"a" };
    assert.equal(restoreReason(j,t,"WV-1"), "");
    assert.ok(restoreReason(j,t,"WV-2"));
    assert.ok(restoreReason(j,{...t,plannedBranch:"b"},"WV-1"));
});

test("кеш Codex включён во вход, кеш Claude прибавляется отдельно", () => {
    for (const [runtime,type,expected] of [["codex","turn.completed",110],["claude","result",150]]) {
        const usage = { input_tokens:100, output_tokens:10, [runtime === "codex" ? "cached_input_tokens" : "cache_read_input_tokens"]:40 };
        const counts = onceUsage(runtime, JSON.stringify({type,usage}));
        assert.equal(tokenParts({...counts,runtime}).tokens,expected);
    }
    assert.equal(onceUsage("codex",""),null);
});

test("предварительная проверка кешируется только на неизменном коде и сбрасывается отказом", async () => {
    const { earlyState } = await import("./early-checks.mjs");
    const job = { tree:"s",task:"lint",status:"ok",fpStart:"a",fpEnd:"a" };
    const ready = jobs => earlyState(jobs,"s","lint","a").done;
    assert.equal(ready([job]),true);
    for (const patch of [{fpStart:"b"},{fpEnd:"c"},{tree:"q"},{task:"other"}]) assert.equal(ready([{...job,...patch}]),false);
    assert.equal(ready([job,{...job,status:"fail"}]),false);
});

test("после паузы строгий автопоезд сам выбирает станцию для прерванного автопрогона", () => {
    const automatic = { task:"parts", auto:true, pausedAt:1, status:"cancelled" };
    const slot = {kind:"slot"};
    assert.equal(restoreViaChain(automatic,slot,true),true);
    assert.equal(restoreViaChain(automatic,slot,false),false);
    assert.equal(restoreViaChain({...automatic,auto:false},slot,true),false);
    assert.equal(restoreViaChain({...automatic,pipeline:true},slot,true),false);
    assert.equal(restoreViaChain(automatic,{kind:"staging"},true),false);
});

import {scheduleTechnical,technicalState} from "./recovery-rules.mjs"
test("технический повтор не теряется в строгом маршруте и не ставится для другого кода",()=>{
    const t={key:"slot",kind:"slot",epic:"demo",exists:true,plannedBranch:"dev/a",fp:"v",wagon:"WV-0001"}
    const job={id:"j1",task:"unit",tree:t.key,epic:t.epic,factoryWave:t.wagon,status:"fail",envFail:"prepare",
        fpStart:t.fp,fpEnd:t.fp,auto:true}
    const stations={tests:["unit"],guards:[]}
    const schedule=j=>scheduleTechnical(j,stations,t,t.wagon,100)
    for (const change of [{auto:false},{factoryWave:"WV-0002"},{fpStart:"old"},{factoryStart:"a",factoryEnd:"b"},
        {force:true},{quarantine:true},{dry:true},{envRetryOf:"j0"},{summary:"AssertionError"},{cancelled:true}])
        assert.equal(schedule({...job,...change}),false)
    assert.equal(schedule(job),true)
    assert.equal(job.retryAt,15100)
    assert.equal(schedule(job),false)
    assert.equal(restoreViaChain(job,t,true),false)
    const saved=JSON.parse(JSON.stringify(job))
    assert.equal(technicalState(t,[saved]).waiting,true)
    assert.equal(technicalState({...t,wagon:"WV-0002"},[saved]),undefined)
    assert.equal(technicalState({...t,fp:"next"},[saved]),undefined)
    const retry={...job,id:"j2",retryAt:undefined,envRetryOf:job.id}
    assert.equal(technicalState(t,[saved,retry]).waiting,false)
    assert.equal(technicalState(t,[saved,retry,{...retry,id:"j3",status:"ok"}]),undefined)
})

test("отказ сверки снимка требует проверки, новый успешный прогон снимает остановку",()=>{
    const t={key:"slot",exists:true,fp:"v",wagon:"WV-0001"}
    const j={task:"unit",tree:t.key,auto:true,status:"fail",fpStart:"v",fpEnd:"v",factoryWave:t.wagon,envFail:"snapshot",factoryError:"диск"}
    assert.deepEqual(technicalState(t,[j]),{waiting:false,job:j})
    assert.equal(technicalState(t,[j,{...j,status:"ok",factoryError:undefined,envFail:undefined}]),undefined)
    assert.equal(technicalRetry({...j,envFail:"prepare"},{tests:["unit"],guards:[]}),false)
})

test("подготовка ревью после таймаута повторяется один раз, повреждение снимка и работа модели исключают повтор",async()=>{
    const {preparationRecovery}=await import("./review-scope.mjs")
    const {idleRoute}=await import("./idle.mjs")
    const t={key:"slot",kind:"slot",exists:true,hasCode:true,epic:"demo",fp:"v",wagon:"WV-0001",reviewDocs:"d",reviewScope:"p"}
    const j={id:"j1",task:"review",auto:true,reviewPreflight:true,status:"fail",endedAt:100000,tree:t.key,epic:t.epic,reviewWave:t.wagon,
        fpStart:t.fp,fpEnd:t.fp,preflightScope:"p",reviewDocs:"d",summary:"✗ Не удалось получить полный список файлов для аудита (ls-files, дважды истекло время ожидания Git)"}
    t.review=preparationRecovery(j,t)
    assert.equal(t.review.preflightRetryAt,160000)
    const input={t,silentOk:true,now:160000,lastJobEnd:j.endedAt}
    assert.equal(idleRoute({...input,now:159999}).act,"")
    assert.equal(idleRoute(input).act,"chain")
    for (const patch of [{busy:true},{live:true},{ownerQ:true}]) assert.equal(idleRoute({...input,...patch}).act,"")
    assert.match(preparationRecovery({...j,preflightRetryOf:"j0"},t).preflightBlock,/Проверьте доступ/)
    const delta="✗ Flash — нет проверенной разницы с j2. "
    assert.equal(preparationRecovery({...j,summary:delta+"Истекло время сравнения снимков"},t).preflightRetryAt,160000)
    assert.match(preparationRecovery({...j,summary:delta+"Снимок изменён"},t).preflightBlock,/Сверьте/)
    for (const patch of [{reviewInvoked:true},{flashReservation:"f"},{review:{verdict:"ЗА"}},{cancelled:true},{reviewWave:"WV-0002"},{fpEnd:"old"},{preflightScope:"old"}])
        assert.deepEqual(preparationRecovery({...j,...patch},t),{})
})
