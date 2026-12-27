import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {createBudget} from "./token-budget.mjs"
import {ASTRA,FLASH} from "./flash.mjs"
import {runCheckedFlash} from "./flash-checkpoint.mjs"
import {preparationRecovery} from "./review-scope.mjs"
import {freezeTree,verifyCopy} from "./audit-tree.mjs"
import {comparisonsFor} from "./audit-delta.mjs"

const slot={epic:"demo",key:"slot",wave:"WV-0001"}
const limits={wave:500000,epic:1000000,turn:30000,review:70000,orch:20000,orchLimit:40000,turns:3,
    epics:{demo:{flash:{epic:300000,wave:300000,turn:30000,screen:80000}}}}
const green=JSON.stringify({status:"green",findings:[]})
const red=JSON.stringify({status:"red",findings:[{file:"x",line:1,defect:"нет поля",example:"пусто",fix:"добавить поле"}]})
const directory=t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"screen-test-"))
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    return dir
}
function setup(t,text=green) {
    const file=path.join(directory(t),"budget.json")
    const create=()=>createBudget(file,limits)
    const budget=create()
    const job={id:"j1",task:"review",auto:true,tree:slot.key,epic:slot.epic,reviewWave:slot.wave,
        fpStart:"fp",reviewScope:"scope",preflightScope:"scope",reviewDocs:"docs",status:"running"}
    const input={job,budget,subject:["ветка","снимок","права"],files:["x"],input:"текст задания",
        run:store=>{
            const h=budget.reserve({...slot,kind:"screen",model:FLASH})
            job.flashReservation=h.id
            let receipt
            try { receipt=store(text) }
            finally { h.finish("opencode",{in:80000,out:100},undefined,receipt) }
        },verify:()=>{}}
    const status=()=>create().status(slot.epic,slot.wave)
    const rows=()=>JSON.parse(fs.readFileSync(file,"utf8")).rows
    return {input,job,budget,create,file,status,rows}
}

test("после оплаченного ответа недоступен список файлов — повторяется только локальная сверка",async t=>{
    const {input,budget,job,status,rows}=setup(t)
    let attempts=0
    const result=await runCheckedFlash({...input,verify:()=>{
        assert.equal(status().review.pendingScreen,true)
        assert.equal(rows()[0].verdict,undefined)
        assert.throws(()=>budget.reserve({...slot,kind:"review",model:ASTRA,screenId:job.flashReservation}),/сверку/)
        if (++attempts===1) throw Error("Не удалось получить полный список файлов для аудита")
    }})
    assert.equal(result.status,"green")
    assert.equal(attempts,2)
    assert.equal(rows().length,1)
    assert.equal(rows()[0].verdict,"green")
    assert.equal(rows()[0].screenCheck,undefined)
    assert.equal(status().flash.wave.spent,80100)
    budget.reserve({...slot,kind:"review",model:ASTRA,screenId:job.flashReservation})
})

async function interrupted(t,text=red,prior=0,reviewCards=[]) {
    const {input,job,budget,create,...info}=setup(t,text)
    job.reviewCards=reviewCards
    for (let n=0;n<prior;n++) {
        const h=budget.reserve({...slot,kind:"screen",model:FLASH})
        h.finish("opencode",{in:80000,out:100})
        budget.verdict(slot.epic,slot.wave,h.id,"red")
    }
    await assert.rejects(runCheckedFlash({...input,run:store=>{
        input.run(store)
        throw Error("имитация отключения сервера")
    }}),/отключения/)
    job.status="interrupted"
    const resumed={...input,previous:job,budget:create(),job:{...job,id:"j2",flashReservation:undefined,status:"running",flashCheckFailed:undefined},
        run:()=>assert.fail("платный повтор запрещён")}
    return {...info,resumed}
}

test("подтверждения Flash переживают обрыв и локальную сверку без повторного вызова",async t=>{
    const id="rc-j4-2",evidence="Проверка границы добавлена в x.ts"
    const card={id,jobId:"j4",author:{name:"F"},status:"open",severity:"blocking"}
    const text=JSON.stringify({...JSON.parse(red),checked:[{id,evidence}]})
    const {resumed,rows}=await interrupted(t,text,0,[card])
    const result=await runCheckedFlash(resumed)
    assert.deepEqual(result.checked,["ПРОВЕРЕНО "+id+" "+evidence])
    assert.equal(rows().length,1)
    assert.equal(rows()[0].verdict,"red")
})

test("после рестарта сверяется последняя попытка Flash даже при недостаточном остатке на новый вызов",async t=>{
    const {resumed,status,rows,file}=await interrupted(t,red,2)
    assert.equal(status().flash.blocked,true)
    assert.equal(status().review.blocked,false)
    assert.equal(status().review.targets.exhausted,"")
    assert.equal(status().review.targets.flash.at(-1),"running")
    assert.ok(!JSON.stringify(status()).includes("нет поля"))
    assert.ok(!fs.readFileSync(file,"utf8").includes("текст задания"))
    if (process.platform!=="win32") assert.equal(fs.statSync(file).mode&0o077,0)
    assert.throws(()=>resumed.budget.reserve({...slot,kind:"screen",model:FLASH}),/сверку/)
    let checks=0
    const result=await runCheckedFlash({...resumed,verify:()=>checks++})
    assert.equal(checks,1)
    assert.equal(resumed.job.flashReservation,resumed.previous.flashReservation)
    assert.equal(result.status,"red")
    assert.match(result.findings[0],/нет поля/)
    assert.equal(status().review.targets.exhausted,"Flash")
    assert.equal(rows().length,3)
    assert.equal(rows()[2].screenCheck,undefined)
    assert.equal(rows()[2].verdict,"red")
})

test("источник, права, запрос, код, документы, план и отмена ограничивают восстановление",async t=>{
    for (const patch of [{subject:["ветка","снимок","новые права"]},{input:"изменённый текст"},
        {fpStart:"иной"},{reviewDocs:"другие"},{reviewScope:"другой"},{cancelled:true},{jobId:"j8"},{lostReservation:true}]) {
        const {resumed,rows}=await interrupted(t)
        if (patch.subject || patch.input) Object.assign(resumed,patch)
        else if (patch.jobId) resumed.previous.id=patch.jobId
        else if (patch.lostReservation) delete resumed.previous.flashReservation
        else Object.assign(resumed.job,patch)
        await assert.rejects(runCheckedFlash(resumed),/Условия|отменена/)
        assert.equal(rows().length,1)
        assert.equal(rows()[0].verdict,undefined)
        assert.equal(resumed.job.flashCheckFailed,true)
    }
})

test("изменённый ответ, неизвестная оплата и истечение срока не дают допуска",async t=>{
    for (const fault of ["ответ","оплата","срок"]) {
        const {resumed,rows,file}=await interrupted(t)
        const records=rows()
        if (fault==="ответ") records[0].screenCheck.result={status:"green",findings:[]}
        if (fault==="оплата") records[0].state="unknown"
        if (fault==="срок") records[0].screenCheck.at-=3600000
        fs.writeFileSync(file,JSON.stringify({version:1,rows:records}))
        await assert.rejects(runCheckedFlash(resumed),/повреждён или устарел/)
        assert.equal(rows()[0].verdict,undefined)
    }
})

test("через полчаса ответ удаляется, отметка об оплате предотвращает второе списание",async t=>{
    const {resumed,rows}=await interrupted(t)
    resumed.budget.expireScreens()
    const later=Date.now()+31*60000
    t.mock.method(Date,"now",()=>later)
    resumed.budget.expireScreens()
    assert.equal(rows()[0].screenCheck,undefined)
    assert.ok(!JSON.stringify(rows()).includes("нет поля"))
    assert.equal(rows()[0].state,"paid")
    await assert.rejects(runCheckedFlash({...resumed,previous:null}),/нет подтверждённого ответа/)
    assert.equal(rows().length,1)
    assert.equal(resumed.job.flashCheckFailed,true)
})

test("невалидный ответ учитывается, а повторная недоступность и подмена снимка останавливают сверку",async t=>{
    const invalid=setup(t,"не JSON")
    await assert.rejects(runCheckedFlash(invalid.input),/не вернул JSON/)
    assert.equal(invalid.rows()[0].state,"paid")
    assert.equal(invalid.rows()[0].screenCheck,undefined)
    for (const [message,count] of [["Не удалось получить полный список файлов для аудита",2],["Снимок изменён",1]]) {
        const {input,job,rows}=setup(t)
        let checks=0
        await assert.rejects(runCheckedFlash({...input,verify:()=>{checks++;throw Error(message)}}),new RegExp(message))
        assert.equal(checks,count)
        assert.equal(rows()[0].verdict,undefined)
        assert.equal(rows().length,1)
        Object.assign(job,{status:"fail",endedAt:Date.now(),fpEnd:job.fpStart})
        assert.match(preparationRecovery(job,{...slot,fp:"fp",reviewScope:"scope",reviewDocs:"docs"}).preflightBlock,/Сверьте ответ/)
    }
})

test("сравнения двух баз за одну подготовку читают текущую копию один раз и сверяют изменённые файлы",async t=>{
    const data=directory(t),dir=path.join(data,"src")
    fs.mkdirSync(dir)
    execFileSync("git",["init","-q"],{cwd:dir})
    const snapshots=[]
    for (const text of ["один","два","три"]) {
        fs.writeFileSync(path.join(dir,"x"),text)
        snapshots.push(await freezeTree(data,dir,"scope","base"))
    }
    const [one,two,three]=snapshots,seen=[]
    const compare=comparisonsFor(three,(snapshot,index)=>{
        seen.push(snapshot.content)
        return verifyCopy(snapshot,index)
    })
    assert.match(await compare(one.content,{strict:true}),/-один/)
    assert.match(await compare(two.content,{strict:true}),/-два/)
    assert.deepEqual(seen,[one.content,three.content,two.content])
    fs.chmodSync(path.join(three.dir,"x"),0o600)
    fs.writeFileSync(path.join(three.dir,"x"),"подмена")
    await assert.rejects(compare(one.content,{strict:true}),/изменился/)
    await assert.rejects(comparisonsFor(three)(two.content,{strict:true}),/изменён/)
    // Восстановили целостность копии. Новая подготовка заново сверяет её с базой.
    fs.writeFileSync(path.join(three.dir,"x"),"три")
    assert.match(await comparisonsFor(three)(two.content,{strict:true}),/\+три/)
})
