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
  return { messages, events, history, notify, reply, agent }
}

test("поток, очередь, прерывание и учёт расхода после продолжения беседы", async t => {
  const { messages, events, notify, reply, agent } = fixture(t, { resume: "abc" })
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
