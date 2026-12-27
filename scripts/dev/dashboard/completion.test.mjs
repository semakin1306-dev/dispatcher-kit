import test from "node:test"
import assert from "node:assert/strict"
import { completionPlan, completionDecision, dependencyCycle, issueBarrier, replayRoute } from "./completion.mjs"

const q="\x60\x60\x60"
const plan="## Сохранение\nНельзя потерять запись.\n"
const reply=q+"dispatcher-reply j7\nrc-j5-2 ИСПРАВЛЕНО: проверил после записи\n"+q+"\n"
test("предмет ревью сохраняет всё кроме корректного отдельного журнала ответов",()=>{
    assert.equal(completionPlan(plan+"\n"+reply),completionPlan(plan))
    assert.equal(completionPlan(plan+reply.replace("ИСПРАВЛЕНО","ОТКРЫТО")),completionPlan(plan))
    assert.notEqual(completionPlan(plan+"Изменить срок\n"+reply),completionPlan(plan))
    for (const extra of [reply.replace("rc-j5-2","снять запрет"),reply+reply,reply.replace("записи","записи\n## Новый контракт"),
        q+"example\n"+reply+q+"\n",reply.replace("после","после\n"+q+"dispatcher-scope WV-1234\n")])
        assert.notEqual(completionPlan(plan+extra),completionPlan(plan))
})
const a={epic:"demo",key:"a",wagon:"WV-0001",tag:"Т1",train:true,wagons:[{wave:"WV-0001",state:"work"}]}
const b={...a,key:"b",tag:"Т2",wagon:"WV-0002",wagons:[{wave:"WV-0002",state:"wait",waitFor:["WV-0001@Т1"]}]}
test("цикл учитывает зависимость доказательства и очередь, не выдаёт чужое разрешение",()=>{
    assert.deepEqual(dependencyCycle(a,[a,b]),[])
    assert.deepEqual(dependencyCycle(a,[a,b],["WV-0002"]),["WV-0001","WV-0002","WV-0001"])
    assert.deepEqual(dependencyCycle(a,[a,{...b,epic:"x"}],["WV-0002"]),[])
    assert.deepEqual(dependencyCycle(a,[a,{...b,wagons:[{wave:b.wagon,state:"staging"}]}],["WV-0002"]),[])
    assert.deepEqual(dependencyCycle(a,[{...a,wagons:[...a.wagons,{wave:"WV-0003",state:"depot"}]}],["WV-0003"]),["WV-0001","WV-0003","WV-0001"])
})
test("до выдачи сохраняется право на ревью и отдельно учитывается резерв автора",()=>{
    const s={review:{need:100,available:151},turns:0,maxTurns:2,epic:{remaining:151},wave:{remaining:151}}
    assert.equal(issueBarrier(s,50),"")
    assert.match(issueBarrier(s,52),/резерв/)
    assert.match(issueBarrier({...s,review:{...s.review,capped:true}},20),/вызов/)
    assert.match(issueBarrier({...s,turns:2},10),/ход/)
    assert.equal(issueBarrier(null,10),"")
})
test("единое решение различает проверку правки, ожидание решения и квоту",()=>{
    const t={...a,review:{verdict:"ПРОТИВ",fresh:false,jobId:"j2"},stages:[{id:"tests"},{id:"review"}]}
    const args={t,stop:"нет вызова",balance:{review:{capped:true}}}
    assert.equal(completionDecision(args).action,"checks")
    assert.equal(completionDecision({...args,question:true}).action,"owner")
    assert.equal(completionDecision({...args,wait:"зависимость"}).action,"wait")
    assert.equal(completionDecision({...args,t:{...t,stages:[{id:"regress"},{id:"review"}]}}).action,"hold")
    assert.equal(completionDecision({...args,balance:{error:true}}).action,"hold")
    assert.equal(completionDecision({t}).action,"continue")
})
test("первый отказ автору, повтор эксперту, прежний снимок не вызывает модель, поздняя находка остаётся блокером",()=>{
    const failure={verdict:"ВОПРОСЫ",ids:["rc-j1-0"],snapshot:"a",scope:"p"}
    assert.equal(replayRoute(null,failure),"author")
    assert.equal(replayRoute(failure,failure),"duplicate")
    assert.equal(replayRoute(failure,{...failure,snapshot:"b"}),"engineer")
    assert.equal(replayRoute(failure,{...failure,ids:["rc-j2-0"],snapshot:"b"}),"author")
    assert.equal(replayRoute(failure,{...failure,scope:"q"}),"engineer")
    assert.equal(replayRoute(failure,{...failure,verdict:"ЗА",snapshot:"b",ids:[]}),"positive")
    assert.equal(replayRoute(failure,{...failure,verdict:"ЗА",snapshot:"b"}),"engineer")
})

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { replay } from "./completion-replay.mjs"
import { exceptionReply, recordReviewReply, unanswered } from "./review-findings.mjs"
import { reviewScope } from "./review-scope.mjs"
import { preparePatch } from "./orch-patch.mjs"

const item={id:"rc-j5-2",file:"a.js",defect:"неверное значение",status:"open",severity:"blocking"}
const rejected={id:"j7",tree:a.key,epic:a.epic,task:"review",reviewWave:a.wagon,endedAt:2,fpStart:"a",fpEnd:"a",
    auto:true,status:"fail",reported:true,review:{verdict:"ПРОТИВ",findings:[item],replyProtocol:2}}
const tmp=t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"completion-"))
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    return path.join(dir,"data")
}
test("ответ на вопрос по исключению привязан к конкретному открытому ID, решение ревьюера неизменно",()=>{
    const job=structuredClone(rejected),card={exceptionFp:"f",wave:a.wagon,tree:a.key,epic:a.epic,text:"По rc-j5-2. Разрешить?"}
    const selected=exceptionReply(card,[job])
    assert.deepEqual(selected,{findingIds:[item.id],resultJobs:["j7"]})
    for (const props of [{tree:"z"},{wave:b.wagon},{reviewJob:"j4"},{text:"По rc-j5-20."},{exceptionFp:undefined}])
        assert.deepEqual(exceptionReply({...card,...props},[job]),{})
    assert.deepEqual(exceptionReply(card,[job,{...job,id:"j8",reported:false}]),{})
    recordReviewReply([job],a.key,selected.findingIds,item.id+" ИСПРАВЛЕНО: проверил после записи")
    assert.equal(unanswered(job).length,0)
    assert.equal(job.review.verdict,"ПРОТИВ")
    assert.deepEqual(exceptionReply(card,[job]),{})
})
test("зависимость для разбора цикла не даёт разрешения применять правки",()=>{
    const result={owner:"Можно подключить проверку?",proofNeeds:["WV-0002","../file",null],edits:[]}
    assert.throws(()=>preparePatch({},JSON.stringify(result)),e=>{
        assert.deepEqual(e.proofNeeds,["WV-0002"])
        return e.message===result.owner
    })
})
test("повтор журнала читает последнее состояние задания до среза, не переносит ответы и будущий вердикт",async t=>{
    const file=tmp(t)
    const second={...rejected,id:"j8",fpStart:"b",fpEnd:"b",endedAt:4}
    const green={...second,id:"j9",status:"ok",endedAt:6,review:{verdict:"ЗА",findings:[]}}
    const rows=[green,{...second,review:null},rejected,{...rejected,id:"j1",endedAt:1,review:null},second,{...green,epic:"foreign",id:"j4",endedAt:3}]
    const input=rows.map(x=>JSON.stringify(x)).join("\n")
    fs.writeFileSync(file,input)
    const before=await replay(file,[a.epic],5)
    assert.deepEqual(before.actions,{preflight:1,author:1,engineer:1})
    assert.equal(before.waves[0].first,null)
    assert.equal((await replay(file,[a.epic],7)).waves[0].first,3)
    assert.equal(fs.readFileSync(file,"utf8"),input)
})
test("на истории не смешиваем очередь, обрыв после резерва и разрешённый разбор того же снимка",async t=>{
    const file=tmp(t)
    const first={...rejected,startedAt:1,reviewScope:"p",audit:{content:"copy"}}
    const rows=[first,
        {...first,id:"j8",endedAt:3,arbitration:{job:first.id},flashGate:{status:"disputed"}},
        {...first,id:"j9",endedAt:4,review:null,flashReservation:"screen"},
        {...first,id:"j10",endedAt:5,review:null},
        {...first,id:"j11",queuedAt:6,startedAt:null,endedAt:7,status:"interrupted",review:null}]
    fs.writeFileSync(file,rows.map(j=>JSON.stringify(j)).join("\n"))
    const r=await replay(file,[a.epic],8)
    assert.equal(r.jobs,4)
    assert.deepEqual(r.waves[0].rows.map(j=>j.action),["author","engineer","verify","preflight"])
})
test("область настоящего ревью учитывает базу, план и границы, журнал докладов отделён",async t=>{
    const f=tmp(t),tree={...a,train:false}
    fs.writeFileSync(f,plan)
    const before=await reviewScope(tree,f,"base")
    fs.writeFileSync(f,plan+"\n"+reply)
    assert.equal(await reviewScope(tree,f,"base"),before)
    assert.notEqual(await reviewScope(tree,f,"next"),before)
    fs.appendFileSync(f,q+'dispatcher-scope WV-0001\n["app.js"]\n'+q+"\n")
    assert.notEqual(await reviewScope(tree,f,"base"),before)
})

import { suiteRecovered } from "./completion.mjs"
test("адресный повтор закрывает падение пакета только при полном подтверждении на том же снимке",()=>{
    const old={tree:a.key,id:"j1",task:"tests",input:"a|b",factoryWave:a.wagon,fpEnd:"f",factoryEnd:"content",endedAt:10}
    const run={...old,id:"j2",input:"a",fpStart:"f",factoryStart:"content",startedAt:11,endedAt:12,status:"ok",code:0,factoryLog:{hash:"log"}}
    const suite={task:"tests",input:old.input,state:"ok",total:2,list:[{job:"j1",st:"ok"},{job:"j2",st:"ok"}]}
    const state={...a,fp:"f",suites:[suite]}
    assert.ok(suiteRecovered(state,old,[old,run]))
    for (const patch of [{startedAt:9},{factoryWave:b.wagon},{factoryEnd:"other"},{status:"running"},{factoryLog:{}},{force:true},{tree:b.key}])
        assert.ok(!suiteRecovered(state,old,[{...run,...patch}]))
    assert.ok(!suiteRecovered({...state,suites:[{...suite,total:3}]},old,[run]))
    const other={job:"j0",st:"ok",reused:true}
    const partial={...state,suites:[{...suite,list:[other,suite.list[1]]}]}
    assert.ok(suiteRecovered(partial,old,[old,run]))
    assert.ok(!suiteRecovered(partial,old,[{...run,code:1}]))
    assert.ok(!suiteRecovered({...state,suites:[{...suite,list:[other,other]}]},old,[run]))
})
