// Проверяем путь от «+» до выдачи замечаний, без обращения к сервисам моделей.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync,spawnSync} from "node:child_process"
import {Readable} from "node:stream"
import {EventEmitter} from "node:events"

test("после «+» одна доставка большого замечания, исправление, сверки и влив только в тестовый staging",async t=>{
    const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"review-attempt-")))
    const key="slot-demo",epic="demo",wave="WV-0001",branch="dev/wv-0001-demo"
    const cwd=path.join(dir,key),main=path.join(dir,"main"),file="apps/web/a.mjs"
    const g=(repo,...args)=>execFileSync("git",args,{cwd:repo,encoding:"utf8"}).trim()
    const git=(...args)=>g(cwd,...args)
    fs.mkdirSync(path.join(dir,"logs"))
    fs.mkdirSync(path.join(main,"apps","web"),{recursive:true})
    g(main,"init","-q","-b","staging")
    g(main,"config","user.name","test")
    g(main,"config","user.email","t@t")
    fs.writeFileSync(path.join(main,file),"export const valid = x => typeof x === 'object'\n")
    fs.writeFileSync(path.join(main,"guard.mjs"),'import "./apps/web/a.mjs"\n')
    fs.writeFileSync(path.join(main,"list.mjs"),'console.log("guard.mjs\\ncheck.mjs")\n')
    fs.writeFileSync(path.join(main,"check.mjs"),[
        'import {valid} from "./apps/web/a.mjs"',
        'import assert from "node:assert/strict"',
        'assert.equal(valid([]),false)',
        'assert.equal(valid(null),false)',
        'assert.equal(valid({}),true)',
        'console.log("3 passed")'
    ].join("\n"))
    g(main,"add",".")
    g(main,"commit","-qm","начало")
    g(main,"worktree","add","-qb",branch,cwd)
    const source=path.join(cwd,file)
    fs.appendFileSync(source,"// Проверяем тип значения\n")
    const broken=spawnSync(process.execPath,["check.mjs"],{cwd,encoding:"utf8"})
    assert.equal(broken.status,1)
    assert.match(broken.stderr,/AssertionError/)
    const project=JSON.parse(fs.readFileSync(new URL("../../../test/fixtures/project.demo.json",import.meta.url)))
    project.slotPrepare=[]
    project.fullRun={task:"all-tests",listCmd:"node list.mjs",listRe:"^([a-z]+\\.mjs)$",runDir:true}
    project.tasks={
        lint:{label:"Совместимость",group:"Гарды",run:"node guard.mjs",gate:true},
        "all-tests":{label:"Проверка общей ветки",group:"Тесты",run:"node {input}",input:{label:"Набор"}},
        "web-test":{label:"Проверка значений",group:"Тесты",run:"node check.mjs"}
    }
    project.areas={web:{title:"Витрина",paths:["apps/web/**"],tasks:["web-test"]}}
    project.repo.main=main
    project.repo.worktrees=dir
    process.env.DISPATCHER_PROJECT=path.join(dir,"dispatcher.project.json")
    fs.writeFileSync(process.env.DISPATCHER_PROJECT,JSON.stringify(project))
    process.env.DASH_DATA=dir
    process.env.DISPATCHER_MAIN=main
    process.env.DISPATCHER_WT=dir
    process.env.DASH_FACTORY=""
    process.env.DASH_TOKEN_BUDGET=JSON.stringify({turns:10,wave:500000,epic:1000000,review:70000,turn:30000,orch:20000,orchLimit:50000,
        epics:{demo:{flash:{turn:9000,screen:12000,wave:300000,epic:500000}}}})
    await import("./wiring.mjs")
    const {resultQ}=await import("./relay.mjs")
    const {settled}=await import("./store.mjs")
    t.after(async()=>{
        // После полного прогона Git ещё может читать папки снимка. Не блокируем его завершение при уборке.
        await S.rebuilding
        for (const q of resultQ.values()) clearTimeout(q.timer)
        resultQ.clear()
        clearTimeout(S.saveTimer)
        await settled()
        await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:100})
    })
    const {setModuleStates}=await import("./modules.mjs")
    setModuleStates({review:true})
    const {settings,TOKEN}=await import("./config.mjs")
    const {S}=await import("./state.mjs")
    const {TREES}=await import("./trees.mjs")
    const {loadJobs,jobList}=await import("./jobs.mjs")
    const {rebuildOne}=await import("./snapshot.mjs")
    const {agents}=await import("./agents.mjs")
    const {budget}=await import("./service-usage.mjs")
    const {FLASH}=await import("./flash.mjs")
    const {api}=await import("./http.mjs")
    const {reviewRenewal}=await import("./recovery-rules.mjs")
    const {digestKey}=await import("./attempts.mjs")
    const {reviewTargets}=await import("./ui/review-targets.js")
    const {loadStationMarks,loadSummaries}=await import("./stations.mjs")
    const {loadInbox}=await import("./inbox.mjs")
    loadJobs([])
    loadInbox()
    const {loadAcceptance}=await import("./accept.mjs")
    loadAcceptance()
    loadStationMarks()
    loadSummaries()
    S.EPIC={id:epic,slots:[{slot:key,branch}],orch:{path:cwd}}
    S.EPICS=[S.EPIC]
    settings.autoTrain=true
    TREES.push({key,kind:"slot",tag:"Т1",path:cwd,plannedBranch:branch,epic,area:"web"})
    const snap=await rebuildOne(key)
    const {decompose,taskPlan,bindTask}=await import("./decomposition.mjs")
    const {prepareFlash,flashSlot}=await import("./flash-slot.mjs")
    const {PROJECT}=await import("../slots.mjs")
    const local={node:Number(process.versions.node.split(".")[0]),tools:["git"],fixtures:"объект",cleanup:"откат",services:[]}
    const task={wave,area:"web",files:[file],read:[],title:"Проверка",result:"Принимать только объект",checks:["web-test"],environment:"local",
        negative:"массив",control:"объект",exclude:"другие поля"}
    const owner={slot:key,branch,area:"web",title:wave+" "+task.title}
    const scope={id:epic,slots:[owner],decomposition:decompose({tasks:[task],environments:{local}},PROJECT)}
    const planFile=path.join(dir,"plan.md")
    fs.writeFileSync(planFile,taskPlan(bindTask(scope,wave,owner)).join("\n"))
    const ctx={root:cwd,epic:scope,key,wave,planFile,project:PROJECT}
    const messages=[],events=[]
    const rt=flashSlot({context:()=>ctx,active:()=>true,emit:e=>events.push(e),run:async input=>{
        messages.push(input)
        const edits=[{file,before:"typeof x === 'object'",after:"x !== null && typeof x === 'object' && !Array.isArray(x)"}]
        return {text:JSON.stringify({edits,report:"rc-j3-0 ИСПРАВЛЕНО: в valid добавлены проверки массива и null"}),usage:{in:31000,out:150}}
    }})
    // Длины пакетов из остановок. Учитываем весь конверт с планом и источниками.
    const build=(message)=>prepareFlash(ctx,"results",message,{review:true}).input
    for (const n of [48807,49126,50601,52145,66767]) {
        const input=build("о".repeat(n-build("Конец.").length)+"Конец.")
        assert.equal(input.length,n)
        assert.match(input,/Конец\./)
    }
    const prepare=(kind,text,...args)=>rt.prepare(kind,text+"\n"+"о".repeat(65000)+"Конец.",...args)
    const agent={key,cwd,model:FLASH,runtimeName:"opencode",pending:new Map(),rev:0,items:[],rt:{prepare,send:()=>rt.send()}}
    agents.set(key,agent)
    for (let i=1;i<=3;i++) {
        const f=budget.reserve({key,epic,wave,kind:"screen",model:FLASH,runtime:"opencode"})
        f.finish("opencode",{in:800,out:400})
        budget.verdict(epic,wave,f.id,"red")
        jobList().push({id:"j"+i,tree:key,task:"review",label:"Ревью",auto:true,requiresFlash:true,epic,reviewWave:wave,flashOnly:true,
            status:"fail",reviewPending:i===3,reported:i<3,fpStart:snap.fp,fpEnd:snap.fp,reviewScope:snap.reviewScope,reviewDocs:snap.reviewDocs,reviewDocsEnd:snap.reviewDocs,
            review:{verdict:"ВОПРОСЫ",text:"Замечание к проверке "+i},summary:"Замечание к проверке "+i,flashReservation:f.id})
    }
    // Уточнили план после отказа, код прежний. Проверка не засчитывается,
    // автору по кнопке нужны и блокер, и рекомендация из последнего ревью.
    const {findingCards}=await import("./review-findings.mjs")
    const last=jobList().at(-1)
    const text=["ВЕРДИКТ: ВОПРОСЫ","- "+file+":1 — Замечание к проверке 3 ¦ null ¦ web-test ¦ отклонить массив и null",
        "- [ЗАМЕТКА] "+file+":2 — Уточнить пример для обычного объекта"].join("\n")
    const verdict="ВОПРОСЫ"
    last.review={text,verdict,replyProtocol:2,findings:findingCards([{text,verdict}],last)}
    last.audit={base:git("rev-parse","staging")}
    last.reviewScope="предыдущий план"
    const slot=await rebuildOne(key)
    assert.equal(slot.review.fresh,false)
    assert.equal(slot.review.pendingFeedback,true)
    const balance=budget.status(epic,wave)
    const offer=reviewRenewal(slot,balance,jobList())
    assert.ok(offer)
    const html=reviewTargets({...slot,budget:balance,reviewAttempt:digestKey(offer)})
    const attempt=html.match(/data-act="addattempt" data-id="(\w+)"/)?.[1]
    assert.ok(attempt)
    async function press() {
        const url=new URL("http://127.0.0.1/api/review-attempt")
        const req=Readable.from([JSON.stringify({tree:key,attempt})])
        Object.assign(req,{method:"POST",url:url.pathname,headers:{"x-dash-token":TOKEN,"x-dash-epic":epic}})
        const res=new EventEmitter()
        res.writeHead=code=>{res.code=code}
        res.end=text=>{res.body=JSON.parse(text);res.emit("finish")}
        await api(req,res,url)
        return res.code
    }
    settings.autoTrainOff={[key]:true}
    assert.equal(await press(),409)
    settings.autoTrainOff={}
    assert.equal(await press(),200)
    await agent.sendQ
    assert.equal(events.at(-1)?.ok,true,events.at(-1)?.why)
    assert.ok(messages[0].length>48000)
    assert.match(messages[0],/Конец\./)
    assert.equal(messages.length,1,JSON.stringify(agent.items))
    assert.match(messages[0],/Замечание к проверке 3/)
    assert.match(messages[0],/\[ЗАМЕТКА\].*Уточнить пример/)
    assert.ok(messages[0].includes('"requiredIds":["rc-j3-0"]'))
    assert.deepEqual(events.at(-1).flashFiles,[file])
    assert.equal(jobList().at(-1).reported,true)
    assert.equal(await press(),409)
    assert.equal(messages.length,1)
    assert.equal(budget.status(epic,wave).review.targets.flashLimit,4)
    settings.autoTrain=false
    agents.delete(key)
    loadJobs(jobList())
    await finish({dir,main,cwd,key,epic,wave,branch,file,git,g,rebuildOne,jobList,budget})
})

async function finish({dir,main,cwd,key,epic,wave,branch,file,git,g,rebuildOne,jobList,budget}) {
    const {runTask}=await import("./autochain.mjs")
    const {preflight,recipe}=await import("./pipeline.mjs")
    const {setTimeout:delay}=await import("node:timers/promises")
    git("add",file)
    git("commit","-qm","Исправление формата")
    await rebuildOne(key)
    for (const task of ["lint","web-test"]) {
        const j=await runTask(key,task,"")
        assert.ok(j,task)
        const until=Date.now()+15000
        while (!["ok","fail","cancelled","interrupted"].includes(j.status) && Date.now()<until) await delay(20)
        assert.equal(j.status,"ok",task+" "+j.summary)
    }
    const snap=await rebuildOne(key)
    const gate=()=>preflight("merge",key)
    const rejected=await gate()
    assert.equal(rejected.checks.find(c=>c.id==="review")?.ok,false)
    const {freezeTree,verifyCopy,liveId}=await import("./audit-tree.mjs")
    const {parseReview}=await import("./review.mjs")
    const {FLASH,ASTRA}=await import("./flash.mjs")
    const base=git("rev-parse","staging")
    const frozen=await freezeTree(dir,cwd,snap.reviewScope,base)
    const review={id:"j900",tree:key,epic,reviewWave:wave,task:"review",status:"running",requiresFlash:true,startedAt:Date.now(),
        fpStart:snap.fp,fpEnd:snap.fp,reviewScope:snap.reviewScope,reviewDocs:snap.reviewDocs,reviewDocsEnd:snap.reviewDocs,
        reviewPlan:{required:["A"]},audit:{base,content:frozen.content,id:frozen.id,complete:false}}
    const {runCheckedFlash}=await import("./flash-checkpoint.mjs")
    const {preparationRecovery}=await import("./review-scope.mjs")
    const {automaticResults}=await import("./automatic-results.mjs")
    const {idleRoute}=await import("./idle.mjs")
    const previous={...review,id:"j898",auto:true,reviewPreflight:true,preflightScope:snap.reviewScope,status:"fail",endedAt:Date.now(),
        summary:"✗ Flash — нет проверенной разницы с j3. Истекло время сравнения снимков"}
    // Нет вердикта — ни сообщения автору, ни списания до проверки причины.
    assert.deepEqual(automaticResults(key,[previous.id],[previous],snap.fp),{held:[previous.id],ready:[]})
    const retry=preparationRecovery(previous,snap)
    assert.equal(retry.preflightRetryAt,previous.endedAt+60000)
    const idle={t:{...snap,review:retry},silentOk:true,lastJobEnd:previous.endedAt}
    assert.equal(idleRoute({...idle,now:retry.preflightRetryAt-1}).act,"")
    assert.equal(idleRoute({...idle,now:retry.preflightRetryAt+1}).act,"chain")
    let calls=0, checks=0
    const input=fs.readFileSync(path.join(frozen.dir,file),"utf8")
    const result=await runCheckedFlash({job:review,budget,subject:{base,branch,content:frozen.content},files:[file],input,previous,
        run:async store=>{
            calls++
            const call=budget.reserve({key,epic,wave,kind:"screen",runtime:"opencode",model:FLASH})
            review.flashReservation=call.id
            call.finish("opencode",{in:800,out:400},undefined,store(JSON.stringify({status:"green",findings:[]})))
        },
        verify:async()=>{
            if (++checks===1) {
                assert.ok(budget.status(epic,wave).review.pendingScreen)
                assert.throws(()=>budget.reserve({key,epic,wave,kind:"screen",runtime:"opencode",model:FLASH}))
                throw Error("Не удалось получить полный список файлов для аудита")
            }
            await verifyCopy(frozen)
            assert.equal(await liveId(cwd),frozen.content)
        }})
    assert.equal(calls,1)
    assert.equal(checks,2)
    assert.equal(result.status,"green")
    review.flashGate={model:FLASH,status:result.status,snapshot:frozen.id,scope:snap.reviewScope}
    review.reviewInvoked=true
    const final=budget.reserve({key,epic,wave,kind:"review",runtime:"codex",model:ASTRA,screenId:review.flashReservation})
    final.finish("codex",{in:1200,out:400})
    review.reviewReservation=final.id
    assert.match(fs.readFileSync(path.join(frozen.dir,file),"utf8"),/!Array\.isArray\(x\)/)
    fs.writeFileSync(path.join(dir,"logs",review.id+".log"),"── ревьюер A · "+ASTRA+" ──\nВЕРДИКТ: ЗА\n")
    await verifyCopy(frozen)
    assert.equal(await liveId(cwd),frozen.content)
    review.audit.complete=true
    review.status="ok"
    review.code=0
    review.endedAt=Date.now()
    parseReview(review)
    assert.equal(review.review?.verdict,"ЗА")
    jobList().push(review)
    const {loadJobs}=await import("./jobs.mjs")
    loadJobs(jobList())
    await rebuildOne(key)
    const ready=await gate()
    assert.equal(ready.ok,true,JSON.stringify(ready.checks.filter(c=>c.ok===false)))
    const step=recipe("merge",{slotKey:key,branch,pin:ready.pin}).steps[0]
    const before=fs.readFileSync(path.join(cwd,file))
    fs.appendFileSync(path.join(cwd,file),"// После проверки\n")
    await assert.rejects(step.verifyPin,/изменилась/)
    fs.writeFileSync(path.join(cwd,file),before)
    await step.verifyPin()
    const {autoMerge}=await import("./auto-merge.mjs")
    const {settings}=await import("./config.mjs")
    const {rebuildFresh}=await import("./snapshot.mjs")
    const advance=async expected=>{
        fs.writeFileSync(path.join(main,"guard.mjs"),[
            'import {valid} from "./apps/web/a.mjs"',
            'import assert from "node:assert/strict"',
            'assert.equal(valid([]),'+expected+')'
        ].join("\n"))
        g(main,"commit","-qam","Независимая правка проверки")
        await rebuildFresh()
        const check=await gate()
        assert.ok(check.ok,JSON.stringify(check.checks.filter(c=>c.ok===false)))
        assert.equal(check.pin.source,ready.pin.source)
        assert.notEqual(check.pin.base,ready.pin.base)
        return check.pin
    }
    // Каждый набор в отдельности зелёный. Противоречие заметно только на совмещённом дереве.
    const red=await advance(true)
    // Указанная зависимость требует синхронизации, даже если изменены разные файлы.
    const {S}=await import("./state.mjs")
    g(main,"branch","dev/supplier",red.base)
    S.EPIC.slots.push({slot:"supplier",branch:"dev/supplier"})
    S.EPIC.slots[0].after=["supplier"]
    const dep=(await gate()).checks.find(c=>c.id==="dep" && !c.ok)
    assert.match(dep?.text,/нет кода зависимости/)
    delete S.EPIC.slots[0].after
    S.EPIC.slots.pop()
    execFileSync(process.execPath,["guard.mjs"],{cwd:main})
    execFileSync(process.execPath,["guard.mjs"],{cwd})
    await assert.rejects(step.verifyPin,/изменились/)
    await assert.rejects(recipe("merge",{slotKey:key,branch,pin:red}).steps[0].verifyPin,/совместимости/)
    settings.autoMerge=true
    settings.autoSyncConflict=true
    const merge=async()=>{
        const merged=await autoMerge(key)
        assert.ok(merged.ok,merged.why)
        const job=jobList().findLast(j=>j.task==="merge")
        const until=Date.now()+15000
        while (!["ok","fail","cancelled","interrupted"].includes(job.status) && Date.now()<until) await delay(20)
        return job
    }
    const failed=await merge()
    assert.equal(failed.status,"fail",failed.summary)
    assert.equal(failed.mergeCandidate?.status,"failed",failed.summary)
    assert.equal(failed.mergeCandidate.checks[0]?.status,"failed")
    assert.equal(g(main,"rev-parse","HEAD"),red.base)
    assert.equal(g(main,"status","--porcelain"),"")
    assert.equal(git("rev-parse","HEAD"),red.source)
    const {flushRuns,loadRuns}=await import("./runner.mjs")
    flushRuns()
    loadJobs(loadRuns())
    assert.equal((await autoMerge(key)).ok,false)
    assert.equal(jobList().filter(j=>j.task==="merge").length,1)
    settings.autoMerge=false
    const green=await advance(false)
    const {setModuleStates}=await import("./modules.mjs")
    const {setShardApi,noMachinesApi}=await import("./shard.mjs")
    const {createFullRun,RUN_DIR}=await import("./full-run.mjs")
    const {afterMergeTick}=await import("./after-merge.mjs")
    const local=noMachinesApi(),full=createFullRun(local,{tickMs:0})
    setModuleStates({review:true,machines:true})
    setShardApi({...local,...full,on:true})
    settings.autoTrain=true
    settings.autoMerge=true
    const job=await merge()
    assert.equal(job.status,"ok",job.summary)
    settings.autoMerge=false
    assert.equal(job.mergeCandidate?.status,"ok")
    assert.equal(job.mergeCandidate.tree,g(main,"rev-parse","HEAD^{tree}"))
    assert.equal(job.mergeCandidate.checks[0]?.status,"ok")
    assert.equal(g(main,"rev-parse","staging^1"),green.base)
    assert.equal(g(main,"rev-parse","staging^2"),ready.pin.source)
    assert.equal(git("rev-parse","HEAD"),ready.pin.source)
    assert.equal(git("status","--porcelain"),"")
    assert.equal(jobList().findLast(j=>j.task==="review").id,review.id)
    assert.equal(job.mergeSha[branch],g(main,"rev-parse","staging"))
    execFileSync(process.execPath,["check.mjs"],{cwd:main})
    await rebuildFresh()
    assert.ok((await rebuildOne(key)).verdict.merged)
    // Время ожидания серии пропускаем. Подготовка копии и оба процесса настоящие.
    assert.ok(job.regressionPending)
    await afterMergeTick(Date.now()+61000)
    assert.equal(job.stagingRegression?.route,"full")
    assert.equal(g(RUN_DIR,"rev-parse","HEAD"),job.mergeSha[branch])
    const until=Date.now()+15000
    while (full.summary().status==="running" && Date.now()<until) {
        await delay(20)
        await full.tick()
    }
    const finalRun=full.summary()
    assert.equal(finalRun.sha,job.mergeSha[branch])
    assert.equal(finalRun.ok,2,JSON.stringify(finalRun))
    assert.equal(finalRun.status,"done")
    assert.equal(jobList().filter(j=>j.fullRun===finalRun.id).length,2)
    assert.equal(jobList().some(j=>j.task==="deploy-staging"),false)
    settings.autoTrain=false
    setShardApi(null)
}
