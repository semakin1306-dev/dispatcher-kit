import test from "node:test"
import assert from "node:assert/strict"
import {reviewTargets,slotUsage} from "./ui/review-targets.js"
import {verifyEditedSlot} from "./completion.mjs"

test("тир показывает обе серии текущего вагона с подписями и различает итог последнего выстрела",()=>{
    const targets={flashLimit:3,astraLimit:2,flash:[],astra:[]}
    const t={kind:"slot",budget:{review:{targets}}}
    assert.equal(reviewTargets({kind:"slot"}),"")
    assert.equal(reviewTargets({...t,kind:"orch"}),"")
    assert.equal(reviewTargets(t).match(/class="shot empty"/g).length,5)
    targets.flash=["red","green","green"]
    targets.astra=["red","running"]
    targets.exhausted="Astra"
    const active=reviewTargets(t,true)
    assert.match(active,/Идёт ревью/)
    assert.match(active,/Flash · попытка 1 · есть замечания/)
    assert.match(active,/Astra · попытка 2 · идёт проверка/)
    assert.doesNotMatch(active,/остановлен/)
    assert.match(reviewTargets(t),/нет подтверждённого вердикта/)
    targets.astra[1]="red"
    assert.match(reviewTargets(t),/Слот остановлен · лимит Astra/)
    targets.astra[1]="green"
    t.stages=[{id:"review",done:true}]
    assert.match(reviewTargets(t),/Ревью закрыто/)
    t.stages[0].done=false
    assert.doesNotMatch(reviewTargets(t),/Ревью закрыто/)
})

test("исчерпавший попытки слот не перезапускает даже проверки изменённой ветки",()=>{
    const t={review:{fresh:false,jobId:"j2",verdict:"ВОПРОСЫ"},stages:[{id:"tests"}]}
    assert.equal(verifyEditedSlot(t,{review:{capped:true,targets:{exhausted:"Flash"}}}),false)
})

import {budgetChips,epicBudgetChips} from "./ui/review-targets.js"

test("ходы автора сгруппированы по пять и не считаются попытками ревью",()=>{
    const t={kind:"slot",budget:{turns:3,maxTurns:50,turnStates:["paid","unknown","held"]}}
    const html=reviewTargets(t)
    assert.match(html,/Ходы 3\/50/)
    assert.equal(html.match(/turn-dot empty/g).length,47)
    assert.equal(html.match(/turn-dot used/g).length,1)
    assert.match(html,/Ход 2 · расход требует сверки/)
    assert.match(html,/Ход 3 · в резерве/)
    assert.equal(reviewTargets({...t,readOnly:true}),"")
    assert.match(reviewTargets({...t,budget:{turns:2,maxTurns:2}}),/Лимит ходов/)
    assert.equal(reviewTargets({...t,budget:{turns:199,maxTurns:500}}).match(/turn-dot /g).length,50)
})

test("остаток показан после резерва отдельно для вагона и эпика каждого провайдера",()=>{
    const wave={limit:100,spent:20,remaining:50,reserved:30}
    const epic={limit:1000,spent:20,remaining:950,reserved:30}
    const budget={wave,epic,flash:{wave:{...wave,spent:70,remaining:0},epic:{...epic,spent:70,remaining:900}}}
    const slot=budgetChips(budget,false,String)
    const trees=["другой","текущий","текущий"].map(id=>({epic:id,budget:id==="текущий" ? budget : {epic:wave}}))
    const panel=epicBudgetChips(trees,"текущий")
    assert.equal(epicBudgetChips(trees,"нет"),"")
    assert.equal(slot.match(/role="meter"/g).length,2)
    assert.equal(panel.match(/role="meter"/g).length,2)
    assert.doesNotMatch(slot,/Эпик/)
    assert.doesNotMatch(panel,/Волна/)
    const html=slot+panel
    for (const text of ["50%","95%","0%","90%","резерв 30","width:30%","Flash · Волна · осталось 0 из 100",
        "Codex · Эпик · осталось 950 из 1,0 тыс."]) assert.ok(html.includes(text),text)
    assert.doesNotMatch(html,/NaN|undefined/)
    assert.match(budgetChips({wave:{...wave,unknown:1}},false,String),/Сверить расход/)
    assert.doesNotMatch(budgetChips({error:true},false,String),/role="meter"/)
})

test("плюс у исчерпанной серии продолжает ревью, во время работы и без допуска кнопки нет",()=>{
    const targets={flashLimit:3,astraLimit:2,flash:["green","green"],astra:["red","red"],exhausted:"Astra"}
    const t={kind:"slot",budget:{review:{targets}},reviewAttempt:"b".repeat(64)}
    assert.match(reviewTargets(t),/Добавить одну попытку Astra/)
    assert.equal(reviewTargets(t).match(/data-act="addattempt"/g).length,1)
    assert.doesNotMatch(reviewTargets(t,true),/addattempt/)
    assert.doesNotMatch(reviewTargets(t,false,true),/addattempt/)
    assert.doesNotMatch(reviewTargets({...t,reviewAttempt:undefined}),/addattempt/)
    targets.flash.unshift("red")
    assert.match(reviewTargets(t),/по одной попытке Flash и Astra/)
    targets.exhausted=""
    targets.astraLimit++
    targets.flashLimit++
    assert.match(reviewTargets(t),/Осталась одна попытка/)
    assert.doesNotMatch(reviewTargets(t),/addattempt/)
})

test("две зелёные отметки относятся к старой базе до новой проверки",()=>{
    const targets={flashLimit:3,astraLimit:2,flash:["green"],astra:["green"]}
    const t={kind:"slot",budget:{review:{targets}},review:{previousBaseApproval:"j1"},stages:[{id:"review",done:false}]}
    assert.match(reviewTargets(t),/Одобрена прежняя база/)
    t.budget.review.pendingScreen=true
    assert.match(reviewTargets(t),/Сверка ответа Flash/)
    t.stages[0].done=true
    assert.match(reviewTargets(t),/Ревью закрыто/)
})

test("строка слота содержит серии ревью, ходы и два остатка волны без лимитов эпика",()=>{
    const wave={limit:100,spent:10,reserved:5,remaining:85}
    const targets={flashLimit:3,astraLimit:2,flash:["green","running"],astra:["green"]}
    const t={kind:"slot",budget:{turns:19,maxTurns:50,review:{targets},wave,flash:{wave},epic:wave}}
    const html=slotUsage(t,true,false)
    assert.match(html,/Flash · попытка 2 · идёт проверка/)
    assert.match(html,/Ходы автора · 19 из 50 · Осталось 31/)
    assert.match(html,/19\/50/)
    assert.equal(html.match(/<strong>85%<\/strong>/g).length,2)
    assert.match(html,/резерв 5/)
    assert.match(html,/Codex · Волна · осталось 85 из 100/)
    assert.doesNotMatch(html,/Эпик|turn-grid|shot-status|NaN|undefined/)
    assert.equal(slotUsage({kind:"slot"}),"")
    assert.equal(slotUsage({...t,kind:"orch"}),"")
    t.budget.turns=50
    targets.flash=["red","red","red"]
    targets.exhausted="Flash"
    t.reviewAttempt="a".repeat(64)
    const stopped=slotUsage(t,false,false)
    assert.match(stopped,/Ходы автора исчерпаны/)
    assert.match(stopped,/Слот остановлен · лимит Flash/)
    assert.match(stopped,/data-act="addattempt"/)
    assert.doesNotMatch(slotUsage(t,true,false),/data-act="addattempt"/)
})
