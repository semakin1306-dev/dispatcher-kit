import {test} from "node:test"
import assert from "node:assert/strict"
import {slotHistory} from "./slot-history.mjs"

test("история слота объединяет ход автора, линт, вердикт и повторы, не подмешивает другие эпики",()=>{
    const slot={key:"t",epic:"demo"}
    const turn={type:"agent.turn",turnId:"a",key:"t",epic:"demo",at:8000,sec:6,ok:true,edits:2,brief:"[блок] СВОДКА: Исправлено token=abc"}
    const job={tree:"t",epic:"demo",id:"j1",task:"lint",status:"ok",startedAt:3000,endedAt:4000}
    const jobs=[job,{...job,id:"j2",startedAt:5000,endedAt:6000,task:"review",status:"fail",review:{verdict:"ВОПРОСЫ"}},
        {...job,tree:"other"},{...job,status:"queued"},{...job,epic:"past"}]
    const events=[turn,turn,{...turn,key:"b"},{...turn,epic:"past"},{...turn,type:"agent.service"},
        {...turn,turnId:"b",at:9000,sec:1,ok:false,findingIds:["x"]}]
    const {rows,total}=slotHistory(slot,jobs,events)
    assert.equal(total,4)
    assert.deepEqual(rows.map(x=>x.id||x.label),["Правки по ревью","j2","j1","Работа с кодом"])
    assert.equal(rows[1].verdict,"ВОПРОСЫ")
    assert.equal(rows[3].startedAt,2000)
    assert.equal(rows[3].summary,"Исправлено token=***")
    assert.deepEqual(slotHistory(slot,jobs,events,2).rows,rows.slice(0,2))
})

test("история не ограничена последними восемью запусками",()=>{
    const jobs=Array.from({length:85},(_,i)=>({id:"j"+i,tree:"s",startedAt:100+i,status:"ok",task:"lint"}))
    assert.equal(slotHistory({key:"s"},jobs,[]).rows.length,40)
    assert.equal(slotHistory({key:"s"},jobs,[],120).rows.at(-1).id,"j0")
})

test("расход автора и всех попыток Sol совпадает с бюджетом даже на первой странице",()=>{
    const slot={key:"s",epic:"demo"}
    const turn={key:"s",at:100,type:"agent.turn",runtime:"codex",in:550639,cr:512405,cw:10,out:5380,measured:true}
    const call={...turn,type:"agent.service",purpose:"review-A",jobId:"j9",callId:"x",in:847050,cr:759707,cw:0,out:3800}
    const job={id:"j9",tree:"s",task:"review",startedAt:110,status:"fail"}
    const events=[turn,call,call,{...call,callId:"y",runtime:"claude",in:40,cw:5,out:2},
        {...call,callId:"z",key:"other"},{...call,callId:"p",purpose:"probe"}]
    const {rows,totals}=slotHistory(slot,[job],events,1)
    assert.equal(rows[0].usage.spent,91143+47)
    assert.equal(rows[0].usage.calls,2)
    assert.deepEqual(totals,{agent:43614,review:91190,missing:0})
    assert.equal(slotHistory(slot,[job],events).rows[1].usage.read,512405)
})

test("нет замера, частичный расход и отказ до модели различимы",()=>{
    const job={id:"j1",task:"review",tree:"s",status:"fail"}
    const call={key:"s",jobId:"j1",type:"agent.service",purpose:"review-A",runtime:"codex",in:20,out:5}
    const list=[job,{...job,id:"j2"},{...job,id:"j3",reviewPreflight:true},{...job,id:"j4",task:"lint"}]
    const {rows,totals}=slotHistory({key:"s"},list,[call,{...call,measured:false}])
    assert.equal(rows[0].usage.missing,1)
    assert.equal(rows[1].usage,null)
    assert.equal(rows[2].usage.spent,0)
    assert.equal(rows[3].usage,undefined)
    assert.deepEqual(totals,{agent:0,review:25,missing:2})
})
