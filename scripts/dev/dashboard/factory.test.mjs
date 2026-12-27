import { test, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, execFileSync, spawnSync } from "node:child_process"
import { once } from "node:events"
import { factory, diskGate, diskState, mask, scrub, safeLines } from "../factory.mjs"
import { protect, liveId, proofSnapshot } from "./audit-tree.mjs"
import { xray } from "./xray.mjs"
import { checkProofPlan, inspectWave, attest, criteria, receipts, reviewReceipts, proofRule, proofState, proofChecks, proofNeeds, reviewProof } from "./evidence.mjs"
import { choose, telemetry } from "./factory-health.mjs"
import { inspectProvider } from "../runtimes/codex-app.mjs"
import { cage, fenced, workers, sandboxStatus } from "./sandbox.mjs"
import { PROJECT_HOOKS, TASKS } from "./tasks.mjs"
import { PROJECT } from "../slots.mjs"
import { digest } from "./review-session.mjs"
import { reviewScope } from "./review-scope.mjs"
const dir = fs.mkdtempSync(path.join(os.tmpdir(),"factory-"))
after(() => fs.rmSync(dir,{recursive:true,force:true}))
const setup = t => {
  const prior = process.env.DASH_FACTORY
  process.env.DASH_FACTORY = "1"
  t.after(() => { if (prior === undefined) delete process.env.DASH_FACTORY; else process.env.DASH_FACTORY = prior })
}
function repository() {
  const root = fs.mkdtempSync(path.join(dir,"slot-"))
  const git = (...args) => execFileSync("git",args,{cwd:root,encoding:"utf8"}).trim()
  const put = (file,data) => fs.writeFileSync(path.join(root,file),data)
  git("init","-q","-b","feature")
  put(".gitignore",".env*\n*.pem\n")
  put(".env","before")
  put("lib.js","export function go() {}\n")
  put("client.js","import {go} from './lib.js'\n")
  put("user.test.js","import './client.js'\n// [i1]\n")
  git("add",".")
  git("-c","user.name=Test","-c","user.email=test@example.org","commit","-qm","initial")
  git("branch","staging")
  return {root,put,git}
}
const checklist = "```checklist WV-0001\ni1 | /app | открыть | видно | авто\ni2 | /app | оплатить | чек | руками\n```"
const task = Object.keys(TASKS)[0]
const seal = text => ({chars:text.length,hash:digest(text)})
const plan = checklist+"\n```dispatcher-proof\n"+JSON.stringify([{id:"i1",task,file:"lib.js",symbol:"go"}])+"\n```"
test("первый отпечаток не перезаписывается, игнорируемые файлы учитываются",async t => {
  setup(t)
  const {root,put} = repository()
  await assert.rejects(protect(dir,root),/исходного/)
  await Promise.all([protect(dir,root,true),protect(dir,root,true)])
  put(".env","after")
  await assert.rejects(protect(dir,root,true),/защищённые/)
  put(".env","before")
  await protect(dir,root)
  put("private.pem","new")
  await assert.rejects(protect(dir,root),/защищённые/)
})
test("анализ связывает транзитивные импорты и критерии с определениями, замечает заглушку",async t => {
  setup(t)
  const {root,put} = repository()
  const scan = await xray(root,["lib.js"])
  const fixtures = 'diff --git a/test.js b/test.js\n+++ b/test.js\n+const input = "// TODO"\n+// FIXME'
  assert.equal((await xray(root,["lib.js"],fixtures)).stubs,1)
  assert.deepEqual(scan.affected,["client.js","lib.js","user.test.js"])
  assert.deepEqual(criteria(plan,"wv-0001",scan).manual,["i2"])
  assert.throws(() => criteria(plan.replace('"go"','"noSuchSymbol"'),"wv-0001",scan),/Не найдено/)
  assert.throws(() => criteria(checklist,"wv-0001",scan),/связь/)
  assert.throws(() => criteria(plan,"wv-0002",scan),/критерии/)
  await protect(dir,root,true)
  put("new.js","// TODO: реализовать")
  await assert.rejects(inspectWave(dir,{path:root,wave:"wv-0001",area:"api"},plan,"HEAD"),/заглушки/)
  fs.unlinkSync(path.join(root,"new.js"))
  put("lib.js","export function go() { /* TODO */ }\n")
  await assert.rejects(inspectWave(dir,{path:root,wave:"wv-0001",area:"api"},plan,"HEAD"),/заглушки/)
})
test("квитанция требует совпадения задачи, фильтра, кода и успешной строки в журнале",() => {
  const j = {id:"ok",task,input:"a",tree:"one",factoryLog:seal("✓ [i1] годится"),status:"ok",code:0,fpStart:"a",fpEnd:"a",factoryStart:"x",factoryEnd:"x"}
  const check = (extra,log="✓ [i1] годится") => receipts("one",[j,{...j,...extra}],[{task,input:"a",id:"i1"}],"x",()=>log)
  assert.equal(check({})[0].job,"ok")
  assert.throws(() => receipts("one",[{...j,factoryWave:"WV-0002"}],[{task,input:"a"}],"x",()=>"PASS","wv-0001"),/волны/)
  for (const extra of [{status:"fail"},{status:"running"},{force:true},{factoryEnd:"y"},{code:1},{fpEnd:"b"},{cancelled:true}])
    assert.throws(() => check(extra))
  for (const log of ["", "PASS [i2]", "ok 2 [i1] # SKIP", "✗ [i1]"]) assert.throws(() => check({factoryLog:seal(log)},log))
  assert.throws(() => check({},"✓ [i1] заменён"),/журнала/)
  assert.throws(() => receipts("one",[j],[{task,input:"b"}],"x",()=>"PASS"))
})
test("сбор доказательств на реальном дереве и отказ после правки",async t => {
  setup(t)
  const {root,put,git} = repository()
  const tree = {key:"a",path:root,wave:"wv-0001",area:"api",presets:[{task}]}
  await protect(dir,root,true)
  put("lib.js","export function go() { return 1 }\n")
  const content = await liveId(root), file = path.join(dir,"plan.md")
  fs.writeFileSync(file,plan)
  const scope = await reviewScope(tree,file)
  const audit = {complete:true,strict:true,base:git("rev-parse","HEAD"),content,votes:[{done:2,total:2,allPassed:true,marks:"+".repeat(12)}]}
  const review = {id:"r",status:"ok",reviewScope:scope,review:{verdict:"ЗА"},audit}
  const jobs = [...PROJECT.stations.beforeBuild,...PROJECT.stations.guards,task].map(task =>
    ({task,id:task,tree:"a",factoryWave:"WV-0001",factoryLog:seal("PASS [i1]"),status:"ok",code:0,fpStart:"x",fpEnd:"x",factoryStart:content,factoryEnd:content}))
  const check = () => attest({data:dir,t:tree,file,scope,review,jobs,read:()=>"PASS [i1]"})
  const id = await check()
  assert.ok(fs.existsSync(path.join(dir,"proofs",id+".json")))
  await assert.rejects(attest({data:dir,t:tree,file,scope,review,jobs,read:()=>"PASS [i1]",expected:git("rev-parse","HEAD")}),/чистый/)
  git("add","lib.js")
  git("-c","user.name=Test","-c","user.email=test@example.org","commit","-qm","wave")
  await attest({data:dir,t:tree,file,scope,review,jobs,read:()=>"PASS [i1]",expected:git("rev-parse","HEAD")})
  review.reviewPlan = {risky:true}
  await assert.rejects(check(),/назначенных независимых/)
  review.reviewPlan.required = ["A"]
  audit.votes[0].role = "A"
  await check()
  review.reviewPlan = null
  audit.votes[0].allPassed = false
  await assert.rejects(check(),/фрагментов/)
  audit.votes[0].allPassed = true
  put("lib.js","export function go() { return 2 }\n")
  await assert.rejects(check(),/Изменился/)
})
test("маскирование текста, объектов и разорванных строк",() => {
  const values = ["password=abc","Authorization: Bearer abc","https://u:abc@host","token='abc'"]
  for (const v of values) assert.ok(!mask(v).includes("abc"))
  assert.equal(scrub({nested:{api_key:"abc"}}).nested.api_key,"***")
  let out = ""
  const write = safeLines(v => out+=v)
  // Синтетические границы PEM, между ними только тестовая строка.
  for (const s of ["api_ke","y=abc\n-----BEGIN "+"PRIVATE KEY-----\n","abc\n-----END PRIVATE KEY-----\n","OK",null]) write(s)
  assert.doesNotMatch(out,/abc/)
  assert.match(out,/OK/)
})
test("диск учитывает место под снимок и запрещает запуск при дефиците",t => {
  setup(t)
  assert.equal(factory("disk"),true)
  assert.equal(diskState(dir,2048,()=>({bavail:1,bsize:1024})).ok,false)
  assert.throws(() => diskGate(dir,Number.MAX_SAFE_INTEGER),/диске/)
})
test("маршрут учитывает загрузку, контекст, резерв и общий лимит",() => {
  const row = {windows:[],models:["a","b","reserve"]}
  assert.equal(choose(row,"a","reserve",["b"],["a"]),"b")
  assert.equal(choose(row,"a","reserve",["b"],["a"],"a"),"a")
  assert.equal(choose(row,"absent","reserve"),"reserve")
  assert.throws(() => choose({...row,windows:[{left:0}]},"a","reserve"),/исчерпана/)
  assert.throws(() => choose({...row,stale:true},"a","reserve"),/свежего/)
  const [m] = telemetry([{type:"agent.turn",model:"a",ok:false,in:8,out:5,repeated:true},{type:"audit.progress",model:"a",reused:true}])
  assert.deepEqual([m.failed,m.retryTokens,m.reused],[1,13,1])
})
test("каталог Codex с пагинацией и квотой без запуска хода",async () => {
  const file = path.join(dir,"provider.mjs")
  fs.writeFileSync(file,`import {createInterface} from "node:readline"
    createInterface({input:process.stdin}).on("line",s => {
      const {id,method,params} = JSON.parse(s)
      if (!id) return
      let result = {}
      if (method === "model/list") result = params.cursor ? {data:[{model:"b"}]} : {data:[{model:"a"},{model:"c",hidden:true}],nextCursor:"2"}
      else if (method === "account/rateLimits/read") result = {rateLimits:{primary:{usedPercent:86}}}
      else if (method !== "initialize") process.exit(1)
      console.log(JSON.stringify({id,result}))
    })`)
  const row = await inspectProvider({cmd:process.execPath,pre:[file]},{})
  assert.deepEqual(row.models,["a","b"])
  assert.equal(row.windows[0].left,14)
})
test("изоляция записи, соседних каталогов и фоновых потомков", {timeout:8000},async t => {
  setup(t)
  if (!sandboxStatus().installed) return t.skip("Нужен Linux с Bubblewrap")
  const {root} = repository(), policy = {cwd:root,key:"a",data:dir,hidden:[".env"]}
  const spec = cage(policy,"/bin/true",[],{cwd:root})
  const probe = spawnSync(spec.cmd,spec.args,spec.opts)
  if (probe.status && /not permitted|permission denied/i.test(String(probe.stderr))) return t.skip("Ядро не разрешило пространства имён")
  assert.equal(probe.status,0,String(probe.stderr))
  fs.writeFileSync(path.join(dir,"neighbour"),"outside")
  const run = fenced(spawn,policy)
  const child = run("/bin/sh",["-c","test ! -e ../neighbour && ! grep before .env && echo ok > own || exit 1; (sleep 1; touch orphan) & exit 0"],{cwd:root})
  assert.equal(workers().length,1)
  assert.equal((await once(child,"close"))[0],0)
  assert.equal(workers().length,0)
  await new Promise(resolve => setTimeout(resolve,1100))
  assert.ok(fs.existsSync(path.join(root,"own")))
  assert.ok(!fs.existsSync(path.join(root,"orphan")))
  const ro = cage({...policy,readOnly:true},"/bin/sh",["-c","touch prohibited"],{cwd:root})
  assert.notEqual(spawnSync(ro.cmd,ro.args,ro.opts).status,0)
})

test("Доказательство двух критериев требует одного точного прогона на текущем коде", () => {
  const p = {task:"jest",input:"sample"}
  const t = {presets:[p],key:"slot",wave:"wv-0001",fp:"abc"}
  const plan = "```dispatcher-proof\n"+JSON.stringify([p,p,{task:"other"}])+"\n```"
  const j = {...p,tree:t.key,status:"ok",code:0,fpStart:t.fp,fpEnd:t.fp,factoryWave:"WV-0001",factoryStart:"x",factoryEnd:"x",factoryLog:{chars:1,hash:"x"}}
  for (const diff of [{input:"sample|other"},{fpEnd:"old"},{factoryWave:"WV-0002"},{factoryLog:null},{factoryEnd:"changed"},{force:true}])
    assert.deepEqual(proofChecks(plan,t,[{...j,...diff}]),[{...p,state:"none"}])
  const newer = {...j,task:"regress",factoryStart:"y",factoryEnd:"y"}
  assert.equal(proofChecks(plan,t,[j,newer])[0].state,"none")
  assert.equal(proofChecks(plan,t,[j,{...newer,tree:"other"}])[0].state,"ok")
  assert.equal(proofChecks(plan,t,[j,{...newer,task:"review",factoryEnd:null,audit:{complete:true,content:"y"}}])[0].state,"none")
  assert.deepEqual(proofChecks(plan,t,[j]),[{...p,state:"ok"}])
  assert.deepEqual(proofChecks(plan,t,[j,{...j,status:"fail",code:1}]),[{...p,state:"fail"}])
})

test("Для влива нужна полная проверка текущего плана независимо от ручной отметки", () => {
  const vote = {done:1,total:1,allPassed:true,marks:"+".repeat(12)}
  const job = {status:"ok",review:{verdict:"ЗА"},audit:{complete:true,strict:true,votes:[vote]},reviewScope:"now"}
  assert.equal(reviewProof(job,"now"),"")
  const solo = {...job,reviewPlan:{risky:true,required:["A"]},audit:{...job.audit,votes:[{...vote,role:"A"}]}}
  assert.equal(reviewProof(solo,"now"),"")
  assert.ok(reviewProof({...solo,reviewPlan:{required:["A","B"]}},"now"))
  assert.ok(reviewProof({...solo,audit:{...job.audit,votes:[{...vote,role:"A",marks:"+".repeat(11)}]}},"now"))
  assert.match(reviewProof(job,"other"),/12\/12/)
  assert.match(reviewProof(null,"now"),/12\/12/)
  assert.match(reviewProof({...job,review:{verdict:"ВОПРОСЫ"}},"now"),/12\/12/)
  assert.ok(reviewProof({...job,audit:{...job.audit,votes:[]}},"now"))
})

test("Разовый фильтр не становится обязательным, проверка из плана остаётся обязательной", () => {
  const plan = "```dispatcher-checks WV-0001\napi-test=sample\n```"
  const t = {wave:"wv-0001",presets:[{task:"api-test",input:"old",extra:true},{task:"api-test",input:"sample",extra:true},{task:"api-test",input:"baseline"}]}
  const needs = proofNeeds(plan,t)
  assert.deepEqual(needs.filter(p=>p.task==="api-test").map(p=>p.input),["baseline","sample"])
})

test("сканер показывает размер пропущенного исходника и его участие в изменениях",async t => {
  setup(t)
  const {root,put} = repository()
  put("large.js","export const large = 1\n//"+"x".repeat(1500000))
  put("huge.js","x".repeat(2097153))
  const scan = await xray(root,["huge.js"])
  assert.ok(scan.files.some(f => f.file === "large.js" && f.symbols.some(([name]) => name === "large")))
  assert.equal(scan.skipped,1)
  assert.deepEqual(scan.skippedFiles,[{file:"huge.js",bytes:2097153,changed:true,reason:"больше 2 МиБ"}])
})

test("ревью получает только подтверждённые прогоны своего вагона и снимка", () => {
  const tree = {key:"a",wagon:"WV-0001",presets:[{task,input:"точный"},{task,input:"старый"},{task,input:"чужой"}]}
  const log = "✓ [i1] годится"
  const j = {id:"j1",task,input:"точный",tree:"a",factoryWave:"WV-0001",factoryLog:seal(log),
    status:"ok",code:0,fpStart:"a",fpEnd:"a",factoryStart:"x",factoryEnd:"x"}
  const jobs = [j,{...j,id:"j2",input:"старый",factoryStart:"y",factoryEnd:"y"},{...j,id:"j3",input:"чужой",factoryWave:"WV-0002"}]
  const links = [{task,input:"точный",id:"i1"},{task,input:"точный",id:"i2"}]
  assert.deepEqual(reviewReceipts(tree,"",links,jobs,"x",()=>log),[{job:"j1",task,input:"точный",criteria:["i1"]}])
  assert.deepEqual(reviewReceipts(tree,"",links,jobs,"x",()=>"другой журнал"),[])
})

test("тест переносится только при совпадении входов и полного снимка до и после исходного запуска", async t => {
  const prior = PROJECT_HOOKS.proofInputs
  PROJECT_HOOKS.proofInputs = p => p.task === task ? {version:"1",exclude:["browser.accept.ts"]} : null
  t.after(() => { if (prior) PROJECT_HOOKS.proofInputs = prior; else delete PROJECT_HOOKS.proofInputs })
  const {root,put} = repository()
  const need = {task,input:"точный",id:"i1"}
  const log = "✓ [i1] годится"
  const rule = proofRule(task,need.input).rule
  const before = await proofState(root,[need])
  put("browser.accept.ts","проверка")
  const after = await proofState(root,[need])
  assert.notEqual(after.content,before.content)
  assert.equal(after.inputs[rule],before.inputs[rule])
  const j = {id:"j1",task,input:need.input,tree:"a",factoryWave:"WV-0001",factoryLog:seal(log),
    status:"ok",code:0,fpStart:"a",fpEnd:"a",factoryStart:before.content,factoryEnd:before.content,
    proofInputsStart:before.inputs,proofInputsEnd:before.inputs}
  const tree = {key:"a",wagon:"WV-0001",fp:"b",presets:[need]}
  const check = (job=j,state=after,read=()=>log) => receipts(tree.key,[job],[need],state.content,read,tree.wagon,state.inputs)
  assert.equal(check()[0].inputScope,rule)
  const fresh = {...j,task:"build",id:"j2",fpStart:"b",fpEnd:"b",factoryStart:after.content,factoryEnd:after.content,proofInputsEnd:after.inputs}
  assert.deepEqual(proofChecks("",tree,[j,fresh],[need]),[{task,input:need.input,state:"ok",reused:j.id}])
  assert.equal(proofChecks("",tree,[j,{...fresh,proofInputsEnd:{}}],[need])[0].state,"none")
  const audit = {content:after.content,proofInputs:after.inputs}
  assert.deepEqual(proofChecks("",tree,[j],[need],audit),[{task,input:need.input,state:"ok",reused:j.id}])
  assert.equal(reviewReceipts(tree,"",[need],[j],after.content,()=>log,after.inputs)[0].sameInputs,true)
  assert.throws(() => check({...j,runOn:"remote"}),/успешного прогона/)
  assert.throws(() => check({...j,factoryEnd:"другой-снимок"}),/успешного прогона/)
  assert.throws(() => check(j,after,()=>"неподтверждённый журнал"),/проверенного журнала/)
  put("lib.js","export function go() { return 42 }")
  const changed = await proofState(root,[need])
  assert.throws(() => check(j,changed),/успешного прогона/)
})

test("в строгом режиме ревью ждёт сборку, гарды, тесты и регресс", async t => {
  setup(t)
  const { deriveStationResults } = await import("./stations.mjs")
  const slot = {key:"a",kind:"slot",hasCode:true,fp:"a",verdict:{}}
  const ids = deriveStationResults(slot,{},{}).map(s => s.id)
  for (const id of ["build","guards","tests","regress"])
    assert.ok(ids.indexOf("review") > ids.indexOf(id) && ids.includes(id), id)
  for (const id of PROJECT.stations.beforeBuild)
    assert.ok(ids.indexOf(id) < ids.indexOf("review"), id)
})

test("смена снимка сохраняет рабочий путь и профиль только того же ревьюера", t=>{
  setup(t)
  if (!sandboxStatus().installed) return t.skip("Нужен Linux с Bubblewrap")
  const make = (name,role) => {
    const root = fs.mkdtempSync(path.join(dir,name))
    fs.writeFileSync(path.join(root,"version"),name)
    const p = {cwd:root,key:"once:codex",agent:true,readOnly:true,reviewIdentity:digest(role),data:dir}
    const s = cage(p,"/bin/sh",["-c",'pwd; cat version; test ! -w version'],{cwd:root})
    const start = s.args.indexOf("/work-profile/.codex")
    assert.ok(start>0)
    return {s,state:s.args[start-1]}
  }
  const a = make("before","A"),b = make("after","A")
  assert.equal(a.state,b.state)
  assert.notEqual(a.state,make("another","B").state)
  const {s} = b
  const p = spawnSync(s.cmd,s.args,s.opts)
  if (p.status && /not permitted|permission denied/i.test(String(p.stderr))) return t.skip("Ядро не разрешило пространства имён")
  assert.equal(p.status,0,String(p.stderr))
  assert.equal(String(p.stdout),"/review\nafter")
})

test("чтение снимка скрывает секреты, отклоняет ссылки, внешние пути и двоичные файлы",async t=>{
  const {readSnapshot,reply}=await import("./review-reader.mjs")
  const root=fs.mkdtempSync(path.join(dir,"reader-"))
  fs.writeFileSync(path.join(root,"test.js"),"one\nsecret = 'sensitive'\nthree")
  fs.writeFileSync(path.join(root,"binary"),"hidden\0")
  assert.equal(readSnapshot(root,{file:"test.js",start:2,count:1}),"2 secret = ***")
  assert.equal(readSnapshot(root,{file:"test.js",match:"three"}),"3 three")
  for(const file of ["../test.js","/etc/passwd","binary",".git/config",".GIT/config","test.js:stream"])assert.throws(()=>readSnapshot(root,{file}))
  if(process.platform!=="win32"){
    const alias=path.join(dir,"parent-alias")
    fs.symlinkSync(dir,alias,"dir")
    assert.equal(readSnapshot(path.join(alias,path.basename(root)),{file:"test.js",count:1}),"1 one")
    fs.symlinkSync(path.join(root,"test.js"),path.join(root,"link"))
    assert.throws(()=>readSnapshot(root,{file:"link"}))
  }
  assert.equal(reply({id:1,method:"tools/call",params:{name:"write"}}).error.code,-32601)
  setup(t)
  if(!sandboxStatus().installed)return
  const p={cwd:root,key:"once:codex",agent:true,readOnly:true,reviewIdentity:digest("reader"),data:dir}
  const s=cage(p,process.execPath,["/review-tools/dashboard/review-reader.mjs"],{cwd:root})
  const request={id:1,method:"tools/call",params:{name:"read_snapshot",arguments:{file:"test.js",match:"three"}}}
  const out=spawnSync(s.cmd,s.args,{...s.opts,input:JSON.stringify(request)+"\n"})
  if(out.status&&/not permitted|permission denied/i.test(String(out.stderr)))return t.skip("Нет пространств имён")
  assert.equal(out.status,0,String(out.stderr))
  assert.equal(JSON.parse(out.stdout).result.content[0].text,"3 three")
})

test("до ревью: файл и непокрытый пункт возвращаются вместе, одноимённая метка соседа не помогает", async t=>{
  setup(t)
  const {planGaps} = await import("./evidence.mjs")
  const {root,put} = repository()
  const wave = "WV-0001"
  const spec = "auth/revision.spec.ts"
  fs.mkdirSync(path.join(root,"auth"))
  const text = checklist.replace("руками","авто")+"\n```dispatcher-proof\n"+
    JSON.stringify(["i1","i2"].map(id=>({id,task,input:spec,file:"revision.ts",symbol:"store"})))+"\n```"
  put("neighbor.test.js","it('[i2] другая волна',run)")
  put("auth/revision.spec.ts","it('[i1] запись',run)")
  const gaps = await planGaps(root,text,wave)
  assert.equal(gaps.length,2)
  assert.match(gaps[0],/revision.ts.*store/)
  assert.match(gaps[1],/\[i2\].*revision.spec.ts.*оплатить.*чек/)
  put("revision.ts","export function store() {}")
  assert.equal((await planGaps(root,text,wave)).length,1)
  put(spec,"it('[i1] запись',run)\nit('[i2] оплата',pay)")
  assert.deepEqual(await planGaps(root,text,wave),[])
  await assert.rejects(planGaps(root,text.replace('"i2"','"i1"'),wave),/связь критерия/)
})

test("возврат до ревью привязан к плану и коду, без двойного пробуждения после рестарта",async t=>{
  setup(t)
  const {returnProof,returnedProof} = await import("./review-return.mjs")
  const subject={epic:"demo",key:"slot",wagon:"WV-0001",fp:"v1",reviewScope:"p1"}
  const messages=[]
  const calls={prepare:async()=>({}),current:async()=>true,send:(_,msg,id)=>messages.push([msg,id])}
  const gaps=["нет файла","нет теста"]
  await returnProof(dir,subject,gaps,calls)
  await returnProof(dir,subject,gaps,{...calls,prepare:assert.fail})
  assert.equal(messages.length,1)
  assert.equal(returnedProof(dir,subject),"нет файла\nнет теста")
  assert.equal(returnedProof(dir,{...subject,reviewScope:"p2"}),"")
  const next={...subject,fp:"v2"}
  await assert.rejects(returnProof(dir,next,gaps,{...calls,current:async()=>false}),/изменилось/)
  await assert.rejects(returnProof(dir,next,gaps,{...calls,send:()=>{throw Error("лимит")}}),/лимит/)
  assert.equal(returnedProof(dir,next),"")
  await returnProof(dir,next,[],calls)
  assert.equal(messages.length,1)
  await returnProof(dir,next,gaps,calls)
  assert.notEqual(messages[0][1],messages[1][1])
})

test("автоматический критерий нельзя перевести в ручной или подменить тестом соседа",async t=>{
  setup(t)
  const {acceptanceGaps}=await import("./accept-proof.mjs")
  const {root,put}=repository(), pattern="{wave}.map.json", file="wv-0001.map.json"
  const check=()=>acceptanceGaps(root,checklist+"\n"+file,"WV-0001",pattern)
  const write=items=>put(file,JSON.stringify({wave:"WV-0001",items}))
  const item={id:"i1",how:"auto",file:"a.spec.ts"}
  assert.equal(check().length,1)
  write([{...item,how:"manual"}])
  assert.match(check()[0],/i1.*автоматический/)
  write([item,item])
  assert.equal(check().length,1)
  write([item])
  for (const text of ["test('[i2]',fn)","test.skip('[i1]',fn)","// test('[i1]',fn)"]) {
    put("a.spec.ts",text)
    assert.equal(check().length,1)
  }
  put("a.spec.ts","test('[i1] запись',fn)")
  assert.deepEqual(check(),[])
  write([{...item,file:"../a.spec.ts"}])
  assert.equal(check().length,1)
  assert.deepEqual(acceptanceGaps(root,checklist,"WV-0001",pattern),[])
})

test("поток проверки снимка не получает флаги главного процесса",{skip:process.platform==="win32"},async()=>{
  const {root}=repository()
  const original=process.execArgv
  try {
    process.execArgv=[...original,"--stack-trace-limit=10"]
    assert.equal((await proofSnapshot(root,[])).content,await liveId(root))
  } finally { process.execArgv=original }
})

test("параллельные проверки снимка разделяют правила и видят последующие изменения",async()=>{
  const {root,put}=repository()
  put("large.bin",Buffer.alloc(300001,33))
  const one=rule=>proofSnapshot(root,[{rule,exclude:["client.js"]}])
  const [a,b,c]=await Promise.all([one("a"),one("b"),proofSnapshot(root,[{rule:"c",exclude:[]}])])
  assert.equal(a.content,await liveId(root))
  assert.equal(b.content,a.content)
  assert.deepEqual(b.inputs,{b:a.inputs.a})
  assert.deepEqual(c.inputs,{c:a.content})
  assert.notEqual(c.inputs.c,a.inputs.a)
  put("client.js","новый код")
  const next=await one("next")
  assert.equal(next.content,await liveId(root))
  assert.notEqual(a.content,next.content)
  assert.equal(next.inputs.next,a.inputs.a)
  put("large.bin",Buffer.alloc(300001,34))
  assert.notEqual((await one("a")).inputs.a,a.inputs.a)
})
test("ссылка останавливает всю группу проверок, следующая заявка после исправления проходит",{skip:process.platform==="win32"},async()=>{
  const {root}=repository()
  const link=path.join(root,"link.js")
  fs.symlinkSync("lib.js",link)
  const failed=await Promise.allSettled([proofSnapshot(root,[]),proofSnapshot(root,[])])
  for(const item of failed) assert.match(item.reason.message,/без ссылок/)
  fs.unlinkSync(link)
  assert.equal((await proofSnapshot(root,[])).content,await liveId(root))
})

test("возврат замечания после сверки оборванной доставки повторяется один раз",async t=>{
  setup(t)
  const {returnProof,returnedProof}=await import("./review-return.mjs")
  const {claim,progress,checked}=await import("./attempts.mjs")
  const s={epic:"demo",key:"retry-slot",wagon:"WV-0002",fp:"v1",reviewScope:"p1",replyJob:"j102"}
  const attempts=[]
  const calls={prepare:async()=>({}),current:async()=>true,send:(_,input,id)=>{
    attempts.push(claim(dir,{key:s.key,wave:s.wagon,kind:"results",input,id}))
  }}
  const send=()=>returnProof(dir,s,["rc-j102-0"],calls)
  await send()
  progress(attempts[0],"unknown")
  await send()
  assert.equal(attempts.length,1)
  checked(dir,s.key,attempts[0].row.attempt,{retryResults:true})
  assert.equal(returnedProof(dir,s),"")
  await send()
  progress(attempts[1],"returned")
  await send()
  assert.equal(attempts.length,2)
  assert.notEqual(attempts[0].row.id,attempts[1].row.id)
  assert.equal(returnedProof(dir,s),"rc-j102-0")
})

test("недостающие ответы досылаются раз на вердикт с последним ID после 2400 знаков",async t=>{
  setup(t)
  const {returnProof,returnedProof}=await import("./review-return.mjs")
  const s={epic:"demo",key:"reply-slot",wagon:"WV-0001",fp:"v1",reviewScope:"p1",replyJob:"j100"}
  const messages=[]
  const calls={prepare:async()=>({}),current:async()=>true,send:(_,msg)=>messages.push(msg)}
  const gaps=["а".repeat(2500),"rc-j100-12 перепроверь"]
  await returnProof(dir,s,gaps,calls)
  await returnProof(dir,{...s,fp:"v2",reviewScope:"p2"},gaps,calls)
  assert.equal(messages.length,1)
  assert.ok(messages[0].includes("rc-j100-12"))
  assert.equal(returnedProof(dir,{...s,replyJob:"j101"}),"")
  assert.equal(returnedProof(dir,{...s,replyJob:undefined}),"")
})


test("перед выдачей связываем критерии с доступными задачами, не требуя уже написанного теста",()=>{
  const wave="WV-0001"
  const spec=plan.replace('"symbol":"go"','"input":"a.test.js"')
  assert.doesNotThrow(()=>checkProofPlan(spec,wave,[{task,input:"a.test.js"}]))
  assert.throws(()=>checkProofPlan(spec,wave,[{task,input:"b.test.js"}]),/проверках волны/)
  assert.throws(()=>checkProofPlan(checklist,wave,[]),/dispatcher-proof/)
  assert.throws(()=>checkProofPlan(spec,wave,[],{}),/Неизвестная задача/)
})
