import test from "node:test";
import assert from "node:assert/strict";
import { reviewCosts } from "./review-costs.mjs";

test("расход учитывает кэш, разные волны и фрагменты, первый проход до окна, пропуски и дубли",()=>{
    const a={at:1,epic:"e",key:"t",wave:"w",jobId:"j1",runtime:"codex",type:"agent.service",purpose:"review-A",measured:true,in:100,cr:70,out:3};
    const b={...a,at:2,jobId:"j2",continued:true,callId:"b"};
    assert.deepEqual(reviewCosts([a,b,b,{...b,callId:"c",measured:false},{...a,at:3,wave:"v"},{...a,at:4,epic:"q"}],2,"e"),
        {calls:3,repeats:2,tokens:66,repeatTokens:33,unknown:1,continued:2,clean:0,waves:2});
});

test("один номер ревью не смешивает две модели и не превращает отсутствующий замер в ноль",async()=>{
    const {reviewTraffic}=await import("./review-costs.mjs")
    const f={type:"review.flash.request",at:1,epic:"e",tree:"t",id:"j9",model:"flash",previous:"j7",chars:900,fullChars:5000}
    const a={...f,type:"review.request",model:"astra",reviewer:"A",previous:"j6"}
    const u={type:"agent.service",at:2,epic:"e",key:"t",jobId:"j9",runtime:"opencode",model:"flash",purpose:"review-flash",measured:true,in:92,out:8}
    const v={...u,runtime:"codex",model:"astra",purpose:"review-A",cr:75}
    const {providers,requests}=reviewTraffic([f,u,a,v,{...f,id:"j10"},{...u,epic:"x"}],1,"e")
    assert.deepEqual(providers.map(p=>p.tokens),[100,25])
    assert.deepEqual(requests.map(r=>[r.previous,r.tokens]),[["j7",null],["j6",25],["j7",100]])
})
