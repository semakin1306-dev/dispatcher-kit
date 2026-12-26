// token-stats.test.mjs — сводка токенов по слоту за окно: сумма, контекст на ход, отбор по времени.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_WINDOW_DAYS, shortTokens, tokenStatsOf, tokenParts } from "./token-stats.mjs";
import { charge } from "./token-budget.mjs";

const now = 1_800_000_000_000;
const ev = (key, at, x) => ({ type: "agent.turn", key, at, ...x });

test("разбор исключений — оба формата кеша дают одинаковую статистику и расход бюджета", () => {
    for (const fields of [{cr:70,cw:5},{cacheRead:70,cacheWrite:5},{cacheRead:70,cacheWrite:5,cr:0,cw:0}]) {
        const e = {type:"agent.service",key:"orch",purpose:"orch-exception",at:now,measured:true,runtime:"codex",in:100,out:10,...fields};
        const p = tokenParts(e);
        assert.deepEqual(p,{in:25,out:10,cr:70,cw:5,tokens:110});
        const {total} = tokenStatsOf([e],now);
        assert.equal(total.in + total.out + total.cw,charge(e.runtime,e));
        assert.equal(total.tokens,110);
        assert.equal(total.cr,70);
    }
    assert.deepEqual(tokenParts({runtime:"opencode",in:25,out:10,cacheRead:70,cacheWrite:5}),{in:25,out:10,cr:70,cw:5,tokens:110});
});

test("сумма и контекст по слоту, чужие события и старое окно — мимо", () => {
    const s = tokenStatsOf([
        ev("s1", now - 1000, { in: 10, out: 2, cr: 100, cw: 0, ctx: 120 }),
        ev("s1", now - 2000, { in: 5, out: 1, cr: 50, cw: 0, ctx: 90 }),
        ev("s2", now - 3000, { in: 7, out: 0, cr: 0, cw: 0, ctx: 10 }),
        ev("s1", now - (TOKEN_WINDOW_DAYS + 1) * 86400e3, { in: 999, out: 999, cr: 999, cw: 999, ctx: 9999 }),
        { type: "agent.stale", key: "s1", at: now, in: 999 },
    ], now);
    assert.equal(s.byKey.s1.turns, 2);
    assert.equal(s.byKey.s1.tokens, 10 + 2 + 100 + 5 + 1 + 50);
    assert.equal(s.byKey.s1.ctxMax, 120);
    assert.equal(s.byKey.s1.ctxAvg, 105);
    assert.equal(s.byKey.s2.tokens, 7);
    assert.equal(s.total.turns, 3);
    assert.equal(s.days, TOKEN_WINDOW_DAYS);
});

test("число токенов коротко, без ложной точности", () => {
    assert.equal(shortTokens(0), "0");
    assert.equal(shortTokens(999), "999");
    assert.equal(shortTokens(12_300), "12,3 тыс.");
    assert.equal(shortTokens(4_560_000), "4,6 млн");
    assert.equal(shortTokens(2_100_000_000), "2,1 млрд");
});

test("состояние последнего хода не затирают более ранний отчёт и служебный вызов", () => {
    const s = tokenStatsOf([ev("s1",now-10,{wave:"WV-1001",ok:false}),ev("s1",now-20,{wave:"WV-1001",ok:true}),
        {type:"agent.service",key:"s1",at:now,ok:true,wave:"WV-1001"}],now);
    assert.deepEqual(s.byKey.s1.lastTurn,{wave:"WV-1001",at:now-10,ok:false});
});

test("внешний чат — дельта счётчиков, дубли, сброс и отсутствие данных", async () => {
    const {externalUsage} = await import("./token-stats.mjs");
    const line = (ms,n) => JSON.stringify({timestamp:new Date(ms),payload:{type:"token_count",info:{
        total_token_usage:{input_tokens:n*10,cached_input_tokens:n*8,output_tokens:n}}}});
    const a = [line(1,1),line(3,3),line(4,3),line(9,8)];
    const s = await externalUsage(a,2,5);
    assert.deepEqual(s,{input:20,cached:16,output:2,charged:6,samples:1,last:4,incomplete:false});
    assert.equal((await externalUsage([...a,line(5,1)],2,5)).incomplete,true);
    assert.equal((await externalUsage([],2,5)).incomplete,true);
});
