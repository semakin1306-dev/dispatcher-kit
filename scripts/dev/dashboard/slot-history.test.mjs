import {test} from "node:test"
import assert from "node:assert/strict"
import {slotHistory} from "./slot-history.mjs"
import {ASTRA,FLASH} from "./flash.mjs"
import {historySignature,workload} from "./ui/now-rules.js"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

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

test("раздельная история не складывает Flash и Codex даже для одной проверки",()=>{
    const slot={key:"s",epic:"demo"}
    const job={id:"j1",task:"review",status:"ok",tree:"s",endedAt:123}
    const e={key:"s",at:100,type:"agent.service",runtime:"codex",purpose:"review-A",jobId:"j1",in:200,cr:100,out:20,measured:true}
    const log=[e,{...e,runtime:"opencode",purpose:"review-flash"}]
    const {totals,rows}=slotHistory(slot,[job],log,40,true)
    assert.equal(totals.byProvider.Codex.review,120)
    assert.equal(totals.byProvider.Flash.review,220)
    assert.equal(rows[0].usage.spent,undefined)
    assert.equal(rows[0].usage.byProvider.Flash.spent,220)
    assert.equal(rows[0].label,"Ревью · Flash → Astra")
})

const reviewJob={id:"j1",task:"review",tree:"s",epic:"demo",label:"Ревью: независимый ревьюер "+ASTRA,status:"fail"}
const screen={key:"s",epic:"demo",type:"agent.service",purpose:"review-flash",model:FLASH,jobId:"j1",runtime:"opencode",in:90,out:10}
const final={...screen,purpose:"review-A",model:ASTRA,runtime:"codex"}
const reviewRow=(patch,events=[])=>slotHistory({key:"s",epic:"demo"},[{...reviewJob,...patch}],events,40,true).rows[0]

test("при возврате Flash история показывает его замечания и расход, даже если в очереди была указана Astra",()=>{
    const row=reviewRow({requiresFlash:true,flashOnly:true,flashGate:{status:"red"},review:{verdict:"ВОПРОСЫ"}},
        [screen,{...final,epic:"other"},{...final,key:"other"},{...final,jobId:"j2"}])
    assert.equal(row.label,"Ревью · Flash")
    assert.equal(row.reviewStatus,"ВОПРОСЫ")
    assert.equal(row.usage.byProvider.Flash.spent,100)
    assert.equal(row.usage.byProvider.Codex,undefined)
    assert.equal(reviewJob.label,"Ревью: независимый ревьюер "+ASTRA)
})

test("старые проверки без признака этапа восстанавливаются по голосам или вызовам, без угадывания по задаче",()=>{
    const votes=[{name:"F",model:FLASH,verdict:"ВОПРОСЫ"},{name:"A",model:ASTRA,skipped:true}]
    const row=reviewRow({review:{verdict:"ВОПРОСЫ",votes}})
    assert.equal(row.label,"Ревью · Flash")
    assert.equal(row.usage,null)
    assert.equal(reviewRow({},[screen,{...final,purpose:"visual"}]).label,"Ревью · Flash")
    assert.equal(reviewRow({},[final]).label,"Ревью · Astra")
    assert.equal(reviewRow({},[{...final,model:"другая"}]).label,"Ревью · другая")
    assert.equal(reviewRow({}).label,"Ревью")
    assert.equal(reviewRow({review:{verdict:"ВОПРОСЫ"}}).label,"Ревью")
})

test("после зелёного Flash отличаем допуск к Astra, фактическое ревью и арбитраж",()=>{
    const green={requiresFlash:true,flashGate:{status:"green"},flashReservation:"f"}
    assert.equal(reviewRow(green,[screen]).label,"Ревью · Flash")
    const row=reviewRow({...green,reviewInvoked:true,status:"ok",review:{verdict:"ЗА"}},[screen,final])
    assert.equal(row.label,"Ревью · Flash → Astra")
    assert.equal(row.reviewStatus,"ЗА")
    assert.equal(reviewRow({...green,reviewInvoked:true}).label,row.label)
    const dispute={...green,flashGate:{status:"disputed"},reviewInvoked:true}
    assert.equal(reviewRow(dispute,[final]).label,"Ревью · Astra")
    const saved=reviewRow({...green,flashResumedFrom:"j0",flashOnly:true,flashGate:{status:"red"},review:{verdict:"ВОПРОСЫ"}})
    assert.equal(saved.label,"Ревью · сохранённый ответ Flash")
    assert.equal(saved.usage.calls,0)
})

test("остановка до вызова, незамеренный вызов без вердикта и отмена различимы",()=>{
    const blocked=reviewRow({requiresFlash:true,reviewPreflight:true})
    assert.equal(blocked.label,"Ревью · без вызова модели")
    assert.equal(blocked.reviewStatus,"Не запущено")
    assert.equal(blocked.usage.calls,0)
    const failed=reviewRow({requiresFlash:true},[{...screen,measured:false}])
    assert.equal(failed.label,"Ревью · Flash")
    assert.equal(failed.reviewStatus,"Без вердикта")
    assert.equal(failed.usage.byProvider.Flash.missing,1)
    assert.equal(reviewRow({queuedAt:123,status:"cancelled"}).reviewStatus,"Снято")
})

test("первая отрисовка и обновление страницы согласованы с историей после удаления голосов из краткого ответа",async t=>{
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"slot-history-"))
    t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
    process.env.DASH_DATA=tmp
    process.env.DASH_DRY="1"
    const {publicJob}=await import("./runner.mjs")
    const job={...reviewJob,requiresFlash:true}
    const signature=patch=>historySignature("demo",{},[publicJob({...job,endedAt:120,...patch}),{task:"lint",id:"j2",endedAt:140}],40)
    const first={flashOnly:true}
    assert.notEqual(signature(first),signature({...first,review:{verdict:"ВОПРОСЫ"}}))
    assert.notEqual(signature(first),signature({reviewInvoked:true}))
    for (const [phase,expected] of [
        [{status:"queued"},"Ревью"],
        [{status:"running",reviewPreflight:true},"Ревью · подготовка"],
        [{status:"running",flashReservation:"f"},"Ревью · Flash"],
        [{status:"running",flashGate:{status:"green"}},"Ревью · подготовка Astra"],
        [{status:"running",flashGate:{status:"green"},reviewInvoked:true},"Ревью · Astra"],
        [{review:{verdict:"ВОПРОСЫ",votes:[{name:"F",model:FLASH,verdict:"ВОПРОСЫ"}]}},"Ревью · Flash"],
        [{flashGate:{status:"green"},reviewInvoked:true},"Ревью · Flash → Astra"],
        [{reviewPreflight:true},"Ревью · без вызова модели"]
    ]) {
        const source={...job,...phase}
        const brief=publicJob(source)
        assert.equal(brief.label,expected)
        assert.equal(brief.review?.votes,undefined)
        assert.equal(publicJob(source,true).label,expected)
        assert.equal(workload([brief]).jobs[0].label,expected)
        if (source.status==="fail") {
            assert.equal(brief.label,reviewRow(source).label)
            assert.equal(brief.reviewStatus,reviewRow(source).reviewStatus)
        }
        assert.equal(source.label,job.label)
    }
})
