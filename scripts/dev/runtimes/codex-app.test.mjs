// Протокол проверяется без установленного Codex, сети и входа в аккаунт.
import { test } from "node:test"
import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import { EventEmitter } from "node:events"
import { startApp, windowsOf, policyCommand } from "./codex-app.mjs"

test("квота: оба окна, неизвестный сброс и отсутствие данных", () => {
  assert.deepEqual(windowsOf({}), [])
  assert.deepEqual(windowsOf({ primary: { usedPercent: 1, resetsAt: 5, windowDurationMins: 10080 }, secondary: { usedPercent: 100 } }), [
    { left: 99, minutes: 10080, reset: 5000 }, { left: 0, minutes: undefined, reset: null },
  ])
})

function fixture(t, options = {}) {
  const messages = [], events = [], history = []
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  proc.stdin.on("data", d => messages.push(JSON.parse(d)))
  const receive = m => proc.stdout.write(JSON.stringify(m) + "\n")
  const notify = (method, params, id) => receive({ method, params, id })
  const reply = async result => {
    receive({ id: messages.at(-1).id, result })
    await new Promise(resolve => setImmediate(resolve))
  }
  const agent = startApp({ cwd: "/tmp", sandbox: "workspace-write", ...options },
    { spawn: () => proc, kill: () => {}, onEvent: ev => events.push(ev) }, { cmd: "codex", pre: [] },
    { setId: () => {}, write: e => history.push(e) })
  t.after(() => proc.emit("close", 0))
  const reject = async message => {
    receive({ id: messages.at(-1).id, error: { message } })
    await new Promise(resolve => setImmediate(resolve))
  }
  return { messages, events, history, notify, reply, reject, agent }
}

test("чтение снимка различает результат и отказ инструмента без вывода содержимого файла",async t=>{
  const {events,notify,reply,agent}=fixture(t,{resume:"abc"})
  agent.send("проверить")
  await reply({})
  await reply({thread:{id:"abc"}})
  await reply({turn:{id:"t1"}})
  const item={id:"read",type:"mcpToolCall",server:"review_snapshot",tool:"read_snapshot",status:"completed",arguments:{file:"case.json"}}
  for (const isError of [false,true]) {
    notify("item/completed",{item:{...item,result:{content:[{type:"text",text:"PRIVATE"}],isError}}})
    assert.equal(events.at(-1).snapshotRead,"case.json")
    assert.equal(events.at(-1).ok,!isError)
    assert.doesNotMatch(JSON.stringify(events.at(-1)),/PRIVATE/)
  }
})

test("поток, очередь, прерывание и учёт расхода после продолжения беседы", async t => {
  const { messages, events, notify, reply, agent } = fixture(t, { resume: "abc", monitorBudget:true })
  agent.send("первый")
  agent.send("второй")
  assert.equal(agent.queued(), 1)
  await reply({})
  assert.equal(messages.at(-1).method, "thread/resume")
  await reply({ thread: { id: "abc" } })
  assert.equal(messages.at(-1).params.input[0].text, "первый")
  await reply({ turn: { id: "t1" } })
  notify("item/agentMessage/delta", { itemId: "m", delta: "да" })
  notify("item/completed", { item: { type: "agentMessage", id: "m", text: "да" } })
  assert.deepEqual(events.slice(-3).map(e => e.text), ["", "да", "да"])
  assert.equal(events.at(-1).msgId, events.at(-2).msgId)
  for (const n of [100, 105]) notify("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: n }, last: { inputTokens: 5, totalTokens: 7 } } })
  notify("turn/completed", { turn: { id: "t1", status: "completed" } })
  assert.deepEqual(events.filter(e=>e.type==="budget.usage").map(e=>e.usage.in),[5,10])
  assert.equal(events.at(-2).usage.in, 10)
  assert.equal(events.at(-2).ctxTokens, 7)
  assert.equal(events.at(-1).type, "turn.start")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.at(-1).params.input[0].text, "второй")
  await reply({ turn: { id: "t2" } })
  agent.interrupt()
  assert.equal(messages.at(-1).method, "turn/interrupt")
  await reply({})
  notify("turn/completed", { turn: { id: "t2", status: "interrupted" } })
  assert.equal(events.at(-1).why, "cancelled")
})

test("числовой id, однократный ответ, дополнительные права только на один ход и закрытие запроса", async t => {
  const { messages, events, notify, reply, agent } = fixture(t)
  agent.send("задание")
  await reply({})
  await reply({ thread: { id: "abc" } })
  await reply({ turn: { id: "t" } })
  notify("item/commandExecution/requestApproval", { command: "pwd" }, 0)
  const req = events.at(-1)
  assert.equal(req.kind, "bash")
  agent.answerPermission(req.id, { allow: false })
  agent.answerPermission(req.id, { allow: true })
  assert.deepEqual(messages.at(-1), { id: 0, result: { decision: "decline" } })
  const permissions = { network: { enabled: true } }
  notify("item/permissions/requestApproval", { permissions }, 3)
  assert.equal(events.at(-1).manual, true)
  agent.answerPermission(events.at(-1).id, { allow: true })
  assert.deepEqual(messages.at(-1).result, { permissions, scope: "turn" })
  notify("item/started", { item:{ type:"fileChange", id:"pair", changes:[{path:"a.ts"},{path:"b.ts"}] } })
  notify("item/fileChange/requestApproval", { itemId:"pair", reason:"retry" }, 5)
  assert.equal(events.at(-1).manual,false)
  assert.equal(events.at(-1).kind,"edit")
  assert.deepEqual(events.at(-1).input.files,["a.ts","b.ts"])
  assert.deepEqual(JSON.parse(events.at(-1).input.text).files,["a.ts","b.ts"])
  agent.answerPermission(events.at(-1).id, {allow:false})
  notify("item/fileChange/requestApproval", { grantRoot: "/tmp" }, 4)
  assert.equal(events.at(-1).manual, true)
  notify("serverRequest/resolved", { requestId: 4 })
  assert.equal(events.at(-1).type, "permission.closed")
})

test("обёртка Codex раскрывается только для буквального коммита в папке слота", async () => {
  const { bashAllowed } = await import("../dashboard/agent-policy.mjs")
  const git = "git commit -m 'fix(ops): проверка' -m 'один\nдва'"
  const command = '/bin/bash -lc "' + git + '"'
  const parse = (command, cwd = "/slot") => policyCommand({command, cwd}, "/slot")
  assert.equal(parse(command), git)
  assert.equal(parse(command, "/other"), command)
  const ctx = {role:"slot", roots:["/slot"]}
  assert.equal(bashAllowed(ctx, parse(command)), false)
  assert.equal(bashAllowed({...ctx, selfCommit:true}, parse(command)), true)
  for (const x of [command + " && pwd", command.replace("один", "$(pwd)"), command.replace("один", "a\\b"), command.replace("commit", "commit --no-verify")])
    assert.equal(parse(x), x)
})

test("коммит из автопоезда: точная причина отказа для файла и разрешение на отдельные -m", async () => {
  const { decide } = await import("../dashboard/agent-policy.mjs")
  const ctx = { role: "slot", roots: ["/slot"], commitOpen: true, selfCommit: false, full: true }
  const check = command => decide(ctx, { kind: "bash", command: policyCommand({ command, cwd: "/slot" }, "/slot") })
  assert.match(check("/bin/bash -lc 'git commit -F /tmp/demo-commit.abc123'").deny, /отдельными -m/)
  assert.equal(check("/bin/bash -lc \"git commit -m 'fix(ui): WV-0001 — поиск' -m 'Проверены фильтры' -m 'Wave: WV-0001'\""), "allow")
})

test("план коммита Codex отдельным ходом только для чтения, следующий ход возвращает настройки слота", async t => {
  const { agent, messages, notify, reply } = fixture(t)
  agent.send("план", { plan: true })
  assert.throws(() => agent.send("ещё", { plan: true }), /свободный агент/)
  await reply({})
  await reply({ thread: { id: "abc" } })
  assert.deepEqual(messages.at(-1).params.sandboxPolicy, { type: "readOnly", networkAccess: false })
  await reply({ turn: { id: "t1" } })
  notify("turn/completed", { turn: { id: "t1", status: "completed" } })
  agent.send("продолжай")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.at(-1).params.sandboxPolicy.type, "workspaceWrite")
})

const tick = () => new Promise(resolve => setImmediate(resolve))
const ids = { threadId:"dry", turnId:"turn-1" }
const limit = { message:"лимит", codexErrorInfo:{responseTooManyFailedAttempts:{httpStatusCode:429}} }
const user = { type:"userMessage", id:"input", content:[{type:"text",text:"волна"}] }
const failed = { id:ids.turnId, status:"failed", error:limit, items:[],itemsView:"notLoaded" }
const full = { ...failed, items:[user], itemsView:"full" }

async function guarded(t,extra = {}) {
  const f = fixture(t,{guardAttempts:true,model:"first",readTokens:2048,...extra})
  f.agent.send("волна")
  await f.reply({})
  assert.equal(f.messages.at(-1).params.config.tool_output_token_limit,2048)
  await f.reply({thread:{id:ids.threadId},model:"first"})
  await f.reply({turn:{id:ids.turnId}})
  f.notify("item/completed",{...ids,item:user})
  f.finish = (error=limit) => {
    f.notify("error",{...ids,error,willRetry:false})
    f.notify("turn/completed",{threadId:ids.threadId,turn:{...failed,error}})
  }
  return f
}

test("Codex сверяет историю отказа и каталог, передаёт резерв в следующий turn/start",async t => {
  const f = await guarded(t)
  f.finish()
  assert.equal(f.messages.at(-1).method,"thread/turns/list")
  assert.equal(f.messages.at(-1).params.itemsView,"full")
  await f.reply({data:[full]})
  assert.equal(f.events.at(-1).refusedBeforeStart,true)
  const p = f.agent.confirmModel("backup")
  await tick()
  assert.equal(f.messages.at(-1).method,"model/list")
  await f.reply({data:[],nextCursor:"next"})
  assert.equal(f.messages.at(-1).params.cursor,"next")
  await f.reply({data:[{model:"backup",hidden:false}]})
  await p
  f.agent.send("волна")
  await tick()
  assert.equal(f.messages.at(-1).params.model,"backup")
  assert.equal(f.messages.at(-1).params.threadId,ids.threadId)
  await f.reply({turn:{id:"turn-2"}})
  f.notify("turn/completed",{threadId:ids.threadId,turn:{id:"turn-2",status:"completed"}})
  assert.equal(f.events.at(-1).ok,true)
})

test("Codex не повторяет при тексте 429, обрыве, расходе, запросе прав, выводе, отмене или действии",async t => {
  for (const act of [
    f=>f.finish({message:"HTTP 429"}),
    f=>f.finish({message:"сбой",codexErrorInfo:{responseStreamDisconnected:{httpStatusCode:429}}}),
    f=>f.notify("thread/tokenUsage/updated",{...ids,tokenUsage:{last:{inputTokens:9}}}),
    f=>f.notify("item/commandExecution/requestApproval",{...ids,command:"pwd"},12),
    f=>f.notify("item/agentMessage/delta",{...ids,itemId:"x",delta:"ответ"}),
    f=>f.agent.interrupt(),
    f=>f.notify("item/started",{...ids,item:{type:"commandExecution",id:"cmd",command:"cat test"}})
  ]) {
    const f = await guarded(t)
    act(f)
    if (f.events.at(-1).type !== "turn.end") f.finish()
    assert.equal(f.events.at(-1).type,"turn.end")
    assert.equal(f.events.at(-1).refusedBeforeStart,undefined)
  }
})

test("Codex не доверяет чужой или неполной истории и скрытому резерву",async t => {
  for (const diff of [{id:"other"},{itemsView:"summary"},{items:[]},{items:[user,{type:"fileChange"}]},{items:[{...user,content:[]}]},{error:null}]) {
    const f = await guarded(t)
    f.finish()
    await f.reply({data:[{...full,...diff}]})
    assert.equal(f.events.at(-1).refusedBeforeStart,undefined)
  }
  const f = await guarded(t)
  f.finish()
  await f.reply({data:[full]})
  const rejected = assert.rejects(f.agent.confirmModel("hidden"),/не найдена/)
  await tick()
  await f.reply({data:[{model:"hidden",hidden:true}]})
  await rejected
})

test("подмена модели при старте останавливает отправку, смена маршрута в ходе исключает зачёт",async t => {
  const old = process.env.DASH_RELIABILITY
  t.after(() => { if (old == null) delete process.env.DASH_RELIABILITY; else process.env.DASH_RELIABILITY=old })
  process.env.DASH_RELIABILITY="routes"
  const first = fixture(t,{model:"requested"})
  first.agent.send("проверить")
  await first.reply({})
  await first.reply({thread:{id:"t"},model:"other"})
  assert.equal(first.messages.some(m => m.method === "turn/start"),false)
  assert.ok(first.events.some(e => e.type === "error" && /другую модель/.test(e.message)))
  const second = fixture(t,{model:"requested"})
  second.agent.send("проверить")
  await second.reply({})
  await second.reply({thread:{id:"t"},model:"requested"})
  await second.reply({turn:{id:"id"}})
  second.notify("model/rerouted",{threadId:"t",turnId:"id"})
  second.notify("turn/completed",{threadId:"t",turn:{id:"id",status:"completed"}})
  assert.equal(second.events.find(e => e.type === "turn.end").ok,false)
})

test("смена модели сохраняет беседу и проверяет каталог до второго хода",async t => {
  const prior = process.env.DASH_FACTORY
  process.env.DASH_FACTORY = "routing"
  t.after(() => { if (prior === undefined) delete process.env.DASH_FACTORY; else process.env.DASH_FACTORY = prior })
  const {messages,reply,notify,agent} = fixture(t,{model:"one"})
  await reply({})
  await reply({thread:{id:"same"},model:"one"})
  notify("account/rateLimits/updated",{rateLimits:{primary:{usedPercent:40}}})
  agent.send("до переключения")
  await reply({turn:{id:"first"}})
  notify("turn/completed",{threadId:"same",turn:{id:"first",status:"completed"}})
  agent.setModel("two")
  agent.send("после переключения")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.at(-1).method,"model/list")
  await reply({data:[{model:"two"}]})
  assert.equal(messages.at(-1).method,"turn/start")
  assert.equal(messages.at(-1).params.threadId,"same")
  assert.equal(messages.at(-1).params.model,"two")
  await reply({turn:{id:"second"}})
  notify("turn/completed",{threadId:"same",turn:{id:"second",status:"completed"}})
  assert.equal(messages.filter(x => x.method === "thread/start").length,1)
})

test("подтверждённый отказ оркестратора переключает модель ровно один раз без смены треда",async t => {
  const calls = []
  const f = await guarded(t,{verifiedFallback:"reserve",canReserve:()=>true,onReserve:m=>calls.push(m)})
  f.finish()
  await f.reply({data:[full]})
  assert.equal(f.messages.at(-1).method,"model/list")
  await f.reply({data:[{model:"reserve"}]})
  const request = f.messages.at(-1)
  assert.equal(request.method,"turn/start")
  assert.equal(request.params.model,"reserve")
  assert.equal(request.params.threadId,ids.threadId)
  assert.equal(request.params.input[0].text,"волна")
  assert.deepEqual(calls,["reserve"])
  assert.equal(f.events.filter(e=>e.type==="turn.end").length,0)
  await f.reply({turn:{id:ids.turnId}})
  f.notify("item/completed",{...ids,item:user})
  f.finish()
  await f.reply({data:[full]})
  assert.equal(f.events.at(-1).type,"turn.end")
  assert.equal(f.messages.filter(m=>m.method==="turn/start").length,2)
})

test("пауза во время проверки резерва не выдаёт задание повторно",async t => {
  let allowed = true
  const f = await guarded(t,{verifiedFallback:"reserve",canReserve:()=>allowed})
  f.finish()
  await f.reply({data:[full]})
  allowed = false
  await f.reply({data:[{model:"reserve"}]})
  assert.equal(f.events.at(-1).ok,false)
  assert.equal(f.messages.filter(m=>m.method==="turn/start").length,1)
})

test("подготовка беседы без хода открывает один поток и принимает первый доклад", async t => {
  const {messages, events, reply, agent} = fixture(t)
  const ready = agent.sessionReady()
  await reply({})
  assert.equal(messages.at(-1).method, "thread/start")
  await reply({thread:{id:"hub"}})
  assert.equal(await ready, "hub")
  assert.equal(events.filter(x=>x.type==="session").length, 1)
  assert.equal(messages.filter(m=>m.method==="turn/start").length, 0)
  agent.send("Согласовать тип")
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(messages.at(-1).method,"turn/start")
  assert.equal(messages.at(-1).params.threadId,"hub")
  await reply({turn:{id:"first"}})
})

test("нет записи пустой беседы — новая сессия без истории и без хода модели", async t => {
  const { messages, events, reply, reject, agent } = fixture(t, { resume: "old" })
  await reply({})
  await reject("thread not found")
  await reply({ thread: { id: "fresh" } })
  assert.equal(await agent.sessionReady(), "fresh")
  assert.equal(events.find(e => e.type === "session").replaced, true)
  assert.deepEqual(messages.map(m => m.method), ["initialize", "initialized", "thread/resume", "thread/start"])
})

test("разведка: отдельное решение только по команде в корне без сетевых и дополнительных прав", async t => {
  const {events,notify,reply,agent} = fixture(t,{readOnly:true,sandbox:"read-only"})
  agent.send("чтение")
  await reply({})
  await reply({thread:{id:"a"}})
  await reply({turn:{id:"b"}})
  let id = 100
  for (const opts of [{},{cwd:"/"},{permissions:{}},{networkApprovalContext:{}},{additionalPermissions:{}},{kind:"writeStdin"},{proposedNetworkPolicyAmendments:[{}]}]) {
    notify("item/commandExecution/requestApproval",{kind:"command",command:"cat a.ts",cwd:"/tmp",proposedExecpolicyAmendment:["cat"],...opts},id++)
    const e = events.at(-1)
    assert.equal(e.manual,true)
    assert.equal(!!e.input.localReadCandidate,!Object.keys(opts).length)
    agent.answerPermission(e.id,{allow:false})
  }
})

test("после возобновления старый счётчик не попадает в новый расход и не прерывает ход",async t=>{
  const before = {inputTokens:4284075,cachedInputTokens:3921010,outputTokens:15181}
  const f=fixture(t,{resume:"abc",monitorBudget:true,usageTotal:before})
  f.agent.send("проверить")
  await f.reply({})
  await f.reply({thread:{id:"abc"}})
  await f.reply({turn:{id:"next"}})
  const notify=(total,last)=>f.notify("thread/tokenUsage/updated",{threadId:"abc",turnId:"next",tokenUsage:{last,total}})
  notify(before,{inputTokens:141731,cachedInputTokens:140501,outputTokens:431})
  assert.equal(f.events.filter(e=>e.type==="budget.usage").length,0)
  const after = {inputTokens:4427599,cachedInputTokens:3921010,outputTokens:15239}
  const last = {inputTokens:143524,cachedInputTokens:0,outputTokens:58,totalTokens:143582}
  notify(after,last)
  notify(after,last)
  f.notify("turn/completed",{turn:{id:"next",status:"completed"}})
  assert.deepEqual(f.events.at(-1).usage,{in:143524,cacheRead:0,cacheWrite:0,out:58})
  assert.deepEqual(f.events.at(-1).usageTotal,after)
  assert.equal(f.events.filter(e=>e.type==="budget.usage").length,1)
  f.agent.send("контроль")
  await new Promise(resolve=>setImmediate(resolve))
  await f.reply({turn:{id:"control"}})
  f.notify("thread/tokenUsage/updated",{threadId:"abc",turnId:"control",tokenUsage:{total:after,last}})
  f.notify("turn/completed",{turn:{id:"control",status:"interrupted"}})
  assert.equal(f.events.at(-1).usage,null)
})

test("первый реальный запрос после resume учитывается даже без предварительного уведомления",async t=>{
  const f=fixture(t,{resume:"abc",monitorBudget:true,usageTotal:{inputTokens:66484775,cachedInputTokens:65904035,outputTokens:195572}})
  f.agent.send("исправить")
  await f.reply({})
  await f.reply({thread:{id:"abc"}})
  await f.reply({turn:{id:"x"}})
  f.notify("thread/tokenUsage/updated",{threadId:"abc",turnId:"x",tokenUsage:{
    total:{inputTokens:66638191,cachedInputTokens:65915555,outputTokens:195758},
    last:{inputTokens:153416,cachedInputTokens:11520,outputTokens:186,totalTokens:153602}}})
  f.notify("turn/completed",{turn:{id:"x",status:"completed"}})
  assert.deepEqual(f.events.at(-1).usage,{in:153416,cacheRead:11520,cacheWrite:0,out:186})
})
