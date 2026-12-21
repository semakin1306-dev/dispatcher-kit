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
