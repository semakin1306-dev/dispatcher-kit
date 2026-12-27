import test from "node:test"
import assert from "node:assert/strict"
import { automaticResults } from "./automatic-results.mjs"
import { dependencyPreviews } from "./dependency-preview.mjs"

const red={tree:"p1",id:"a",task:"tests",input:"src",fpStart:"v",fpEnd:"v",status:"fail"}
const green={...red,id:"b",status:"ok",code:0}
const select=(...jobs)=>automaticResults("p1",["a","b"],jobs,"v")

test("автор получает одно актуальное падение на снимок, зелёный повтор закрывает его",()=>{
    assert.deepEqual(select(red,{...red,id:"b"}).ready,["b"])
    assert.deepEqual(select(red,green).ready,[])
    for (const change of [{input:"docs"},{reviewDocs:"new"},{factoryWave:"WV-0002"},{tree:"p2"},
        {fpStart:"x"},{fpEnd:"y"},{shard:1},{skipped:true},{dry:true},{code:1},{cancelled:true}])
        assert.deepEqual(select(red,{...green,...change}).ready,["a"])
    assert.deepEqual(select({...red,reported:true}).ready,[])
    assert.deepEqual(select({...red,fpStart:"old"}).ready,[])
})
test("ошибки среды и незавершённое ревью остаются в пульте, не закрывают падение",()=>{
    for (const change of [{infra:true},{envFail:true},{task:"review"},{fpEnd:"x"}])
        assert.deepEqual(select(red,{...red,id:"b",...change}),{ready:["a"],held:["b"]})
    assert.deepEqual(select({...red,task:"review",review:{verdict:"ПРОТИВ"}}).ready,["a"])
})

test("проверка зависимостей повторяется один раз на временном сбое и не пересекается сама с собой",async()=>{
    let time=0,calls=0
    const slot={key:"p1",fp:"v"}, dep={key:"p2",fp:"w"}, events=[]
    const cache=dependencyPreviews(()=>time)
    const run=()=>cache.run(slot,[dep],async()=>{
        calls++
        if (calls<=2) throw Object.assign(Error("сеть"),{code:"ETIMEDOUT"})
        return {ok:true}
    },e=>events.push(e))
    await Promise.all([run(),run()])
    time=59999
    await run()
    assert.equal(calls,1)
    time++
    await run()
    time+=60001
    await run()
    assert.equal(calls,2)
    assert.deepEqual(events.map(e=>e.retryAt),[60000,0])
    dep.fp="changed"
    await run()
    await run()
    slot.reviewDocs="edited"
    await run()
    assert.equal(calls,4)
    assert.ok(events.at(-1).ok)
})
test("ошибка кода или отсутствие поддержки не вызывает цикл проверки",async()=>{
    for (const result of [null,{ok:false,why:"ошибка типов"}]) {
        let calls=0
        const cache=dependencyPreviews()
        for (let i=0;i<3;i++) await cache.run({key:"x"},[],()=>{calls++;return result},()=>{})
        assert.equal(calls,1)
    }
})

import { deferredFailures } from "./automatic-results.mjs"
import { guardReason } from "./digest.mjs"
test("возврат из карточки сверяет код, вагон и источник прогона",()=>{
    const t={key:"p1",wagon:"WV-0001",fp:"v",exists:true}
    const j={...red,auto:true,factoryWave:t.wagon}
    assert.deepEqual(deferredFailures(t,["a"],[j]),["a"])
    for(const change of [{auto:false},{factoryWave:"WV-0002"},{fpEnd:""},{reported:true},{infra:true},
        {retryAt:10},{factoryStart:"a",factoryEnd:"b"}])
        assert.deepEqual(deferredFailures(t,["a"],[{...j,...change}]),[])
    assert.deepEqual(deferredFailures(t,["a"],[j,{...j,...green}]),[])
    assert.deepEqual(deferredFailures({...t,verdict:{merged:true}},["a"],[j]),[])
})
test("сообщение автору содержит путь из упавшего гарда, не соседние проверки",()=>{
    const line="• src/test.ts:6: неверный импорт"
    const log=["[guard:prev] OK","• prev.ts","[guard:one] FAIL",line,"подсказка","КРАСНЫЙ шаг 3/4: guard:one (код 1)"]
    assert.equal(guardReason(log),line)
    assert.equal(guardReason(log.slice(0,-1)),"")
})

test("после выдачи бюджета на повтор автор получает только открытый вердикт с той же волны",async()=>{
    const {deferredReview}=await import("./automatic-results.mjs")
    const t={key:"p1",wagon:"WV-0001",fp:"v",exists:true,review:{jobId:"a",fresh:true,verdict:"ВОПРОСЫ"}}
    const j={...red,auto:true,task:"review",reviewWave:t.wagon,review:t.review}
    assert.deepEqual(deferredReview(t,"a",[j]),["a"])
    assert.deepEqual(deferredReview(t,"b",[j]),[])
    assert.deepEqual(deferredReview(t,"a",[j,{...j,id:"b"}]),[])
    assert.deepEqual(deferredReview({...t,review:{...t.review,fresh:false}},"a",[j]),[])
    const updated={...t,review:{...t.review,fresh:false,pendingFeedback:true}}
    assert.deepEqual(deferredReview(updated,"a",[j]),["a"])
    assert.deepEqual(deferredReview(updated,"a",[{...j,fpEnd:"other"}]),[])
    assert.deepEqual(deferredReview(updated,"a",[{...j,reported:true}]),[])
    assert.deepEqual(deferredReview({...updated,review:{...updated.review,verdict:"ЗА"}},"a",[j]),[])
    for(const change of [{reported:true},{fpEnd:"old"},{reviewWave:"WV-0002"},{auto:false}])
        assert.deepEqual(deferredReview(t,"a",[{...j,...change}]),[])
})

test("после переноса непереданные замечания доходят без сброса квоты и без повторной доставки",async()=>{
    const {feedbackCheckpoint,deferredReview}=await import("./automatic-results.mjs")
    const t={key:"p1",wagon:"WV-0001",fp:"v",exists:true,review:{jobId:"a",fresh:false,pendingFeedback:true,verdict:"ВОПРОСЫ"}}
    const j={...red,auto:true,task:"review",reviewWave:t.wagon,review:t.review}
    const policy={astraWaves:[t.wagon]}
    const select=(tree,p)=>deferredReview(tree,feedbackCheckpoint(tree,p),[j])
    assert.deepEqual(select(t,policy),["a"])
    assert.deepEqual(select(t,{}),[])
    assert.deepEqual(select(t,{...policy,reviewAfter:{[t.wagon]:"b"}}),[])
    for(const r of [{reported:true},{pendingFeedback:false},{verdict:"ЗА"}])
        assert.deepEqual(select({...t,review:{...t.review,...r}},policy),[])
    assert.deepEqual(select({...t,fp:"changed"},policy),[])
    assert.deepEqual(select({...t,wagon:"WV-0002"},policy),[])
})

test("карточку сорванной сверки закрывает только вердикт по тем же коду и плану",()=>{
    const failed={...red,task:"review",reviewScope:"s",reviewDocs:"d",reviewWave:"WV-0001"}
    const verdict={...failed,id:"b",reported:true,review:{verdict:"ВОПРОСЫ"}}
    assert.deepEqual(select(failed,verdict),{ready:[],held:[]})
    for (const change of [{reviewScope:"t"},{reviewDocs:"e"},{reviewWave:"WV-0002"},{fpEnd:"x"},
        {review:null},{infra:true},{cancelled:true},{status:"running"}])
        assert.deepEqual(select(failed,{...verdict,...change}).held,["a"])
})

test("после перезапуска без полного снимка итог привязан к своей ветке, эпику и волне",async()=>{
    const {deferredFailures}=await import("./automatic-results.mjs")
    const t={key:"p1",exists:true,epic:"demo",branch:"dev/a",wave:"wv-0002",fp:"v"}
    const j={...red,auto:true,epic:"demo",resultBranch:t.branch,resultWave:"WV-0002"}
    const restored=patch=>deferredFailures(t,[j.id],[{...j,...patch}])
    assert.deepEqual(restored({}),[j.id])
    for(const patch of [{resultWave:"WV-0001"},{resultBranch:"dev/b"},{epic:"other"},{factoryStart:"x"},{factoryError:"нет снимка"}])
        assert.deepEqual(restored(patch),[])
    assert.deepEqual(select({...red,factoryError:"диск"}),{ready:[],held:["a"]})
})
