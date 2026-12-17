import test from "node:test"
import assert from "node:assert/strict"
import {evidence, mergeEvidence, repairInfra, usable, infrastructureOnly} from "./quarantine-parts.mjs"
import {runView} from "./full-run-rules.mjs"
const f="x.spec.ts", job={id:"j8",status:"ok",endedAt:8}
const fixture=()=>[{[f]:{since:1,active:true,green:7,last:7,exits:0}},{[f]:Array.from({length:7},(_,i)=>({job:"j"+(i+1),at:i+1,ok:true}))}]
test("восьмой успех закрывает карточку один раз, сводка не дублирует",()=>{
  const [q,h]=fixture()
  const e=evidence(job,"jest","PASS x.spec.ts\nPASS x.spec.ts\nPASS y.spec.ts",q)
  assert.equal(e.length,1)
  assert.deepEqual(mergeEvidence(q,h,e).closed,[f])
  assert.equal(mergeEvidence(q,h,e).added,0)
  assert.equal(q[f].active,false)
  const r=runView({order:["a"],parts:{a:{jobs:["j8"]}}},new Map([["j8",{...job,quarantineClosed:[f]}]]))
  assert.equal(r.quarantineClosed,1)
})
test("обрыв и смена снимка не влияют, FAIL имеет приоритет",()=>{
  for (const fields of [{status:"interrupted"},{status:"fail",code:130},{infra:true},{envFail:"memory"},{hung:true},{timedOut:2},{cancelled:true},{fpStart:"a",fpEnd:"b"}])
    assert.equal(usable({...job,...fields}),false)
  const [q,h]=fixture()
  mergeEvidence(q,h,evidence({...job,status:"fail"},"jest","PASS x.spec.ts\nFAIL x.spec.ts",q))
  assert.equal(q[f].green,0)
  assert.equal(q[f].active,true)
})
test("сбой базы исключается по файлу, смешанное падение остаётся",()=>{
  const log="FAIL x.spec.ts\n  ● a\n    error: система баз данных запускается\n"
  assert.deepEqual([...infrastructureOnly(log+"FAIL y.spec.ts\n  ● b\n    expect(false)")],[f])
  assert.equal(infrastructureOnly(log+"  ● b\n    expect(false)").size,0)
  const [q,h]=fixture()
  q[f].lastFail=1
  h[f][0].ok=false
  assert.deepEqual(repairInfra(q,h,()=>log,10).closed,[f])
  assert.equal(h[f].length,6)
})
