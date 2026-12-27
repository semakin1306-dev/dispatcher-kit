import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { charge, createBudget, repairChars } from "./token-budget.mjs"

const limits = {wave:120000,epic:150000,turn:30000,review:70000,orch:20000,orchLimit:40000,turns:3}
const a = {epic:"demo",wave:"wv-0001",key:"p1"}
const b = {...a,wave:"WV-0002",key:"p2"}
function setup(t,policy=limits) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"dk-budget-"))
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    const events=[],file=path.join(dir,"budget.json")
    const create=()=>createBudget(file,policy,(name,data)=>events.push({name,data}))
    return {book:create(),events,create,file}
}
test("бюджет учитывает запись кеша ровно один раз",()=>{
    assert.equal(charge("codex",{in:150,out:10,cacheRead:100,cacheWrite:5}),60)
    assert.equal(charge("claude",{in:45,out:10,cr:100,cw:5}),60)
    assert.equal(charge("codex",{in:80,out:0,cr:90}),null)
    assert.equal(charge("codex",null),null)
})
test("параллельные резервы, тревога 80%, смена регистра и повторный запуск",t=>{
    const {book,events,create}=setup(t)
    const hold=book.reserve({...a,kind:"review"})
    const second=create().reserve(b)
    assert.throws(()=>book.reserve({...b,kind:"review"}),/эпик/)
    const third=book.reserve(a)
    assert.equal(events.at(-1).name,"budget.warning")
    assert.equal(create().status(a.epic,"WV-0001").wave.reserved,100000)
    hold.finish("codex",{in:91000,cr:80000,out:1000})
    hold.finish("codex",{in:100000,out:0})
    assert.equal(create().status(a.epic,a.wave).wave.spent,12000)
    second.finish("codex",{in:1000,out:18})
    third.finish("codex",{in:0,out:0})
    assert.equal(book.status(a.epic,a.wave).epic.spent,13018)
    assert.equal(book.status("other",a.wave).epic.spent,0)
})
test("остаток волны, оркестратора и предел числа ходов независимы",t=>{
    const {book}=setup(t)
    const call=book.reserve(a)
    assert.equal(call.progress("codex",{in:55000,out:700}),false)
    assert.equal(call.progress("codex",{in:121000,out:0}),true)
    call.finish("codex",{in:121000,out:0})
    assert.throws(()=>book.reserve(a),/эпик|волна/)
    const orch={key:"orchestrator@x",epic:"x",kind:"orch"}
    book.reserve(orch).finish("codex",{in:30000,out:0})
    assert.throws(()=>book.reserve(orch),/оркестратор/)
    const c={...a,epic:"x"}
    for(let i=0;i<3;i++) book.reserve(c).finish("codex",{in:10,out:0})
    assert.throws(()=>book.reserve(c),/ходов/)
})
test("неизвестный расход и повреждённый журнал не открывают новый бюджет",t=>{
    const {book,create,file}=setup(t)
    book.reserve(a).finish("codex",null)
    assert.throws(()=>create().reserve(b),/сверки/)
    fs.writeFileSync(file,"{")
    assert.throws(()=>book.reserve(a))
})
test("однократное продолжение дорогой волны переживает перезапуск",t=>{
    const {book,create}=setup(t,{...limits,epics:{demo:{reviewAfter:{"WV-0001":"j10"}}}})
    book.reserve({...a,kind:"review"}).finish("codex",{in:10,out:5})
    assert.throws(()=>create().reserve({...a,kind:"review"}),/использован/)
    create().reserve({...b,kind:"review"})
})
test("длинный ход останавливается до расходования резерва назначенного ревью",t=>{
    const {book}=setup(t,{...limits,epics:{demo:{reviewAfter:{"WV-0001":"j10"}}}})
    const turn=book.reserve(a)
    assert.throws(()=>book.reserve(a),/волна/)
    assert.equal(turn.progress("codex",{in:50000,out:0}),true)
    turn.finish("codex",{in:50000,out:0})
    book.reserve({...a,kind:"review"})
})
test("предел одной волны не меняет лимиты соседей и эпика", t => {
    const {book}=setup(t,{...limits,epics:{demo:{waveLimits:{"WV-0001":60000}}}})
    assert.equal(book.status(a.epic,a.wave).wave.limit,60000)
    assert.equal(book.status(b.epic,b.wave).wave.limit,limits.wave)
    assert.equal(book.status(a.epic,a.wave).epic.limit,limits.epic)
    assert.throws(()=>book.reserve({...a,kind:"review"}),/волна/)
    assert.equal(book.status("other",a.wave).wave.limit,limits.wave)
})
test("последняя проверка защищена от соседей, повтор и перезапуск учитываются", t=>{
    const {book,create}=setup(t,{...limits,epics:{demo:{finishWaves:["WV-0001"]}}})
    const first=book.reserve({...a,kind:"review"})
    first.finish("codex",{in:15000,out:5000})
    const work=book.reserve(b)
    assert.throws(()=>book.reserve({...b,kind:"review"}),/эпик/)
    assert.equal(work.progress("codex",{in:60000,out:0}),true)
    work.finish("codex",{in:20000,out:0})
    const fix=create().reserve(a)
    fix.finish("codex",{in:15000,out:0})
    const last=book.reserve({...a,kind:"review"})
    last.finish("codex",{in:50,out:0})
    assert.throws(()=>create().reserve({...a,kind:"review"}),/два вызова/)
})
test("положительный ответ освобождает резерв исправлений",t=>{
    const {book}=setup(t,{...limits,epics:{demo:{finishWaves:["WV-0001"]}}})
    const first=book.reserve({...a,kind:"review"})
    first.finish("codex",{in:30000,out:0})
    assert.throws(()=>book.reserve({...b,kind:"review"}),/эпик/)
    book.accepted(a.epic,a.wave,first.id)
    book.reserve({...b,kind:"review"})
})
test("последний разрешённый вызов не повторяется после смены кода",t=>{
    const {book,create}=setup(t,{...limits,epics:{demo:{reviewAfter:{"WV-0001":"j8"}}}})
    assert.equal(book.status(a.epic,a.wave).review.blocked,false)
    assert.equal(book.status(b.epic,b.wave).review.protectedOther,70000)
    const hold=book.reserve({...a,kind:"review"})
    hold.finish("codex",{in:80000,cr:75000,out:1000})
    const r=create().status(a.epic,a.wave).review
    assert.equal(r.available,114000)
    assert.equal(r.capped,true)
    assert.equal(r.blocked,true)
})

test("длинная история без кэша не помещается — отказ до начала хода, журнал не списывает резерв",t=>{
    const {book}=setup(t,{...limits,orchLimit:100000,epic:650000,wave:371296,epics:{demo:{reviewAfter:{"WV-0002":"j8"}}}})
    assert.throws(()=>book.reserve({key:"orchestrator@demo",epic:"demo",kind:"orch",context:142162,chars:289}),/оркестратор/)
    book.reserve({...a,kind:"review"}).finish("codex",{in:324309,out:0})
    assert.throws(()=>book.reserve({...a,context:146360,chars:20563}),/волна/)
    const s=book.status(a.epic,a.wave)
    assert.equal(s.epic.spent,324309)
    assert.equal(s.epic.reserved,0)
    assert.equal(s.turns,0)
    assert.equal(s.review.protectedOther,70000)
})

test("сверка показаний возвращает только повтор, не разрешает повторное ревью",t=>{
    const {book,create}=setup(t,{...limits,epics:{demo:{reviewAfter:{"WV-0001":"j1"}}}})
    const r=book.reserve({...a,kind:"review"})
    const fix={...a,id:r.id,callId:"a",turnId:"b",total:{in:30000,cr:18000,out:4000},
        base:{in:20000,cr:11000,out:2000},usage:{in:10000,cr:7000,out:2000}}
    r.finish("codex",fix.total)
    assert.throws(()=>book.reconcileReview({...fix,key:"foreign"}))
    assert.throws(()=>book.reconcileReview({...fix,usage:{...fix.usage,out:1000}}))
    assert.equal(book.reconcileReview(fix),true)
    assert.equal(create().reconcileReview(fix),false)
    assert.equal(book.status(a.epic,a.wave).epic.spent,5000)
    assert.throws(()=>book.reserve({...a,kind:"review"}),/уже использован/)
})
test("проверенный повтор имеет свой резерв, полный запрос и второй повтор не проходят",t=>{
    const policy={...limits,epics:{demo:{wave:180000,epic:180000,review:133067,reviewAfter:{"WV-0001":"j1"}}}}
    const {book}=setup(t,policy)
    const review={...a,kind:"review"}
    book.reserve(review).finish("codex",{in:120970,out:0})
    policy.epics.demo.wave=300000
    policy.epics.demo.epic=300000
    policy.epics.demo.reviewAfter["WV-0001"]="j2"
    book.reserve({...review,delta:true}).finish("codex",{in:17710,out:1870},{basis:"turn"})
    policy.epics.demo.reviewAfter["WV-0001"]="j3"
    policy.epics.demo.epic=250000
    assert.equal(book.status(a.epic,a.wave).review.need,39160)
    assert.throws(()=>book.reserve(review),/доступно/)
    assert.throws(()=>book.reserve({...review,delta:true,chars:240000}),/доступно/)
    const hold=book.reserve({...review,delta:true,chars:20000})
    assert.equal(hold.amount,39160)
    assert.throws(()=>book.reserve({...review,delta:true}),/уже использован/)
})

test("первый дифф защищён от автора и соседа, оценка привязана к волне, модели и сессии",t=>{
    const {book,create,file}=setup(t,{...limits,wave:225000,epic:260000,review:130000})
    const first=book.reserve({...a,kind:"review"})
    first.finish("codex",{in:120000,out:1000})
    const tag="private-thread"
    assert.equal(book.followUp(a.epic,b.wave,first.id,a.key,"m",tag),false)
    assert.equal(book.followUp(a.epic,a.wave,first.id,a.key,"m",tag),true)
    assert.ok(!fs.readFileSync(file,"utf8").includes(tag))
    const restored=create()
    assert.equal(restored.status(a.epic,a.wave).review.need,60500)
    assert.equal(restored.status(b.epic,b.wave).review.protectedOther,60500)
    assert.throws(()=>restored.reserve({...b,kind:"review"}),/эпик/)
    const fix=restored.reserve(a)
    assert.equal(fix.progress("codex",{in:39000,out:0}),true)
    fix.finish("codex",{in:39000,out:0})
    const repeat={...a,kind:"review",delta:true,model:"m",session:tag}
    for(const diff of [{session:"other"},{model:"m2"},{delta:false},{key:"other"},{chars:150000}])
        assert.throws(()=>restored.reserve({...repeat,...diff}),/доступно/)
    const call=restored.reserve(repeat)
    assert.equal(call.amount,60500)
    assert.equal(restored.status(b.epic,b.wave).review.protectedOther,0)
    call.finish("codex",{in:20000,out:500},{basis:"turn"})
    restored.accepted(a.epic,a.wave,call.id)
    assert.equal(create().status(b.epic,b.wave).review.protectedOther,0)
})
test("неподтверждённое продолжение не даёт скидки, ручная контрольная точка остаётся одноразовой",t=>{
    const {book}=setup(t,{...limits,epics:{demo:{reviewAfter:{"WV-0001":"j1"}}}})
    const call=book.reserve({...a,kind:"review",delta:true})
    call.finish("codex",{in:7000,out:0},{basis:"unverified"})
    assert.equal(book.followUp(a.epic,a.wave,call.id,a.key,"m","thread"),false)
    assert.equal(book.status(a.epic,a.wave).review.need,limits.review)
    assert.throws(()=>book.reserve({...a,kind:"review",delta:true}),/использован/)
})

test("квота волны применяется до запуска и уступает разовому разрешению",t=>{
    const policy={reviewCalls:{"WV-0001":3}}
    const get=extra=>setup(t,{...limits,epics:{demo:{...policy,...extra}}}).book
    const book=get({})
    const review={...a,kind:"review"}
    for(let i=0;i<3;i++) {
        assert.equal(book.status(a.epic,a.wave).review.capped,false)
        book.reserve(review).finish("codex",{in:100,out:10})
    }
    assert.equal(book.status(a.epic,a.wave).review.capped,true)
    assert.throws(()=>book.reserve(review),/лимит вызовов/)
    const one=get({reviewAfter:{"WV-0001":"j2"}})
    one.reserve(review).finish("codex",{in:100,out:10})
    assert.throws(()=>one.reserve(review),/уже использован/)
    assert.throws(()=>get({reviewCalls:{"WV-0001":1.5}}),/предел вызовов/)
})

test("после короткого ответа резерв покрывает следующее продолжение из истории",t=>{
    const {book}=setup(t,{...limits,wave:350000,epic:350000,review:130000,
        epics:{demo:{reviewCalls:{"WV-0001":4}}}})
    const review={...a,kind:"review",model:"m",session:"s"}
    for(const [delta,cost,reserve] of [[false,120970,130000],[true,19580,60485],[true,9020,39160],[true,21878,39160]]) {
        const hold=book.reserve({...review,delta})
        assert.equal(hold.amount,reserve)
        assert.ok(hold.amount>=cost)
        hold.finish("codex",{in:cost,out:0},{basis:"turn"})
        if(cost!==21878) assert.equal(book.followUp(a.epic,a.wave,hold.id,a.key,"m","s"),true)
    }
    assert.equal(book.status(a.epic,a.wave).epic.spent,171448)
})

test("исправление не наследует расход разведки, повтор учитывает прошлые правки и контекст",t=>{
    const {book}=setup(t,{...limits,wave:315000,epic:1050000,review:90000,turn:40000,turns:5,
        epics:{demo:{finishWaves:["WV-0001","WV-0002","WV-0003","WV-0004"]}}})
    book.reserve(a).finish("codex",{in:133595,out:0})
    const fix={...a,repair:true}
    assert.throws(()=>book.reserve(a),/волна/)
    assert.throws(()=>book.reserve({...fix,context:110000}),/волна/)
    const first=book.reserve(fix)
    assert.equal(first.amount,40000)
    first.finish("codex",{in:42000,out:0})
    const second=book.reserve(fix)
    assert.equal(second.amount,46201)
    assert.equal(second.progress("codex",{in:47000,out:0}),true)
    second.finish("codex",{in:47000,out:0})
    assert.throws(()=>book.reserve(fix),/волна/)
    assert.equal(book.reserve({...a,kind:"review"}).amount,90000)
})

test("отказ до отправки сохраняет ход, фактический нулевой ответ и неизвестный расход занимают ход",t=>{
    const {book,create}=setup(t,{...limits,turns:1})
    book.reserve({...a,kind:"turn"}).finish("codex",{in:0,out:0},{basis:"unsent"})
    const next=create()
    assert.equal(next.status(a.epic,a.wave).turns,0)
    next.reserve({...a,kind:"turn"}).finish("codex",{in:0,out:0})
    assert.equal(next.status(a.epic,a.wave).turns,1)
    assert.throws(()=>next.reserve({...a,kind:"turn"}),/ходов/)
    next.reserve({...b,kind:"turn"}).finish("codex",null)
    assert.equal(next.status(b.epic,b.wave).turns,1)
})

test("продолжение учитывает всю историю, чистый запрос проходит с прежним лимитом", t=>{
    const {book}=setup(t)
    const review={...a,kind:"review",chars:8000,model:"demo"}
    const b=book.status(a.epic,a.wave).review
    assert.equal(b.fullNeed,limits.review)
    assert.throws(()=>book.reserve({...review,session:"test",delta:true,context:116000}),/124096/)
    assert.equal(book.status(a.epic,a.wave).epic.reserved,0)
    const fresh=book.reserve(review)
    assert.equal(book.status(a.epic,a.wave).epic.reserved,b.fullNeed)
    fresh.finish("codex",{in:44000,out:1000})
    assert.equal(book.status(a.epic,a.wave).epic.spent,45000)
})

test("чистый контекст привязан к одному разрешённому повтору", t=>{
    const policy={reviewAfter:{"WV-0001":"j11"},cleanReviewAfter:{"WV-0001":"j11"}}
    const {book}=setup(t,{...limits,epics:{demo:policy}})
    const review={...a,kind:"review"}
    book.reserve(review).finish("codex",{in:10000,out:1000})
    assert.throws(()=>book.reserve(review),/уже использован/)
    const stale={...policy,reviewAfter:{"WV-0001":"j12"}}
    assert.throws(()=>setup(t,{...limits,epics:{demo:stale}}),/той же точки/)
})

test("общий резерв спасает ход автора, остаток возвращается, лимит вызовов сохраняется",t=>{
    const policy={epic:3150000,wave:650000,turn:40000,review:130000,turns:7,
        sharedReview:true,finishWaves:["WV-0001","WV-0002"],reviewAfter:{"WV-0001":"j10"}}
    const {book,create,events}=setup(t,{...limits,epics:{demo:policy}})
    book.reserve(a).finish("codex",{in:474801,out:0})
    const fix=book.reserve({...a,repair:true,context:79688})
    assert.equal(fix.amount,83784)
    assert.equal(create().status(a.epic,a.wave).wave.sharedReview,38585)
    assert.equal(events.at(-1).name,"budget.sharedReview")
    assert.equal(fix.progress("codex",{in:90000,out:0}),false)
    fix.finish("codex",{in:60000,out:0})
    const s=book.status(a.epic,a.wave)
    assert.equal(s.wave.sharedReview,14801)
    assert.equal(s.review.available,245199)
    assert.equal(s.epic.limit,3150000)
    const review=create().reserve({...a,kind:"review"})
    assert.equal(review.progress("codex",{in:124000,out:0}),false)
    review.finish("codex",{in:90000,out:0})
    assert.equal(book.status(a.epic,a.wave).wave.sharedReview,0)
    assert.throws(()=>book.reserve({...a,kind:"review"}),/уже использован/)
})
test("общий резерв не расходует первый ход и ревью соседа, не снимает явный потолок",t=>{
    const get=extra=>setup(t,{...limits,epics:{demo:{epic:400000,sharedReview:true,
        finishWaves:["WV-0001","WV-0002"],...extra}}}).book
    const book=get({epic:220000})
    book.reserve(a).finish("codex",{in:40000,out:0})
    assert.throws(()=>book.reserve({...a,repair:true}),/эпик/)
    const other=book.reserve(b)
    assert.equal(other.amount,30000)
    const hard=get({waveLimits:{"WV-0001":120000}})
    hard.reserve(a).finish("codex",{in:40000,out:0})
    assert.throws(()=>hard.reserve({...a,repair:true}),/волна/)
    const flex=get({})
    flex.reserve(a).finish("codex",{in:100000,out:0})
    assert.throws(()=>flex.reserve({...a,repair:true}),/волна/)
    assert.throws(()=>flex.reserve({...a,kind:"service"}),/волна/)
})
test("после вердикта недостаёт 2896 для правки, резерв соседей и один повтор сохраняются",t=>{
    const policy={epic:3150000,wave:650000,turn:40000,review:130000,turns:7,
        sharedReview:true,finishWaves:["WV-0001","WV-0002"],reviewAfter:{"WV-0001":"j12"}}
    const {book,file,create}=setup(t,{...limits,epics:{demo:policy}})
    fs.writeFileSync(file,JSON.stringify({version:1,rows:[
        {id:"old",wave:"WV-0001",key:a.key,epic:a.epic,state:"paid",kind:"turn",amount:437703},
        {id:"old2",wave:"WV-0001",key:a.key,epic:a.epic,state:"paid",kind:"review",amount:102219}
    ]}))
    const hold=book.reserve({...a,repair:true,context:108878})
    assert.equal(hold.amount,112974)
    assert.equal(create().status(a.epic,a.wave).wave.sharedReview,132896)
    assert.equal(hold.progress("codex",{in:114000,out:0}),false)
    assert.equal(hold.progress("codex",{in:149000,out:0}),true)
    hold.finish("codex",{in:115000,out:0})
    assert.throws(()=>book.reserve({...a,repair:true}),/волна/)
    const final=book.reserve({...a,kind:"review"})
    assert.equal(final.amount,130000)
    assert.throws(()=>book.reserve({...a,kind:"review"}),/уже использован/)
    final.finish("codex",{in:100000,out:0})
    assert.equal(book.status(a.epic,a.wave).wave.sharedReview,104922)
})
test("остаток на исправление гардов берётся по расходу правок до вердикта и не растёт от повторов",t=>{
    const policy={epic:3150000,wave:650000,turn:40000,review:130000,turns:7,
        sharedReview:true,finishWaves:["WV-0001","WV-0002"],reviewAfter:{"WV-0001":"j12"}}
    const {book,file,create}=setup(t,{...limits,epics:{demo:policy}})
    const rows=[78404,145153,111443,102703,102219,95847].map((amount,i)=>({
        id:String(i),wave:"WV-0001",key:a.key,epic:a.epic,state:"paid",
        kind:i===2||i===4?"review":"turn",repair:i===3||i===5,amount
    }))
    fs.writeFileSync(file,JSON.stringify({version:1,rows}))
    const hold=book.reserve({...a,repair:true})
    assert.equal(hold.amount,112974)
    assert.equal(create().status(a.epic,a.wave).wave.remaining,130000)
    hold.finish("codex",{in:119000,out:0})
    assert.equal(book.status(a.epic,a.wave).wave.repairReserve,112974)
    assert.throws(()=>book.reserve({...a,repair:true}),/волна/)
    assert.equal(book.reserve({...a,kind:"review"}).amount,130000)
})

test("добавочные ходы автора действуют только для назначенной волны",t=>{
    const {book}=setup(t,{...limits,turns:1,epics:{demo:{waveTurns:{"WV-0001":2}}}})
    assert.equal(book.status(a.epic,a.wave).maxTurns,2)
    assert.equal(book.status(b.epic,b.wave).maxTurns,1)
    for (const who of [a,b,a]) book.reserve(who).finish("codex",{in:10,out:0})
    for (const who of [a,b]) assert.throws(()=>book.reserve(who),/исчерпан предел ходов/)
})

test("после оплаченного разбора тестов адресная правка получает недостающие 20391 и сохраняет последний Sol",t=>{
    const policy={epic:3150000,wave:650000,turn:40000,review:130000,turns:7,
        sharedReview:true,finishWaves:["WV-0001","WV-0002"],reviewAfter:{"WV-0001":"j12"}}
    const {book,file,create}=setup(t,{...limits,epics:{demo:policy}})
    const rows=[78404,145153,111443,102703,102219,95847,34622].map((amount,i)=>({
        id:String(i),wave:"WV-0001",key:a.key,epic:a.epic,state:"paid",
        kind:i===2||i===4?"review":"turn",repair:i===3||i>4,amount
    }))
    fs.writeFileSync(file,JSON.stringify({version:1,rows}))
    const action={...a,repair:true,operationId:"missing-proof-12"}
    assert.throws(()=>book.reserve({...a,repair:true}),/92583/)
    assert.equal(book.status(a.epic,a.wave).repairAvailable,130000)
    const hold=book.reserve(action)
    assert.equal(hold.amount,112974)
    assert.equal(create().status(a.epic,a.wave).wave.remaining,130000)
    assert.throws(()=>create().reserve(action),/уже получила/)
    assert.throws(()=>book.reserve({...action,operationId:"other"}),/текущего хода/)
    assert.equal(hold.progress("codex",{in:124000,out:0}),true)
    hold.finish("codex",{in:112974,out:0})
    assert.throws(()=>create().reserve(action),/уже получила/)
    const rv=create().reserve({...a,kind:"review"})
    assert.equal(rv.amount,130000)
    assert.equal(rv.progress("codex",{in:123000,out:0}),true)
    rv.finish("codex",{in:70000,out:0})
    assert.throws(()=>book.reserve({...a,kind:"review"}),/уже использован/)
    assert.equal(book.status(a.epic,a.wave).epic.limit,3150000)
})

test("адресная правка не заимствует резерв соседей, не меняет явный лимит и допускает повтор неотправленного хода",t=>{
    const action={...a,repair:true,operationId:"fix-1"}
    function make(extra) {
        const {book,file}=setup(t,{...limits,epics:{demo:{epic:400000,sharedReview:true,
            finishWaves:["WV-0001","WV-0002"],reviewAfter:{"WV-0001":"j1"},...extra}}})
        fs.writeFileSync(file,JSON.stringify({version:1,rows:[
            {id:"t",wave:"WV-0001",epic:a.epic,key:a.key,state:"paid",kind:"turn",amount:90000},
            {id:"r",wave:"WV-0001",epic:a.epic,key:a.key,state:"paid",kind:"review",amount:50000}
        ]}))
        return book
    }
    assert.throws(()=>make({epic:339999}).reserve(action),/эпик/)
    assert.throws(()=>make({waveLimits:{"WV-0001":159999}}).reserve(action),/волна/)
    const book=make({})
    book.reserve(action).finish("codex",{in:0,out:0},{basis:"unsent"})
    const hold=book.reserve(action)
    assert.equal(hold.amount,30000)
    assert.equal(book.reserve(b).amount,30000)
    assert.equal(hold.progress("codex",{in:69000,out:0}),true)
})

test("работающий слот может использовать прогноз депо, но сохраняет первый ход соседнего поезда",t=>{
    const policy={...limits,epics:{demo:{sharedReview:true,epic:210000,finishWaves:["WV-0001","WV-0002","WV-0003"]}}}
    const {file}=setup(t,policy)
    const head=(wave,state="work")=>({epic:"demo",train:true,wagon:wave,wagons:[{wave,state}]})
    let trains=[head("WV-0001"),head("WV-0002","wait")]
    trains[1].wagons.push({wave:"WV-0003",state:"depot"})
    const book=createBudget(file,policy,undefined,()=>trains)
    const status=()=>book.status(a.epic,a.wave)
    assert.equal(status().review.protectedOther,100000)
    assert.equal(status().review.deferred,100000)
    trains[1].wagons[0].waitFor=["WV-0001@A"]
    assert.equal(status().review.protectedOther,70000)
    assert.equal(status().review.deferred,130000)
    trains[1].issued="WV-0002"
    assert.equal(status().review.protectedOther,100000)
    delete trains[1].issued
    delete trains[1].wagons[0].waitFor
    assert.equal(status().repairAvailable,40000)
    assert.throws(()=>book.reserve({...a,kind:"orch"}),/эпик/)
    const h=book.reserve({...a,repair:true})
    assert.equal(h.amount,30000)
    assert.equal(h.progress("codex",{in:29000,out:0}),false)
    assert.equal(h.progress("codex",{in:39000,out:0}),true)
    h.finish("codex",{in:39000,out:0})
    assert.equal(status().repairAvailable,1000)
    assert.throws(()=>book.reserve(a),/эпик/)
    const rv=book.reserve({...a,kind:"review"})
    assert.equal(rv.amount,70000)
    assert.equal(book.status(b.epic,b.wave).epic.remaining,101000)
    trains=[head("WV-0001"),head("WV-0002"),head("WV-0003")]
    assert.equal(status().review.protectedOther,200000)
    assert.equal(status().review.deferred,undefined)
})

test("депо не отменяет назначенный повтор, защиту начатого вагона и лимит вызовов",t=>{
    const policy={...limits,epics:{demo:{sharedReview:true,epic:600000,reviewAfter:{"WV-0001":"j11","WV-0003":"j8"},
        finishWaves:["WV-0001","WV-0002","WV-0003","WV-0004"]}}}
    const {file}=setup(t,policy)
    let trains=[]
    const book=createBudget(file,policy,undefined,()=>trains)
    const status=()=>book.status(a.epic,a.wave).review
    assert.equal(status().protectedOther,300000)
    book.reserve(b).finish("codex",{in:10,out:0})
    trains=[{epic:"demo",train:true,wagon:"WV-0001",wagons:[{wave:"WV-0001",state:"work"},
        ...["WV-0002","WV-0003","WV-0004"].map(wave=>({wave,state:"depot"}))]}]
    assert.equal(status().protectedOther,170000)
    assert.equal(status().deferred,100000)
    book.reserve({...a,kind:"review"}).finish("codex",{in:100,out:0})
    assert.throws(()=>book.reserve({...a,kind:"review"}),/уже использован/)
    trains[0].issued="WV-0004"
    assert.equal(status().protectedOther,270000)
})

test("выдача проверяет фактическую длину хода с сохранением завершающего ревью",t=>{
    const {book}=setup(t)
    assert.throws(()=>book.reserve({...a,issue:true,context:50000}),/волна/)
    assert.equal(book.status(a.epic,a.wave).turns,0)
    const hold=book.reserve({...a,issue:true})
    assert.equal(hold.progress("codex",{in:48000,out:0}),true)
    hold.finish("codex",{in:48000,out:0})
    assert.equal(book.reserve({...a,kind:"review"}).amount,70000)
})

test("Astra — максимум два резерва на волну даже при рестарте, смене слота и контрольной точки",t=>{
    const policy={...limits,epics:{demo:{reviewCalls:{"WV-0001":8}}}}
    const {book,create}=setup(t,policy)
    const req={...a,kind:"review",model:"gpt-6.3-astra"}
    book.reserve(req).finish("codex",{in:800,out:400})
    policy.epics.demo.reviewAfter={"WV-0001":"j1"}
    create().reserve(req).finish("codex",{in:900,out:300})
    policy.epics.demo.reviewAfter["WV-0001"]="j2"
    assert.equal(create().status(a.epic,a.wave).review.capped,true)
    assert.throws(()=>create().reserve({...req,key:"new"}),/Лимит ревью — .*Astra.*2\/2/)
    assert.equal(create().status(b.epic,b.wave).review.capped,false)
})

test("перенос не списывает старые ревью повторно, предварительные проверки оплачиваются отдельно",t=>{
    const policy={...limits,epics:{demo:{}}}
    const {book,create}=setup(t,policy)
    const paid=(b,kind,model)=>b.reserve({...a,kind,model}).finish("codex",{in:800,out:400})
    for (let i=0;i<3;i++) paid(book,"review","старое")
    policy.epics.demo={astraWaves:["WV-0001"],reviewCalls:{"WV-0001":2}}
    const flash=()=>create().reserve({...a,kind:"screen",model:"opencode-go/deepseek-v4.1-flash"})
    for (let i=0;i<2;i++) {
        const h=flash()
        h.finish("opencode",{in:800,out:400})
        create().verdict(a.epic,a.wave,h.id,"green")
        const r=create().reserve({...a,kind:"review",model:"gpt-6.3-astra",screenId:h.id})
        r.finish("codex",{in:800,out:400})
        create().verdict(a.epic,a.wave,r.id,"red")
    }
    const s=create().status(a.epic,a.wave)
    assert.equal(s.review.capped,true)
    assert.deepEqual(s.review.targets.astra,["red","red"])
    assert.equal(s.review.targets.exhausted,"Astra")
    assert.equal(s.wave.spent,8400)
    assert.throws(flash,/исчерпаны/)
    assert.throws(()=>create().reserve({...a,repair:true}),/остановлен/)
})

test("последний Flash пропускает только свой зелёный снимок, новый ход заблокирован",t=>{
    const {create}=setup(t)
    const flash=()=>create().reserve({...a,kind:"screen",model:"opencode-go/deepseek-v4.1-flash"})
    const astra=screenId=>create().reserve({...a,kind:"review",model:"gpt-6.3-astra",screenId})
    for (let i=0;i<2;i++) {
        const h=flash()
        h.finish("opencode",{in:123,out:4})
        create().verdict(a.epic,a.wave,h.id,"red")
        assert.throws(()=>astra(h.id),/зелёное/)
        create().reserve(a).finish("opencode",{in:12,out:4})
    }
    const last=flash()
    assert.throws(flash,/исчерпаны/)
    last.finish("opencode",{in:123,out:4})
    create().verdict(a.epic,a.wave,last.id,"green")
    assert.throws(()=>astra("старый"),/зелёное/)
    const h=astra(last.id)
    h.finish("codex",{in:130,out:10})
    create().accepted(a.epic,a.wave,h.id)
    assert.throws(()=>astra(last.id),/зелёное/)
    const s=create().snapshot()(a.epic,a.wave)
    assert.deepEqual(s.review.targets.flash,["red","red","green"])
    assert.deepEqual(s.review.targets.astra,["green"])
    assert.equal(create().status(b.epic,b.wave).review.capped,false)
})

test("третий отказ Flash останавливает все расходы волны даже с другой контрольной точкой",t=>{
    const policy={...limits,epics:{demo:{}}}
    const {create}=setup(t,policy)
    for (let i=0;i<3;i++) {
        const h=create().reserve({...a,kind:"screen",model:"opencode-go/deepseek-v4.1-flash"})
        h.finish("opencode",{in:12,out:1})
        if (i!==1) create().verdict(a.epic,a.wave,h.id,"red")
    }
    policy.epics.demo.reviewAfter={"WV-0001":"j5"}
    for (const kind of ["service","turn","orch","review"])
        assert.throws(()=>create().reserve({...a,kind,key:"другой"}),{message:"Лимит ревью — слот остановлен, исчерпаны попытки Flash (3/3)"})
    const s=create().status(a.epic,a.wave)
    assert.equal(s.review.targets.exhausted,"Flash")
    assert.deepEqual(s.review.targets.flash,["red","error","red"])
    assert.equal(s.wave.spent,39)
    assert.equal(s.wave.reserved,0)
})

test("обрыв Flash сохраняет полное списание, повтор подчиняется бюджету и счётчику мишеней",async t=>{
    const {FLASH}=await import("./flash.mjs")
    const {book,file}=setup(t,{...limits,wave:65000})
    const call=()=>book.reserve({...a,kind:"screen",model:FLASH})
    for (let i=0;i<2;i++) call().finish("opencode",null,{basis:"flash-interrupted"})
    const s=book.snapshot()(a.epic,a.wave.toUpperCase(),true)
    assert.equal(s.epic.unknown,0)
    assert.equal(s.wave.spent,60000)
    assert.deepEqual(s.review.targets.flash,["error","error"])
    assert.throws(call,/доступно/)
    assert.ok(JSON.parse(fs.readFileSync(file)).rows.every(r=>r.estimated && r.unverified))
    book.reserve(b).finish("codex",null,{basis:"flash-interrupted"})
    assert.equal(book.status(b.epic,b.wave).epic.unknown,1)
})

import {FLASH as flashModel,ASTRA as astraModel} from "./flash.mjs"
import {issueBarrier} from "./completion.mjs"
import {budgetChips,epicBudgetChips} from "./ui/review-targets.js"
const split={...limits,epics:{demo:{flash:{turn:9000,screen:12000,wave:50000,epic:70000}}}}
const author={...a,model:flashModel,runtime:"opencode"}
const screen={...author,kind:"screen"}
const finalReview={...a,model:astraModel,runtime:"codex",kind:"review"}
test("отдельные средства на автора, первый просмотр и Astra, единые мишени и зелёный допуск",t=>{
    const {book,create}=setup(t,split)
    const status=()=>create().status(a.epic,a.wave)
    const h=book.reserve({...author,issue:true})
    assert.equal(h.amount,9000)
    assert.equal(status().epic.reserved,0)
    assert.equal(status().flash.wave.reserved,9000)
    h.finish("opencode",{in:8000,cacheRead:6500,cacheWrite:100,out:900})
    assert.equal(status().flash.wave.spent,9000)
    assert.equal(status().wave.spent,0)
    assert.throws(()=>book.reserve(finalReview),/зелёное/)
    const f=book.reserve(screen)
    assert.equal(f.amount,12000)
    f.finish("opencode",{in:34000,out:7000})
    book.verdict(a.epic,a.wave,f.id,"green")
    assert.equal(status().flash.wave.remaining,0)
    assert.throws(()=>book.reserve(author),/Flash/)
    const c=book.reserve({...finalReview,screenId:f.id})
    assert.equal(status().wave.reserved,70000)
    c.finish("codex",{in:62000,cacheRead:40000,out:3000})
    assert.equal(status().wave.spent,25000)
    assert.deepEqual(status().review.targets.flash,["green"])
    assert.equal(status().review.targets.astra.length,1)
    assert.equal(status().flash.wave.spent,50000)
    assert.throws(()=>book.reserve({...finalReview,screenId:f.id}),/зелёное/)
    const ui=epicBudgetChips([{epic:a.epic,budget:status()}],a.epic)
    assert.match(ui,/Flash · Эпик · осталось 20,0 тыс/)
    assert.match(ui,/Codex · Эпик · осталось 125,0 тыс/)
})
test("оценка, прогресс и неизвестный расход Flash не списываются в Codex",t=>{
    const {book}=setup(t,split)
    const h=book.reserve(author)
    h.progress("opencode",{in:9000,out:1200})
    h.finish("opencode",null,{basis:"flash-interrupted"})
    const s=book.status(a.epic,a.wave)
    assert.equal(s.flash.epic.estimated,h.amount)
    assert.equal(s.epic.spent,0)
    assert.equal(s.epic.reserved,0)
    book.reserve(screen).finish("opencode",null)
    const b=book.status(a.epic,a.wave)
    assert.equal(b.flash.epic.unknown,1)
    assert.equal(b.epic.unknown,0)
    assert.match(issueBarrier(b,limits.turn),/Flash/)
    const o=book.reserve({...a,kind:"orch",wave:"",runtime:"codex"})
    o.finish("codex",{in:5,out:7})
    assert.equal(book.status(a.epic).epic.spent,12)
})
test("при выдаче независимые минимумы без сложения разных единиц",t=>{
    const policy=structuredClone(split)
    policy.epics.demo.wave=72000
    const {book}=setup(t,policy)
    assert.equal(issueBarrier(book.status(a.epic,a.wave),limits.turn),"")
    const h=book.reserve({...author,issue:true})
    h.finish("opencode",{in:31000,out:1})
    assert.match(issueBarrier(book.status(a.epic,a.wave),limits.turn),/Flash/)
    assert.throws(()=>book.reserve({...author,issue:true}),/Flash/)
    policy.epics.demo.wave=69000
    assert.match(issueBarrier(book.status(b.epic,b.wave),limits.turn),/Codex/)
    assert.throws(()=>book.reserve({...author,wave:b.wave,issue:true}),/Codex/)
})
test("разделение старого журнала требует явной сверки. Оценка Flash не зависит от ходов Codex",t=>{
    const {book,file}=setup(t,{...limits,wave:150000})
    book.reserve(a).finish("codex",{in:60000,out:1000})
    book.reserve(author).finish("opencode",{in:7000,out:1000})
    const data=JSON.parse(fs.readFileSync(file,"utf8"))
    delete data.rows[1].provider
    fs.writeFileSync(file,JSON.stringify(data))
    const next=createBudget(file,split)
    assert.ok(next.status(a.epic,a.wave).unassigned)
    assert.throws(()=>next.reserve(author),/провайдер/)
    const policy=structuredClone(split)
    policy.epics.demo.legacyProvider="codex"
    const verified=createBudget(file,policy)
    assert.equal(verified.status(a.epic).epic.spent,61000)
    assert.equal(verified.status(a.epic).flash.epic.spent,8000)
    assert.equal(verified.reserve(author).amount,9000)
    assert.throws(()=>verified.reserve({...a,runtime:"other"}),/провайдер/)
})

test("спор оплачивает ровно один вызов Astra после ответа автора, без зачёта зелёной попытки Flash",t=>{
    const {book,create}=setup(t,split)
    const f=book.reserve(screen)
    f.finish("opencode",{in:800,out:200})
    book.verdict(a.epic,a.wave,f.id,"red")
    const call=repair=>create().reserve({...finalReview,screenId:{screen:f.id,repair}})
    assert.throws(()=>call("unknown"),/зелёное/)
    const h=create().reserve({...author,repair:true})
    assert.throws(()=>call(h.id))
    h.finish("opencode",{in:1000,out:120})
    assert.throws(()=>call("unknown"),/зелёное/)
    call(h.id).finish("codex",{in:1000,out:200})
    assert.throws(()=>call(h.id),/зелёное/)
    const s=create().status(a.epic,a.wave)
    assert.deepEqual(s.review.targets.flash,["red"])
    assert.equal(s.flash.wave.spent,2120)
    assert.equal(s.wave.spent,1200)
})

test("виден точный дефицит на ответ после удержания резерва Flash",t=>{
    const {book}=setup(t,split)
    book.reserve(author).finish("opencode",{in:30000,out:500})
    const s=book.status(a.epic,a.wave)
    assert.equal(s.repair.missing,1500)
    assert.match(budgetChips(s,false,String,true),/Flash · на исправление не хватает 1500/)
    assert.throws(()=>book.reserve({...author,repair:true}),/1500/)
})

test("две платные коррекции формата одной доставки сохраняют допуск спора и лимит после перезапуска",t=>{
    const {book,create}=setup(t,{...split,turns:8})
    const red=book.reserve(screen)
    red.finish("opencode",{in:800,out:200})
    book.verdict(a.epic,a.wave,red.id,"red")
    const fix=formatPrevious=>create().reserve({...author,repair:true,formatPrevious})
    const orig=fix()
    orig.finish("opencode",{in:1000,out:120})
    const retry=fix(orig.id)
    retry.finish("opencode",{in:200,out:30})
    assert.throws(()=>fix(orig.id),/сменилась/)
    const final=fix(retry.id)
    final.finish("opencode",{in:300,out:40})
    assert.throws(()=>fix(final.id),/повторы формата/)
    const invoke=()=>create().reserve({...finalReview,screenId:{screen:red.id,repair:final.id}})
    invoke().finish("codex",{in:1000,out:200})
    assert.throws(invoke)
    const s=create().status(a.epic,a.wave)
    assert.equal(s.flash.wave.spent,2690)
    assert.equal(s.review.targets.astra.length,1)
    assert.deepEqual(s.review.targets.flash,["red"])
})

test("карточка отдельно показывает исчерпанный лимит ходов автора",()=>{
    const b={turns:8,maxTurns:8,wave:{remaining:50000,spent:0,reserved:0,limit:50000}}
    assert.match(budgetChips(b,false,String),/Ходы автора исчерпаны · 8\/8/)
    assert.doesNotMatch(budgetChips({...b,maxTurns:10},false,String),/исчерпаны/)
    assert.doesNotMatch(budgetChips(b,true,String),/исчерпаны/)
})

test("возврат одной попытки Flash только за указанный сбой без вердикта не меняет расходы и лимит Astra",t=>{
    const policy=structuredClone(split)
    const {book,create}=setup(t,policy)
    const ids=[]
    for(let i=0;i<3;i++){
        const f=book.reserve(screen)
        ids.push(f.id)
        f.finish("opencode",{in:800,out:200})
        if(i) book.verdict(a.epic,a.wave,f.id,"red")
    }
    const restore=policy.epics.demo.flash.restoreScreen={}
    restore["WV-0001"]=ids[1]
    assert.throws(()=>create().reserve(screen),/исчерпаны/)
    restore["WV-0001"]=ids[0]
    const before=create().status(a.epic,a.wave)
    assert.equal(before.flash.wave.spent,3000)
    assert.deepEqual(before.review.targets.flash,["error","red","red"])
    assert.equal(before.review.targets.astraLimit,2)
    assert.equal(before.review.targets.flashLimit,4)
    assert.equal(create().status(a.epic,b.wave).review.targets.flashLimit,3)
    const last=create().reserve(screen)
    last.finish("opencode",{in:800,out:200})
    assert.throws(()=>create().reserve(screen),/исчерпаны/)
})

test("новый цикл после конкретной красной Astra обновляет только попытки своей волны один раз",t=>{
    const policy=structuredClone(split)
    Object.assign(policy.epics.demo,{reviewCalls:{"WV-0001":2},astraWaves:["WV-0001"]})
    const {create}=setup(t,policy)
    const status=()=>create().status(a.epic,a.wave)
    const cycle=()=>{
        const f=create().reserve(screen)
        f.finish("opencode",{in:800,out:400})
        create().verdict(a.epic,a.wave,f.id,"green")
        const r=create().reserve({...finalReview,screenId:f.id})
        r.finish("codex",{in:800,out:400})
        create().verdict(a.epic,a.wave,r.id,"red")
        return r.id
    }
    create().reserve(author).finish("opencode",{in:30,out:5})
    cycle()
    const anchor=cycle()
    const previous=status()
    assert.equal(previous.review.capped,true)
    const setting=policy.epics.demo.reviewRoundAfter={"WV-0002":anchor}
    assert.throws(()=>create().reserve(screen),/исчерпаны/)
    setting["WV-0001"]=anchor
    const fresh=status()
    assert.equal(fresh.review.capped,false)
    assert.equal(fresh.turns,previous.turns)
    assert.equal(fresh.wave.spent,previous.wave.spent)
    assert.equal(fresh.flash.wave.spent,previous.flash.wave.spent)
    assert.deepEqual(fresh.review.targets.previous,previous.review.targets)
    assert.deepEqual(fresh.review.targets.flash,[])
    assert.throws(()=>create().reserve({...finalReview,screenId:anchor}),/зелёное/)
    cycle()
    cycle()
    assert.deepEqual(status().review.targets.astra,["red","red"])
    assert.throws(()=>create().reserve(screen),/исчерпаны/)
})

for (const reviewer of ["Flash","Astra"]) test("продление по кнопке после "+reviewer+" сохраняет расходы и выдаёт одну доставку",async t=>{
    const {reviewRenewal}=await import("./recovery-rules.mjs")
    const {reviewCapped}=await import("./review.mjs")
    const {deferredReview}=await import("./automatic-results.mjs")
    const {create,book}=setup(t,structuredClone(split))
    const {epic,key}=a, wave=a.wave.toUpperCase(), jobs=[]
    const slot={kind:"slot",exists:true,key,epic,wagon:wave,fp:"код",reviewScope:"план",reviewDocs:"док",stages:[{id:"review",done:false}]}
    const status=()=>create().status(epic,wave)
    const flashOnly=reviewer==="Flash"
    const attempt=()=>{
        const f=book.reserve(screen)
        f.finish("opencode",{in:800,out:400})
        book.verdict(epic,wave,f.id,flashOnly ? "red" : "green")
        let r
        if (!flashOnly) {
            r=book.reserve({...finalReview,screenId:f.id})
            r.finish("codex",{in:800,out:400})
            book.verdict(epic,wave,r.id,"red")
        }
        const id="j"+(jobs.length+1), verdict="ВОПРОСЫ"
        slot.review={jobId:id,fresh:true,verdict}
        jobs.push({id,task:"review",status:"fail",tree:key,epic,reviewWave:wave,reviewScope:slot.reviewScope,reviewDocs:slot.reviewDocs,fpStart:slot.fp,fpEnd:slot.fp,
            auto:true,reviewPending:true,requiresFlash:true,flashOnly,flashReservation:f.id,reviewReservation:r?.id,review:{verdict}})
    }
    book.reserve(author).finish("opencode",{in:120,out:20})
    attempt()
    assert.equal(reviewRenewal(slot,status(),jobs),undefined)
    if (flashOnly) attempt()
    attempt()
    const before=status(), request=reviewRenewal(slot,before,jobs)
    assert.equal(before.review.targets.exhausted,reviewer)
    assert.equal(request.job,jobs.at(-1).id)
    const updated={...slot,reviewScope:"новый",review:{...slot.review,fresh:false,pendingFeedback:true,feedbackBase:"base"}}
    const audited=[{...jobs.at(-1),audit:{base:"base"}}]
    assert.deepEqual(reviewRenewal(updated,before,audited),{...request,scope:"новый"})
    assert.equal(reviewRenewal(updated,before,jobs),undefined)
    for (const change of [{fp:"другой"},{reviewDocs:"другие"},{planError:"план"}])
        assert.equal(reviewRenewal({...updated,...change},before,audited),undefined)
    for (const change of [{feedbackBase:"другая"},{pendingFeedback:false},{jobId:"старый"},{reported:true},{verdict:"ЗА"}])
        assert.equal(reviewRenewal({...updated,review:{...updated.review,...change}},before,audited),undefined)
    for (const change of [{fp:"другой"},{reviewScope:"новый"},{readOnly:true},{wagon:"WV-9999"},{epic:"иной"},{verdict:{merged:true}}])
        assert.equal(reviewRenewal({...slot,...change},before,jobs),undefined)
    for (const change of [{cancelled:true},{reported:true},{reviewPending:false},{review:{verdict:"ЗА"}},{review:{}}])
        assert.equal(reviewRenewal(slot,before,[{...jobs.at(-1),...change}]),undefined)
    for (const change of [{wave:"WV-0002"},{epic:"другой"},{key:"иной"},{id:"старый"}])
        assert.throws(()=>book.renewReview({...request,...change}),/попытка/)
    book.renewReview(request)
    assert.throws(()=>create().renewReview(request),/попытка/)
    const after=status()
    for (const k of ["turns","maxTurns","flash","epic","wave"]) assert.deepEqual(after[k],before[k])
    assert.equal(after.review.capped,false)
    for (const role of ["flash","astra"]) {
        assert.deepEqual(after.review.targets[role],before.review.targets[role])
        const k=role+"Limit"
        assert.equal(after.review.targets[k],before.review.targets[k]+Number(reviewer.toLowerCase()===role))
    }
    const capped=()=>reviewCapped(key,jobs,slot,book.config(epic),status())
    assert.equal(capped(),false)
    assert.deepEqual(deferredReview(slot,request.job,jobs),[request.job])
    jobs.at(-1).reported=true
    assert.deepEqual(deferredReview(slot,request.job,jobs),[])
    attempt()
    if (!flashOnly) assert.equal(capped(),true)
    assert.equal(status().review.targets.exhausted,reviewer)
    assert.throws(()=>create().renewReview(request),/попытка/)
    assert.throws(()=>book.reserve(screen),/исчерпаны/)
})

test("после 3/3 и 2/2 один плюс разрешает ровно одну пару Flash и Astra с правкой и повторной сверкой",async t=>{
    const {book,create}=setup(t,{...split,epics:{demo:{...split.epics.demo,reviewCalls:{"WV-0001":2}}}})
    const {epic,key}=a, wave=a.wave.toUpperCase()
    const paid=(call,verdict)=>{
        const h=create().reserve(call)
        h.finish(call.runtime,{in:500,out:100})
        if (verdict) book.verdict(epic,wave,h.id,verdict)
        return h.id
    }
    const review=()=>paid({...finalReview,screenId:paid(screen,"green")},"red")
    paid(screen,"red")
    review()
    const id=review()
    const request={epic,wave,key,id,job:"j3",flashLimit:3,astraLimit:2}
    assert.deepEqual(book.renewReview(request),{flash:true,astra:true})
    const s=create().status(epic,wave)
    assert.equal(s.review.targets.flashLimit,4)
    assert.equal(s.review.targets.astraLimit,3)
    const {reviewStop}=await import("./review.mjs")
    const slot={key,wave,epic,stages:[{id:"review",done:false}]}
    const jobs=[1,2].map(n=>({id:"j"+n,tree:key,task:"review",reviewWave:wave,reviewInvoked:true}))
    assert.equal(reviewStop(slot,s,jobs,book.config(epic)),"")
    paid({...author,repair:true})
    review()
    assert.throws(()=>book.reserve(screen),/исчерпаны/)
    assert.throws(()=>book.renewReview(request),/попытка/)
    assert.equal(book.status(epic,wave).turns,1)
})

test("размер пакета Flash ограничивается остатком после резерва проверки",t=>{
    const {book}=setup(t,split)
    const chars=repairChars(book.status(a.epic,a.wave).repairAvailable)
    assert.ok(chars>48000)
    assert.throws(()=>book.reserve({...author,repair:true,chars:chars+1}),/Не хватает 1 токен/)
    assert.equal(book.status(a.epic,a.wave).turns,0)
    const hold=book.reserve({...author,repair:true,chars})
    assert.equal(book.status(a.epic,a.wave).flash.available,split.epics.demo.flash.screen)
    hold.finish("opencode",{in:800,out:400})
})
