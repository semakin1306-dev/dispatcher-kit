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
