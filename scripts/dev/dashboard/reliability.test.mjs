import { test, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { claim, checked, lookup, pending, progress, outcome, reserve } from "./attempts.mjs"
import { route, remember, recall, waveAudit, collectCases, manualCases, suggestions, usageSummary } from "./reliability.mjs"
import { skillAudit, installSkills } from "../../../setup/skills.mjs"
import { parseLine, newParseState } from "../runtimes/claude.mjs"

const data = fs.mkdtempSync(path.join(os.tmpdir(),"reliable-"))
after(() => fs.rmSync(data,{recursive:true,force:true}))
const input = {key:"worker",wave:"WV-0007",model:"first",id:"request-1",kind:"owner",input:"закрытое сообщение"}

test("после обрыва захват сохраняется до сверки конкретной попытки, даже в другом экземпляре", async () => {
  const op = claim(data,input)
  progress(op,"sent")
  const other = await import("./attempts.mjs?restart")
  assert.throws(() => other.claim(data,input),/незакрытая/)
  progress(op,"unknown")
  assert.equal(other.lookup(data,input.key,input.id).state,"unknown")
  assert.throws(() => checked(data,input.key,"не та попытка"))
  other.checked(data,input.key,op.row.attempt)
  assert.equal(pending(data,input.key),null)
  assert.throws(() => claim(data,input),/уже выдавалась/)
  assert.ok(!fs.readFileSync(op.file,"utf8").includes(input.input))
})

test("резерв связан с предыдущей попыткой, третьей выдачи нет", () => {
  const op = claim(data,{...input,id:"reserve"})
  const first = op.row.attempt
  assert.throws(() => reserve(op,"second"))
  progress(op,"refused")
  reserve(op,"second")
  assert.equal(op.row.previous,first)
  assert.throws(() => reserve(op,"third"))
  progress(op,"returned")
  assert.equal(lookup(data,input.key,"reserve").state,"returned")
})

test("лимит до начала работы подтверждается только по полному событию своей сессии", () => {
  const st = newParseState()
  parseLine({type:"system", subtype:"init",session_id:"s"},st)
  const refusal = {type:"result",subtype:"error_during_execution",session_id:"s",is_error:true,num_turns:0,total_cost_usd:0,
    error:{type:"rate_limit"},modelUsage:{},permission_denials:[],usage:{input_tokens:0,output_tokens:0,cache_read_input_tokens:0,cache_creation_input_tokens:0}}
  const result = diff => parseLine({...refusal,...diff},st)[0]
  assert.equal(outcome(result({}),false),"rejected")
  assert.equal(outcome(result({}),true),"unknown")
  for (const diff of [{session_id:"other"},{num_turns:1},{usage:{}},{permission_denials:[{}]},{total_cost_usd:1},{error:null}])
    assert.equal(outcome(result(diff),false),"unknown")
})

test("память связана с кодом и волной, секретные поля пропускаются", () => {
  const scope = {key:"s",epic:"demo",wave:"WV-0001",branch:"b",fp:"v1"}
  remember(data,scope,"Цель: проверить\nПроверено: токен abc\nСледующий шаг: тест")
  assert.match(recall(data,scope),/тест/)
  assert.doesNotMatch(recall(data,scope),/abc/)
  for (const k of Object.keys(scope)) assert.equal(recall(data,{...scope,[k]:"other"}),"")
})

test("маршрут выбирается из доверенного списка того же рантайма", () => {
  const routes = { codex:{ сложная:"deep" } }
  assert.equal(route("Сложность: сложная","codex",routes),"deep")
  assert.equal(route("Сложность: сложная","claude",routes),"")
  assert.equal(route("Сложность: любая","codex",routes),"")
})

const plan = "```checklist WV-0001\n- i1 | /app | открыть | видно | авто\n- i2 | /app | оплатить | чек | руками\n```"
test("сверяем конкретную волну, тесты, доказательства и только добавленные заглушки", () => {
  const ok = waveAudit(plan,"WV-0001","[i1]","[i1] прошёл [i2] вручную","-TODO")
  assert.deepEqual(ok.warnings,[])
  assert.equal(waveAudit(plan,"WV-0001","[i3]","[i1]","+// TODO").warnings.length,4)
  assert.ok(waveAudit(plan,"WV-0010","").warnings.length)
})

test("ручная база между эпиками сохраняет роль владельца без переноса вердикта", () => {
  const {items} = waveAudit(plan,"WV-0001")
  for (const epic of ["one","two"]) collectCases(data,{epic},items)
  const rows = manualCases(data)
  assert.equal(rows.length,1)
  assert.equal(rows[0].owner,true)
  assert.equal(rows[0].first.epic,"one")
  assert.equal(rows[0].last.epic,"two")
  assert.equal(suggestions(rows,items).length,0)
  assert.equal(suggestions(rows,[items[0]]).length,1)
  assert.equal(suggestions(rows,[{where:"/other"}]).length,0)
})

test("повторы чтения и известные расходы по ролям учитываются раздельно", () => {
  const [x] = usageSummary([{type:"agent.turn",reads:6,rereads:4,kind:"resume",in:10,out:4},{type:"agent.service",purpose:"review-A",in:20}])
  assert.equal(x.recovery,14)
  assert.equal(x.review,20)
  assert.equal(x.tokens,34)
  assert.equal(x.rereads,4)
})

test("отчёт отличает чужой файл, отсутствие и изменение, ничего не перезаписывает", () => {
  const dir = path.join(data,"skills")
  const [a,b,c] = installSkills({dir})
  fs.appendFileSync(a.file,"правка")
  fs.writeFileSync(b.file,"чужой")
  fs.unlinkSync(c.file)
  assert.deepEqual(skillAudit({dir}).slice(0,3).map(x => x.status),["changed","kept","missing"])
  assert.equal(fs.readFileSync(b.file,"utf8"),"чужой")
  assert.equal(fs.existsSync(c.file),false)
})

test("большой файл доступен порциями, небольшие файлы не ограничены", async () => {
  const {readBudget} = await import("./reliability.mjs")
  const file = path.join(data,"big.txt")
  fs.writeFileSync(file,"x".repeat(600000))
  const req = limit => ({kind:"read",input:{path:file,limit}})
  const shell = command => ({kind:"bash",input:{commandActions:[{type:"read",command,path:file}]}})
  assert.ok(readBudget(data,shell("cat big.txt"))?.deny)
  assert.equal(readBudget(data,shell("head -n 50 big.txt")),null)
  assert.equal(readBudget(data,shell("cat big.txt | head")),null)
  assert.ok(readBudget(data,req())?.deny)
  assert.equal(readBudget(data,req(400)),null)
  assert.equal(readBudget(data,{kind:"read",input:{path:"manual-cases.json"}}),null)
})

test("аудит спецификаций замечает пропавшие ссылки и рассинхронизацию решений", async () => {
  const {documentAudit} = await import("./reliability.mjs")
  const dir = path.join(data,"specs")
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir,"a.md"),"## ADR-001\nСм. ADR-002 и [тест](b.md)")
  assert.equal(documentAudit(dir).length,2)
  fs.writeFileSync(path.join(dir,"b.md"),"## ADR-002\nСм. ADR-001")
  assert.deepEqual(documentAudit(dir),[])
})

test("повторная доставка после сверки привязана к попытке, результатам и волне",async()=>{
  const {resultsOperation}=await import("./attempts.mjs")
  const key="test-results",wave=input.wave,ids=["j9","j1"]
  const operation=()=>resultsOperation(data,key,wave,ids)
  const id=operation(),op=claim(data,{...input,key,id,kind:"results"})
  progress(op,"unknown")
  assert.equal(operation(),id)
  checked(data,key,op.row.attempt,{retryResults:true})
  const next=operation()
  assert.notEqual(next,id)
  assert.equal(resultsOperation(data,key,wave,[...ids].reverse()),next)
  const retry=claim(data,{...input,key,id:next,kind:"results"})
  progress(retry,"returned")
  assert.throws(()=>claim(data,{...input,key,id:operation()}),/уже выдавалась/)
})

test("повтор формата доступен один раз после адресной сверки на том же снимке",async()=>{
  const {resultsOperation}=await import("./attempts.mjs")
  const {FLASH}=await import("./flash.mjs")
  const {checkedFormat}=await import("./flash-format.mjs")
  const key="test-format",wave=input.wave,ids=["j5"]
  const operation=()=>resultsOperation(data,key,wave,ids)
  const op=claim(data,{...input,key,id:operation(),model:FLASH,kind:"results"})
  const tree={key,wave,review:{jobId:"j5",fresh:true},fp:"same",reviewScope:"scope"}
  const job={id:"j5",tree:key,reported:true,flashOnly:true,flashGate:{status:"red"},fpStart:"same",fpEnd:"same",flashReservation:"s"}
  const formatRetry={kind:"patch",job:"j5",card:"rc-j5-0",screen:"s",prior:"p",fp:"same",scope:"scope"}
  progress(op,"unknown")
  assert.equal(checkedFormat(data,tree,job),undefined)
  checked(data,key,op.row.attempt,{retryResults:true,formatRetry})
  assert.deepEqual(checkedFormat(data,tree,job),formatRetry)
  assert.equal(checkedFormat(data,{...tree,fp:"other"},job),undefined)
  assert.equal(checkedFormat(data,tree,{...job,reviewReply:"ответ"}),undefined)
  const retry=claim(data,{...input,key,id:operation(),kind:"results"})
  progress(retry,"returned")
  assert.equal(checkedFormat(data,tree,job),undefined)
})

test("повтор гарда привязан к сверенной попытке, плану, вагону и снимку, второй раз не выдаётся",async()=>{
  const {resultsOperation}=await import("./attempts.mjs")
  const {checkedGuard}=await import("./automatic-results.mjs")
  const key="test-guard",wave=input.wave,ids=["j6"],guards=new Set(["guard"])
  const operation=()=>resultsOperation(data,key,wave,ids)
  const op=claim(data,{...input,key,id:operation(),kind:"results"})
  const tree={key,wagon:wave,verdict:{guards:"fail",gfailJob:"j6"},fp:"same",reviewScope:"scope"}
  const job={id:"j6",task:"guard",tree:key,reported:true,auto:true,status:"fail",factoryWave:wave,fpStart:"same",fpEnd:"same"}
  const guardRetry={job:"j6",fp:"same",scope:"scope"}
  progress(op,"unknown")
  const eligible=(t={},j={})=>checkedGuard(data,{...tree,...t},{...job,...j},guards)
  assert.equal(eligible(),undefined)
  assert.throws(()=>checked(data,key,op.row.attempt,{retryResults:true,guardRetry:{...guardRetry,job:"j7"}}),/привязки/)
  checked(data,key,op.row.attempt,{retryResults:true,guardRetry})
  assert.deepEqual(eligible(),guardRetry)
  for(const delta of [{reviewScope:"new"},{fp:"new"},{wagon:"WV-0008"},{verdict:{guards:"green"}}]) assert.equal(eligible(delta),undefined)
  for(const delta of [{auto:false},{factoryWave:"WV-0008"},{fpStart:"old"},{task:"review"},{reported:false}]) assert.equal(eligible({},delta),undefined)
  const repeat=claim(data,{...input,key,id:operation(),kind:"results"})
  assert.equal(eligible(),undefined)
  progress(repeat,"returned")
  assert.equal(eligible(),undefined)
})
