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
