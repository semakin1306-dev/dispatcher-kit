import { test, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, execFileSync, spawnSync } from "node:child_process"
import { once } from "node:events"
import { factory, diskGate, diskState, mask, scrub, safeLines } from "../factory.mjs"
import { protect, liveId } from "./audit-tree.mjs"
import { xray } from "./xray.mjs"
import { inspectWave, attest, criteria, receipts, proofChecks, proofNeeds, reviewProof } from "./evidence.mjs"
import { choose, telemetry } from "./factory-health.mjs"
import { inspectProvider } from "../runtimes/codex-app.mjs"
import { cage, fenced, workers, sandboxStatus } from "./sandbox.mjs"
import { TASKS } from "./tasks.mjs"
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
  await assert.rejects(check(),/два независимых/)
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
