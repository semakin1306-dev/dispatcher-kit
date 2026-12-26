import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { charge, createBudget } from "./token-budget.mjs"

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
