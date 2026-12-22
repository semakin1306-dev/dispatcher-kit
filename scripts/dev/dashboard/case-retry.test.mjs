import {test} from "node:test"
import assert from "node:assert/strict"
import {singleFailedCase} from "./case-retry.mjs"

const job={tree:"t",task:"jest",factoryWave:"WV-4",input:"a.spec.ts",retryOf:"old"}
const failed={...job,id:"old",status:"fail",fpStart:"first",fpEnd:"first"}
const parsed={failed:["a.spec.ts"],names:["API › цена [1] (.*)"]}
const probe=(x={},p=parsed,j=job)=>singleFailedCase(j,[{...failed,...x}],()=>p,()=>"log",()=>"/tools/probe")
test("диагностика одного кейса передаёт заголовок как данные",()=>{
    const r=probe()
    assert.equal(r.from,"old")
    assert.equal(Buffer.from(r.encoded,"base64url").toString(),"API цена [1] (.*)")
})
test("неоднозначность, другая волна и сбой среды оставляют обычный прогон",()=>{
    for(const x of [{tree:"other"},{status:"ok"},{factoryWave:"WV-3"},{fpEnd:"changed"},{cancelled:true},{infra:true},{envFail:"memory"}])
        assert.equal(probe(x),null)
    for(const x of [{names:[]},{names:["a","b"]},{names:["Test suite failed to run"]},{failed:["a","b"]}])
        assert.equal(probe({},{...parsed,...x}),null)
    assert.equal(probe({},parsed,{...job,input:"a|b"}),null)
})
test("адресный файл получает своё окружение, остальные делятся без повторов",async()=>{
    const {suiteBatches}=await import("./case-retry.mjs")
    const split=({file})=>file==="b"
    assert.deepEqual(suiteBatches("jest",["a","b","a","c","d"],2,split),[["b"],["a","c"],["d"]])
    assert.deepEqual(suiteBatches("jest",["b"],25,split),[["b"]])
    assert.deepEqual(suiteBatches("jest",[],25),[])
})
