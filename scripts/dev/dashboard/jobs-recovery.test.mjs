import {test,after} from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"jobs-recovery-"))
process.env.DASH_DATA=tmp
process.env.DASH_KEEP_JOBS="2"
delete process.env.DASH_DRY
await import("./wiring.mjs")
const {S}=await import("./state.mjs")
const {loadJobs,jobList,keepLastJobs}=await import("./jobs.mjs")
const {flushRuns,loadRuns,runsSeen}=await import("./runner.mjs")
const {RUNS_JSONL}=await import("./config.mjs")
const {loadInbox}=await import("./inbox.mjs")
loadInbox()
after(()=>{
    clearTimeout(S.saveTimer)
    fs.rmSync(tmp,{recursive:true,force:true})
})
const history=patch=>[
    {id:"j1",tree:"x",status:"fail",...patch},
    {id:"j2",tree:"y",status:"ok"},
    {id:"j3",tree:"x",status:"ok"},
    {id:"j4",tree:"z",status:"ok"},
    {id:"j5",tree:"z",status:"ok"},
]
test("окно истории не отрезает отложенную доставку и её последующий перепрогон",()=>{
    for(const patch of [{resultPending:true},{reviewPending:true},{status:"running"},{retryAt:42},{pausedAt:1},{}]){
        loadJobs(history(patch))
        const cards=Object.keys(patch).length ? [] : [{kind:"result",jobs:["j1"]}]
        const seen=new Map(jobList().map(j=>[j.id,"сохранён"]))
        keepLastJobs(2,cards,seen)
        assert.deepEqual(jobList().map(j=>j.id),["j1","j3","j4","j5"])
        assert.deepEqual([...seen.keys()],["j1","j3","j4","j5"])
        Object.assign(jobList()[0],{reported:true,requeued:true,status:"fail"})
        keepLastJobs(2,cards,seen)
        assert.deepEqual(jobList().map(j=>j.id),["j4","j5"])
    }
})
test("после старта сохраняется прерванная очередь и ожидание машины в пределах срока и попыток",async()=>{
    const {markBootInterrupted}=await import("./restart-rules.mjs")
    const {INFRA_TRIES}=await import("./host-health.mjs")
    const queuedAt=Date.now()
    for (const [patch,keep] of [
        [{status:"queued"},true],
        [{infra:"timeout"},true],
        [{infra:"timeout",infraTry:INFRA_TRIES},false],
        [{status:"queued",queuedAt:queuedAt-7*3600e3},false],
        [{pausedAt:1,queuedAt:queuedAt-7*3600e3},true],
    ]) {
        loadJobs(markBootInterrupted(history({queuedAt,...patch})).runs)
        keepLastJobs(2)
        assert.deepEqual(jobList().map(j=>j.id),keep ? ["j1","j3","j4","j5"] : ["j4","j5"])
    }
})
test("неудачная запись журнала сохраняет очередь в памяти, после восстановления читается последний статус",()=>{
    assert.equal(path.dirname(RUNS_JSONL),tmp)
    fs.mkdirSync(RUNS_JSONL)
    loadJobs(history({resultPending:true}))
    runsSeen.clear()
    flushRuns()
    assert.equal(runsSeen.size,0)
    assert.equal(jobList().length,5)
    fs.rmdirSync(RUNS_JSONL)
    flushRuns()
    assert.equal(loadRuns()[0].resultPending,true)
    jobList()[0].reported=true
    delete jobList()[0].resultPending
    flushRuns()
    const rows=loadRuns()
    assert.equal(rows.length,5)
    assert.equal(rows[0].reported,true)
    assert.ok(!rows[0].resultPending)
    assert.equal(jobList().length,2)
})

test("общий регресс переживает сокращение истории без хранения всех заданий staging",()=>{
    loadJobs(history({task:"merge",status:"ok",regressionPending:{at:1}}))
    keepLastJobs(2)
    assert.deepEqual(jobList().map(j=>j.id),["j1","j4","j5"])
    delete jobList()[0].regressionPending
    keepLastJobs(2)
    assert.deepEqual(jobList().map(j=>j.id),["j4","j5"])
})

test("после перезапуска и сокращения журнала автовлив помнит отказ только для прежней пары ревизий",async()=>{
    const {failedCandidate}=await import("./auto-merge-rules.mjs")
    const pin={branch:"dev/slot",source:"a",base:"b"}
    const failed={tree:"staging",id:"j11",slot:"slot",task:"merge",status:"fail",auto:true,actionPin:pin,
        mergeCandidate:{...pin,tree:"t",status:"failed"}}
    const other=[12,13,14,15].map(n=>({tree:"staging",id:"j"+n,status:"ok",task:"test"}))
    loadJobs([failed,...other])
    flushRuns()
    loadJobs(loadRuns())
    keepLastJobs(2)
    assert.deepEqual(jobList().map(j=>j.id),["j11","j14","j15"])
    assert.equal(failedCandidate(jobList(),"slot",pin),"j11")
    assert.equal(failedCandidate(jobList(),"slot",{...pin,base:"new"}),undefined)
    assert.equal(failedCandidate(jobList(),"slot",{...pin,source:"new"}),undefined)
    loadJobs([...jobList(),{...failed,id:"j16",auto:false,status:"ok",mergeCandidate:{...pin,status:"ok"}}])
    keepLastJobs(2)
    assert.deepEqual(jobList().map(j=>j.id),["j15","j16"])
})
