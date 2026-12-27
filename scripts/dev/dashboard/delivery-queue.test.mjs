// Проверка общей очереди на диске с локальной заменой автора. Проект и модели не нужны.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"

test("после перезапуска, освобождения слота и одновременного нажатия замечание доходит один раз",async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"delivery-queue-"))
    const key="slot-demo",epic="demo",wave="WV-0001",branch="dev/wv-0001-demo"
    const cwd=path.join(dir,key)
    fs.mkdirSync(path.join(dir,"logs"))
    fs.mkdirSync(path.join(cwd,"apps","web"),{recursive:true})
    const git=(...args)=>execFileSync("git",args,{cwd})
    git("init","-q","-b","staging")
    git("-c","user.name=test","-c","user.email=t@t","commit","-qm","начало","--allow-empty")
    git("checkout","-qb",branch)
    fs.writeFileSync(path.join(cwd,"apps/web/a.js"),"export const value=1")
    Object.assign(process.env,{DASH_DATA:dir,DISPATCHER_MAIN:cwd,DISPATCHER_WT:dir,DASH_RELIABILITY:"attempts"})
    await import("./wiring.mjs")
    const {settled}=await import("./store.mjs")
    const {S}=await import("./state.mjs")
    const {settings,logPath}=await import("./config.mjs")
    const {TREES}=await import("./trees.mjs")
    const {loadJobs,jobList}=await import("./jobs.mjs")
    const {loadRuns,flushRuns}=await import("./runner.mjs")
    const {rebuildOne}=await import("./snapshot.mjs")
    const {agents}=await import("./agents.mjs")
    const {loadStationMarks,loadSummaries}=await import("./stations.mjs")
    const {loadInbox,inboxCards}=await import("./inbox.mjs")
    const {setModuleStates}=await import("./modules.mjs")
    const {claim,progress,pending,resultsOperation}=await import("./attempts.mjs")
    const {queueResult,resultQ,retryDeferredResults,restorePendingResults,sendBatch,flushResults}=await import("./relay.mjs")
    t.after(async()=>{
        for (const q of resultQ.values()) clearTimeout(q.timer)
        clearTimeout(S.saveTimer)
        await settled()
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100})
    })
    setModuleStates({review:true})
    loadJobs([])
    loadInbox()
    loadStationMarks()
    loadSummaries()
    S.EPIC={id:epic,slots:[{slot:key,branch}],orch:{path:cwd}}
    S.EPICS=[S.EPIC]
    settings.autoTrain=true
    settings.autoResults=false
    TREES.push({key,kind:"slot",tag:"Т1",path:cwd,plannedBranch:branch,epic,area:"web"})
    const snap=await rebuildOne(key)
    const messages=[]
    const agent={key,cwd,model:"demo",pending:new Map(),rev:0,items:[],busy:true,rt:{send:text=>messages.push(text)}}
    agents.set(key,agent)
    const job={id:"j1",epic,tree:key,task:"review",label:"Ревью",auto:true,reviewWave:wave,
        status:"fail",endedAt:Date.now(),fpStart:snap.fp,fpEnd:snap.fp,reviewScope:snap.reviewScope,
        reviewDocs:snap.reviewDocs,reviewDocsEnd:snap.reviewDocs,review:{verdict:"ВОПРОСЫ",text:"Замечание к проверке"}}
    jobList().push(job)
    queueResult(job)
    flushRuns()
    assert.equal(resultQ.has(key),false)
    loadJobs(loadRuns())
    restorePendingResults()
    const slot=await rebuildOne(key)
    const retry=()=>retryDeferredResults(key)
    await retry()
    assert.equal(messages.length,0)
    agent.busy=false
    settings.autoTrainOff={[key]:true}
    await retry()
    settings.autoTrainOff={}
    for (const patch of [{fp:"другой"},{wave:"WV-0002"},{fpHeldSince:Date.now()},
        {review:{...slot.review,fresh:false,pendingFeedback:false}},{review:{...slot.review,jobId:"j2"}}]) {
        const old={...slot}
        Object.assign(slot,patch)
        await retry()
        for(const k of Object.keys(patch)) slot[k]=old[k]
    }
    assert.equal(messages.length,0)
    assert.equal(jobList()[0].reviewPending,true)
    const batch=retry()
    assert.equal((await sendBatch(key,[job.id])).code,409)
    await Promise.all([batch,retry(),retryDeferredResults()])
    await agent.sendQ
    assert.equal(messages.length,1,JSON.stringify(agent.items))
    assert.match(messages[0],/Замечание к проверке/)
    assert.equal(loadRuns()[0].reported,true)
    assert.ok(!loadRuns()[0].reviewPending)
    progress(agent.operation,"returned")
    agent.operation=null
    agent.busy=false
    // Журнал мог остаться со старым адресом. Уже подтверждённая доставка не выдаёт нового хода.
    loadJobs([job])
    await retry()
    assert.equal(messages.length,1)
    assert.equal(job.reported,true)

    const failed={id:"j2",epic,tree:key,task:"typecheck",label:"Проверка типов",auto:true,status:"fail",
        resultWave:wave,resultBranch:branch,fpStart:snap.fp,fpEnd:snap.fp,endedAt:Date.now()}
    fs.writeFileSync(logPath("j2"),"apps/web/a.js(2,1): error TS2552: Cannot find name 'value'.")
    jobList().push(failed)
    queueResult(failed)
    clearTimeout(resultQ.get(key).timer)
    await flushResults(key,0)
    assert.ok(inboxCards().some(c=>c.kind==="result" && c.jobs.includes(failed.id)))
    assert.equal(messages.length,1)
    settings.autoResults=true
    await rebuildOne(key)
    await Promise.all([retry(),retryDeferredResults()])
    await agent.sendQ
    assert.equal(messages.length,2,JSON.stringify(inboxCards()))
    assert.match(messages[1],/TS2552/)
    assert.ok(failed.reported)
    progress(agent.operation,"returned")
    agent.busy=false
    agent.operation=null

    // При обрыве с неизвестным результатом и без живого агента нужна сверка.
    const uncertain={...failed,id:"j3",reported:false,resultPending:true}
    jobList().push(uncertain)
    const id=resultsOperation(dir,key,wave,[uncertain.id])
    const op=claim(dir,{key,wave,id,kind:"results",model:"demo",input:"Ошибка"})
    progress(op,"unknown")
    await retry()
    await retryDeferredResults()
    assert.ok(!uncertain.reported)
    assert.equal(pending(dir,key).attempt,op.row.attempt)
    assert.equal(messages.length,2)
})
