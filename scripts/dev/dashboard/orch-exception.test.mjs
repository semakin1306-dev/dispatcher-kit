import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import {execFileSync} from "node:child_process"
import {acquireEngineer,engineerBusy,engineerStatus,exceptionFor,exceptionId,exceptionHold} from "./orch-exception.mjs"
import {createBudget} from "./token-budget.mjs"
import {pending} from "./attempts.mjs"

const tmp=()=>fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"dk-exception-"))
const policy={epic:100000,orch:10000,orchLimit:25000,turns:2,turn:2000,review:20000,wave:30000}
const data=tmp()
process.env.DASH_TOKEN_BUDGET=JSON.stringify(policy)
process.env.DASH_DATA=data
process.env.DASH_ORCH_MODE="exceptions"
process.env.DASH_FACTORY="sandbox,proof"
process.env.DASH_SPAWN_INLINE="1"
test.after(()=>fs.rmSync(data,{recursive:true,force:true}))
const {callEngineer}=await import("./orch-call.mjs")
const {preparePatch}=await import("./orch-patch.mjs")
const {expandScope}=await import("./plan-scope.mjs")
const {manualOrch,orchRequest,verifiedConflict}=await import("./settings.mjs")
const {unanswered}=await import("./review-findings.mjs")
const {deliver}=await import("./agents.mjs")
const {syncSlotNow}=await import("./epics.mjs")
const {enqueue}=await import("./runner.mjs")
const wave="WV-0001",key="orchestrator@demo",slot={key:"s",wave,epic:"demo",branch:"dev/wv-0001-x",fp:"b"}
const checks=new Set(["test"])
const card={id:"rc-j1-0",defect:"неверное значение",file:"a.js",line:2,status:"open",severity:"blocking"}
const report=card.id+" ИСПРАВЛЕНО — обработан ноль"
const failure=(id,fp,f=card)=>({id,tree:"s",auto:true,reviewWave:wave,task:"review",status:"fail",fpStart:fp,fpEnd:fp,
    review:{replyProtocol:2,verdict:"ВОПРОСЫ",findings:[f]}})
const first={...failure("j1","a"),reported:true,reportedAt:6,reviewReply:report}
const issueOf=(...jobs)=>exceptionFor(slot,jobs,checks)
test("остановка разбора показывает паузу в журнале и тексте карточки, сохраняя причину и номер вагона",()=>{
    const train={...slot,tag:"Т2",wagon:"WV-0002"}
    const paused=exceptionHold(train,"Маршрут разбора остановлен или изменился",true)
    assert.equal(paused.paused,true)
    assert.equal(paused.wave,train.wagon)
    assert.match(paused.why,/Т2 .*WV-0002.*Эпик на паузе.*Маршрут разбора/)
    const active=exceptionHold({...slot,tag:"П1"},"План слота изменился",false)
    assert.equal(active.why,"Разбор исключения П1 (WV-0001). План слота изменился")
    assert.equal(active.paused,false)
})
const temp=t=>{
    const dir=tmp()
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    return dir
}

test("режим исключений не открывает служебный чат или команды конфликта",()=>{
    assert.equal(manualOrch(),true)
    for (const kind of ["conflict","results","msg","exception","resume"])
        assert.equal(orchRequest(kind,{proof:verifiedConflict}),false)
    assert.equal(orchRequest("owner",{owner:true}),true)
})

test("первый отказ у автора, повтор по ID и смена требований идут на разбор",()=>{
    const second=failure("j2","b")
    assert.equal(issueOf(second),undefined)
    assert.equal(issueOf({...second,exceptionScope:["src/**"]}).kind,"scope")
    assert.equal(issueOf(first,second).kind,"repeat")
    assert.equal(issueOf({...first,reviewWave:"WV-0002"},second),undefined)
    for (const props of [{infra:true},{cancelled:true},{fpStart:"a"},{reported:true},{audit:{complete:false}},{dry:true},{auto:false}])
        assert.equal(issueOf(first,{...second,...props}),undefined)
    const fresh={...card,id:"rc-j2-0"}
    const changed=failure("j2","b",fresh)
    assert.equal(issueOf(first,changed),undefined)
    changed.review.rechecked=[{...card,confirmed:true}]
    assert.equal(issueOf(first,changed),undefined)
    fresh.defect="[РЕГРЕССИЯ] правка изменила запись"
    assert.equal(issueOf(first,changed),undefined)
    fresh.reproduce="раньше сохранялся ноль, теперь единица"
    assert.equal(issueOf(first,changed).kind,"changed")
    fresh.defect="[ВНЕ ПЛАНА] другая задача"
    assert.equal(issueOf(changed).kind,"scope")
    assert.equal(issueOf(first,second,{...failure("j3","b"),status:"ok"}),undefined)
})

test("явно открытый повтор после частичного исправления требует проверки нового снимка",()=>{
    const second={...failure("j2","p"),reported:true,reportedAt:10,reviewScope:"plan",audit:{complete:true,content:"old"},
        reviewReply:card.id+" ОТКРЫТО: остался обрыв\nrc-j2-1 ИСПРАВЛЕНО: проверен экспорт"}
    second.review.findings.push({...card,id:"rc-j2-1",file:"other.js"})
    const ok={id:"j3",tree:"s",auto:true,task:"test",factoryWave:wave,startedAt:11,status:"ok",code:0,
        fpStart:"b",fpEnd:"b",factoryStart:"new",factoryEnd:"new"}
    const select=(a,b,c=first)=>exceptionFor({...slot,reviewScope:"plan"},[c,{...second,...a},{...ok,...b}],checks)
    const issue=select()
    assert.equal(issue.kind,"unresolved")
    assert.deepEqual(issue.cards.map(f=>f.id),[card.id])
    assert.equal(issue.proof.id,"j3")
    assert.equal(issue.previous.id,"j2")
    for (const props of [{reviewScope:"other"},{reviewReply:report},{reviewReply:""},{reportedVia:"оркестратор"},{cancelled:true},{auto:false}])
        assert.equal(select(props),undefined)
    for (const props of [{factoryEnd:"other"},{factoryStart:"old",factoryEnd:"old"},{fpEnd:"p"},{startedAt:9},{infra:true},{code:1},{auto:false}])
        assert.equal(select({},props),undefined)
    assert.equal(select({},{},{...first,reviewWave:"WV-0002"}),undefined)
})

test("регресс требует зелёного на снимке до исправления и того же фильтра",()=>{
    const green={tree:"s",task:"test",input:"a",factoryWave:wave,id:"g",auto:true,status:"ok",fpStart:"a",fpEnd:"a",endedAt:4,code:0}
    const red={...green,id:"r",status:"fail",fpStart:"b",fpEnd:"b",startedAt:7,endedAt:9,code:1}
    assert.equal(issueOf(green,first,red).kind,"regression")
    for (const props of [{input:"b"},{infra:true},{envFail:true},{startedAt:1},{factoryWave:"WV-0002"},{fpStart:"a"},{shard:1}])
        assert.equal(issueOf(green,first,{...red,...props}),undefined)
    assert.equal(issueOf(first,red),undefined)
    assert.equal(issueOf({...green,code:1},first,red),undefined)
    assert.equal(issueOf(green,{...first,audit:{content:"другой снимок"}},red),undefined)
    assert.equal(issueOf(green,first,red,{...red,status:"ok",id:"next",code:0}),undefined)
    assert.equal(issueOf(green,first,{...red,status:"ok"}),undefined)
})

test("захват одного слота исключает новые ходы, задания и синхронизацию",async()=>{
    const release=acquireEngineer("s",key,[card])
    try {
        assert.deepEqual(engineerStatus("s").findings,[card.id])
        assert.equal(engineerStatus(key).phase,"готовит снимки")
        assert.throws(()=>deliver({key:"s"},"текст"),/исключение/)
        assert.throws(()=>enqueue({treeKey:"s"}),/занят/)
        assert.throws(()=>enqueue({treeKey:"staging",extra:{slot:"s"}}),/занят/)
        assert.ok((await syncSlotNow(slot,{})).skip)
        assert.throws(()=>acquireEngineer("s2",key))
        assert.equal(engineerBusy("s2"),false)
    } finally { release() }
    assert.equal(engineerBusy("s"),false)
    assert.equal(engineerStatus(key),undefined)
})

function fake(t,events,options={}) {
    const dir=temp(t),counts={sent:0,interrupt:0,killed:0,applied:0}
    const file=path.join(dir,"budget")
    const budget=createBudget(file,policy)
    const rt={start(opts,{onEvent}){
        assert.equal(opts.readOnly,true)
        assert.deepEqual(opts.mcpServers,{review_snapshot:{command:process.execPath,args:["/review-tools/dashboard/review-reader.mjs"]}})
        assert.equal(opts.network,false)
        assert.equal(opts.resume,undefined)
        return {
            async sessionReady(){},kill(){counts.killed++},interrupt(){counts.interrupt++},
            send(){
                counts.sent++
                assert.equal(pending(dir,"s").kind,"exception")
                assert.equal(budget.status("demo").orch.reserved,policy.orch)
                for (const e of events) onEvent(e)
            }
        }
    }}
    return {counts,file,budget,opts:{data:dir,t:slot,key,model:"demo",id:exceptionId(slot,"contents"),cwd:dir,readTrees:[],message:"случай",budget,
        current:()=>true,apply:()=>counts.applied++,rt,log:()=>{},...options}}
}

test("один вызов по снимку даже при перезапуске, учёт отдельно от автора и от ревью",async t=>{
    const {opts,counts,file,budget}=fake(t,[{type:"turn.end",ok:true,usage:{in:100,out:20,cacheRead:30}}])
    await callEngineer(opts)
    assert.equal(pending(opts.data,"s"),null)
    await assert.rejects(callEngineer({...opts,budget:createBudget(file,policy)}),/Повтор исключён/)
    assert.equal(counts.sent,1)
    assert.equal(counts.applied,1)
    const s=budget.status("demo",wave)
    assert.equal(s.orch.spent,90)
    assert.equal(s.epic.spent,90)
    assert.equal(s.wave.spent,0)
    assert.equal(s.turns,0)
    assert.equal(s.epic.reserved,0)
})

test("остановка до лимита, списание факта и запрет повтора при сбое",async t=>{
    const usage={in:8100,out:800}
    const {opts,counts,budget}=fake(t,[{type:"budget.usage",usage},{type:"turn.end",ok:true,usage}])
    await assert.rejects(callEngineer(opts),/бюджет/)
    await assert.rejects(callEngineer(opts),/Повтор/)
    assert.deepEqual(counts,{sent:1,interrupt:1,killed:1,applied:0})
    assert.equal(budget.status("demo").orch.spent,8900)
    const failed=fake(t,[{type:"turn.end",ok:false,usage:null}])
    await assert.rejects(callEngineer(failed.opts))
    assert.equal(failed.budget.status("demo").epic.unknown,1)
    assert.equal(failed.counts.applied,0)
})

test("не отбирает резерв ревью, не увеличивает бюджет по длине запроса",async t=>{
    const {opts,counts,file}=fake(t,[])
    const budget=createBudget(file,{...policy,epic:27000,epics:{demo:{finishWaves:[wave]}}})
    await assert.rejects(callEngineer({...opts,budget}),/доступно/)
    await assert.rejects(callEngineer({...opts,message:"я".repeat(12000)}),/лимит разбора/)
    assert.equal(counts.sent,0)
})

function patchFixture(t) {
    const dir=temp(t),root=path.join(dir,"root"),snapshot=path.join(dir,"copy")
    fs.mkdirSync(root)
    fs.writeFileSync(path.join(root,"a.js"),"const a=1")
    fs.cpSync(root,snapshot,{recursive:true})
    const planFile=path.join(dir,wave+"-plan.md"),plan='\x60\x60\x60dispatcher-scope '+wave+'\n["a.js"]\n\x60\x60\x60\n'
    fs.writeFileSync(planFile,plan)
    const project={scopeDependencies:[{when:["a.js"],add:"a.test.js",reason:"тест"}],deny:{read:[],edit:[]},areas:{},protected:[]}
    const expanded=expandScope(plan,wave,project)
    const issue=issueOf(first,failure("j2","b"))
    const args={plan,planFile,root,snapshot,wave,issue,expanded,deny:[],checks:[{task:"test",input:"one"}]}
    const edits=[{file:"a.js",before:"a=1",after:"a=2"},{file:"a.test.js",before:"",after:"test()"}]
    const patch=extra=>preparePatch(args,JSON.stringify({edits,report,check:0,...extra}))
    return {root,planFile,issue,patch,edits,args}
}
test("адресная правка и связанный тест расширяют манифест, отказ остаётся в силе",t=>{
    const {root,planFile,issue,patch}=patchFixture(t)
    const p=patch()
    assert.equal(p.check.input,"one")
    p.apply()
    assert.match(fs.readFileSync(planFile,"utf8"),/a.test.js/)
    assert.equal(fs.readFileSync(path.join(root,"a.js"),"utf8"),"const a=2")
    assert.equal(fs.readFileSync(path.join(root,"a.test.js"),"utf8"),"test()")
    assert.equal(issue.jobs[0].review.verdict,"ВОПРОСЫ")
    assert.deepEqual(unanswered(issue.jobs[0]),[])
})

test("ответ по последнему ID сохраняет три прежних объяснения автора и независимый вердикт",t=>{
    const {issue,patch}=patchFixture(t)
    const job=issue.jobs[0]
    const closed=[1,2,3].map(n=>({...card,id:"rc-j2-"+n}))
    const answers=closed.map(f=>f.id+" ИСПРАВЛЕНО: проверен экспорт")
    job.review.findings.push(...closed)
    job.reported=true
    job.reviewReply=[card.id+" ОТКРЫТО: остался обрыв",...answers].join("\n")
    assert.deepEqual(unanswered(job).map(f=>f.id),[card.id])
    patch().apply()
    assert.deepEqual(unanswered(job),[])
    assert.equal(job.reviewReply,[report,...answers].join("\n"))
    assert.equal(job.review.verdict,"ВОПРОСЫ")
})

test("отклоняем весь пакет при выходе за план, смене состояния или вопросе владельцу",t=>{
    const {root,patch,edits,issue,args}=patchFixture(t)
    for (const file of ["../file",".env",".git/config","unknown.js","tools/a.js","deploy.sh","/a.js"])
        assert.throws(()=>patch({edits:[edits[0],{...edits[1],file}]}))
    for (const extra of [{report:"готово"},{check:1},{owner:"продукт"},{edits:[{...edits[0],before:"нет"}]}]) assert.throws(()=>patch(extra))
    args.deny=["/a.test.js"]
    assert.throws(()=>patch())
    args.deny=[]
    const p=patch()
    fs.writeFileSync(path.join(root,"a.js"),"чужая правка")
    assert.throws(()=>p.apply(),/изменился/)
    assert.equal(fs.existsSync(path.join(root,"a.test.js")),false)
    assert.equal(issue.jobs[0].reported,undefined)
})

test("разбор на снимках Git сверяет план, соседей и состояние цели до записи",async t=>{
    const {sandboxStatus}=await import("./sandbox.mjs")
    if (!sandboxStatus().installed) return t.skip("Нужен bwrap")
    await import("./wiring.mjs")
    const {repair}=await import("./orch-repair.mjs")
    const {reviewScope}=await import("./review-scope.mjs")
    const {protect,liveId}=await import("./audit-tree.mjs")
    const {codeFp}=await import("./fingerprint.mjs")
    const {cage}=await import("./sandbox.mjs")
    const root=temp(t)
    const git=(...args)=>execFileSync("git",args,{cwd:root})
    git("init","-q","-b","staging")
    const file=path.join(root,"a.js"),folder=path.join(root,".claude","plans","waves"),planFile=path.join(folder,wave+"-a.md")
    fs.mkdirSync(folder,{recursive:true})
    fs.writeFileSync(planFile,'\x60\x60\x60dispatcher-scope '+wave+'\n["a.js"]\n\x60\x60\x60\n')
    fs.writeFileSync(file,"const a=0")
    git("add",".")
    git("-c","user.name=test","-c","user.email=t@t","commit","-qm","init")
    git("checkout","-qb",slot.branch)
    fs.writeFileSync(file,"const a=1")
    const other=temp(t)
    git("clone","-q",root,other)
    fs.writeFileSync(path.join(other,".env"),"PRIVATE")
    await protect(data,root,true)
    const tree={...slot,wave:wave.toLowerCase(),path:root,fp:await codeFp(root,true)}
    const current=failure("j2",tree.fp)
    current.reviewScope=await reviewScope(tree,planFile)
    current.audit={content:await liveId(root),complete:true}
    const jobs=[first,current],issue=exceptionFor(tree,jobs,checks)
    const decision={tree:slot.key,epic:slot.epic,wave,q:"Разбор исключения П1 ("+wave+"). rc-j1-0 Можно ли согласовать?",a:"Согласовать",at:12}
    const answers=[decision,{...decision,tree:"other"},{...decision,epic:"other"},{...decision,wave:"WV-9999"},{...decision,q:decision.q.replace("rc-j1-0","rc-j1-01")}]
    const args={t:tree,key,model:"demo",data,issue,checks:[],trees:[{...tree,key:"other",path:other,exists:true,kind:"slot"}],jobs,answers,
        budget:createBudget(path.join(data,"book"),policy),current:()=>true}
    const answer=JSON.stringify({report,edits:[{file:"a.js",before:"a=1",after:"a=2"}]})
    await assert.rejects(repair({...args,run:async({apply})=>{
        fs.writeFileSync(path.join(root,"b.js"),"другая правка")
        return apply(answer)
    }}),/Файлы слота отличаются от снимка/)
    assert.equal(fs.readFileSync(file,"utf8"),"const a=1")
    fs.unlinkSync(path.join(root,"b.js"))
    let routeActive=true
    await assert.rejects(repair({...args,current:()=>routeActive,run:async({apply})=>{
        routeActive=false
        return apply(answer)
    }}),/Маршрут разбора остановлен/)
    assert.equal(fs.readFileSync(file,"utf8"),"const a=1")
    assert.equal(current.reported,undefined)
    await repair({...args,run:async({cwd,readTrees,message,apply})=>{
        const packet=JSON.parse(fs.readFileSync(path.join(cwd,"case.json")))
        assert.deepEqual(packet.ownerDecisions,[{question:decision.q,answer:decision.a}])
        assert.equal(packet.slots.length,2)
        assert.match(packet.changes,/const a=1/)
        assert.match(message,/rc-j1-0/)
        assert.equal(readTrees.length,2)
        assert.equal(fs.existsSync(path.join(readTrees[1],".env")),false)
        assert.match(message,/read_snapshot/)
        const {ownerCardQuestions}=await import("./owner-options.mjs")
        const example=JSON.parse(message.match(/\{"owner":"[^\n]*?"\}/)[0])
        assert.equal(ownerCardQuestions(example.owner)[0].options.length,2)
        const launch=cage({agent:true,readOnly:true,cwd,data,key:"exception:id",readTrees},process.execPath,["/review-tools/dashboard/review-reader.mjs"],{cwd})
        for (const dir of readTrees) assert.equal(launch.args[launch.args.indexOf(dir)-1],"--ro-bind")
        const files=["case.json","slot-0/a.js","slot-1/a.js","slot-1/.env","../work-profile/.codex/auth.json"]
        const input=files.map((file,id)=>JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name:"read_snapshot",arguments:{file}}})).join("\n")+"\n"
        const rows=execFileSync(launch.cmd,launch.args,{...launch.opts,input,encoding:"utf8"}).trim().split("\n").map(line=>JSON.parse(line).result)
        assert.match(rows[0].content[0].text,/repeat/)
        assert.match(rows[1].content[0].text,/const a=1/)
        assert.match(rows[2].content[0].text,/const a=0/)
        assert.ok(rows[3].isError && rows[4].isError)
        return apply(answer)
    }})
    assert.equal(fs.readFileSync(file,"utf8"),"const a=2")
    assert.equal(fs.readFileSync(path.join(other,"a.js"),"utf8"),"const a=0")
    assert.equal(current.reportedVia,"оркестратор")
    assert.equal(current.review.verdict,"ВОПРОСЫ")

    // Сквозная проверка от таймера до вопроса владельцу, без запуска CLI.
    const {S}=await import("./state.mjs")
    const {settings}=await import("./config.mjs")
    const {TREES}=await import("./trees.mjs")
    const {watchConflicts,automaticHold}=await import("./autochain.mjs")
    const {runtime,registerRuntime}=await import("../runtimes/index.mjs")
    const {PROJECT}=await import("../slots.mjs")
    const {settled}=await import("./store.mjs")
    const adapter=runtime("codex"), prev=PROJECT.agent.runtimes.orch
    let calls=0
    registerRuntime({...adapter,start(opts,{onEvent}){
        return {async sessionReady(){},kill(){},send(){
            calls++
            const owner="Изменение контракта требует решения. Можно ли согласовать сигнал?\n(а) Согласовать сигнал\n(б) Оставить контракт"
            onEvent({type:"text",text:JSON.stringify({owner})})
            onEvent({type:"turn.end",ok:true,usage:{in:100,out:25}})
        }}
    }})
    PROJECT.agent.runtimes.orch="codex"
    const active={...tree,tag:"П1",kind:"slot",hasCode:true,exists:true,plannedBranch:slot.branch}
    TREES.push(active)
    fs.writeFileSync(file,"const a=1")
    current.reported=false
    S.snap={trees:[active]}
    S.jobs=jobs
    S.inbox=[]
    settings.stagingSlots=["s"]
    settings.autoTrainOff={s:true}
    try {
        await watchConflicts()
        assert.equal(calls,0)
        settings.autoTrainOff={}
        assert.match(automaticHold(active),/оркестратор/)
        await watchConflicts()
        await watchConflicts()
        assert.equal(calls,1,JSON.stringify(S.inbox))
        assert.equal(S.inbox.length,1)
        assert.match(S.inbox[0].text,/контракта/)
        const {ownerCardQuestions,answerText,composeAnswers,recommended}=await import("./owner-options.mjs")
        const [q]=ownerCardQuestions(S.inbox[0].text)
        assert.match(q.head,/Можно ли согласовать сигнал\?$/)
        assert.deepEqual(q.options.map(o=>o.v),["Согласовать сигнал","Оставить контракт"])
        assert.equal(recommended(q),null)
        const picked=answerText(q,q.options[1])
        assert.equal(composeAnswers([{n:q.n,picked}]).text,"Вопрос 1: (б) Оставить контракт")
        assert.equal(composeAnswers([{n:q.n,picked,custom:"Сначала уточнить"}]).text,"Вопрос 1: Сначала уточнить")
        assert.equal(engineerBusy("s"),false)
        assert.equal(fs.readFileSync(file,"utf8"),"const a=1")
    } finally {
        registerRuntime(adapter)
        PROJECT.agent.runtimes.orch=prev
        await settled()
    }
})

test("после разовой перепроверки разбор не выдаёт новый голос и оставляет только местные проверки",async t=>{
    const {opts,counts,file}=fake(t,[{type:"turn.end",ok:true,usage:{in:300,out:100}}])
    const budget=createBudget(file,{...policy,epics:{demo:{reviewAfter:{[wave]:"j1"}}}})
    const review={key:slot.key,epic:slot.epic,wave,kind:"review"}
    budget.reserve(review).finish("codex",{in:800,out:200})
    const {issue,patch}=patchFixture(t)
    await callEngineer({...opts,budget,apply:()=>patch().apply()})
    assert.equal(counts.sent,1)
    assert.equal(issue.jobs[0].review.verdict,"ВОПРОСЫ")
    const balance=budget.status(slot.epic,wave)
    assert.equal(balance.review.capped,true)
    assert.throws(()=>budget.reserve(review),/уже использован/)
    const {verifyEditedSlot}=await import("./autochain.mjs")
    const changed={...slot,fp:"c",review:{fresh:false,verdict:"ВОПРОСЫ",jobId:"j2"}}
    assert.equal(verifyEditedSlot({...changed,stages:[{id:"tests"}]},balance),true)
    assert.equal(verifyEditedSlot({...changed,stages:[{id:"regress"},{id:"review"}]},balance),false)
})

test("у плана допускается ссылка на рабочую копию, но не на файл или внутренний каталог",async t=>{
    if (process.platform==="win32") return t.skip("Создание ссылок может требовать дополнительных прав")
    const {canonicalPlan}=await import("./orch-repair.mjs")
    const dir=temp(t),repo=path.join(dir,"repo"),alias=path.join(dir,"alias")
    const waves=path.join(".claude","plans","waves"),name=wave+"-demo.md"
    fs.mkdirSync(path.join(repo,waves),{recursive:true})
    fs.symlinkSync(repo,alias,"dir")
    const file=path.join(repo,waves,name),viaAlias=path.join(alias,waves,name)
    fs.writeFileSync(file,"план")
    assert.equal(canonicalPlan(viaAlias),file)
    fs.renameSync(file,path.join(dir,name))
    fs.symlinkSync(path.join(dir,name),file)
    assert.throws(()=>canonicalPlan(viaAlias),/обычного файла/)
    fs.renameSync(path.join(repo,waves),path.join(dir,"old"))
    fs.symlinkSync(dir,path.join(repo,waves),"dir")
    assert.throws(()=>canonicalPlan(viaAlias),/обычного файла/)
})
