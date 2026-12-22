import test from "node:test";
import assert from "node:assert/strict";
import { reviewCosts } from "./review-costs.mjs";

test("расход учитывает кэш, разные волны и фрагменты, первый проход до окна, пропуски и дубли",()=>{
    const a={at:1,epic:"e",key:"t",wave:"w",jobId:"j1",runtime:"codex",type:"agent.service",purpose:"review-A",measured:true,in:100,cr:70,out:3};
    const b={...a,at:2,jobId:"j2",continued:true,callId:"b"};
    assert.deepEqual(reviewCosts([a,b,b,{...b,callId:"c",measured:false},{...a,at:3,wave:"v"},{...a,at:4,epic:"q"}],2,"e"),
        {calls:3,repeats:2,tokens:66,repeatTokens:33,unknown:1,continued:2,clean:0,waves:2});
});
