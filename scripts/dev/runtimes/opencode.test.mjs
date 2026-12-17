// opencode.test.mjs — контрактный тест адаптера opencode на поддельном бинарнике: скрипт node печатает синтетический JSONL
// по схеме `opencode run --format json` и записывает, с какими аргументами и каким заданием его запустили. Настоящий
// opencode не запускается и модели не тратятся. Проверяется: разбор событий в нормализованные, первый ход без `--session`
// и второй с ним, очередь сообщений во время хода, прерывание, сбой хода, своя история, разовый запуск (--agent plan),
// запреты слота в AGENTS.md и info/exclude, а также что чужой `agent.bin` (dsh от acp) не запускается вместо opencode.
import { test, after } from "node:test"
import assert from "node:assert/strict"
import cp from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as C from "./opencode.mjs"

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dk-opencode-"))
after(() => fs.rmSync(TMP, { recursive: true, force: true }))

// Поддельный opencode: ход по заданию из stdin. «СБОЙ» — код 1; «ЗАВИСНИ» — инструмент и ожидание SIGINT; иначе обычный ход.
const FAKE = path.join(TMP, "fake-opencode.mjs")
fs.writeFileSync(FAKE, `
import fs from "node:fs"
const args = process.argv.slice(2), si = args.indexOf("--session"), sid = si >= 0 ? args[si + 1] : "ses_fake_1"
let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => { input += d })
process.stdin.on("end", () => {
  fs.appendFileSync(process.env.FAKE_OC_LOG, JSON.stringify({ args, input }) + "\\n")
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
  out({ type: "step_start", sessionID: sid, part: { id: "prt_0", messageID: "msg_1", type: "step-start" } })
  if (input.includes("СБОЙ")) { process.exitCode = 1; return }
  out({ type: "tool_use", sessionID: sid, part: { id: "call_1", messageID: "msg_1", tool: "read", state: { status: "completed", input: { path: "a.txt" }, output: "1: привет" } } })
  if (input.includes("ЗАВИСНИ")) { process.on("SIGINT", () => process.exit(130)); setInterval(() => {}, 1000); return }
  out({ type: "text", sessionID: sid, part: { id: "prt_1", messageID: "msg_1", text: "готово" } })
  out({ type: "step_finish", sessionID: sid, part: { id: "prt_2", type: "step-finish", reason: "stop", cost: 0.001, tokens: { input: 100, output: 5, reasoning: 2, cache: { read: 50, write: 0 } } } })
})
`)
const LOG = path.join(TMP, "runs.jsonl")
process.env.DISPATCHER_AGENT_FORWARD_ENV = "FAKE_OC_LOG"
process.env.FAKE_OC_LOG = LOG
const BIN = { cmd: process.execPath, pre: [FAKE] }
const cwd = path.join(TMP, "work")
fs.mkdirSync(cwd, { recursive: true })
const hroot = path.join(TMP, "hist")
const runs = () => fs.readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l))
const wait = (fn, ms = 20e3) =>
  new Promise((res, rej) => {
    const t0 = Date.now()
    const t = setInterval(() => {
      if (fn()) { clearInterval(t); res() }
      else if (Date.now() - t0 > ms) { clearInterval(t); rej(new Error("не дождались")) }
    }, 25)
  })

test("argv: модель, продолжение беседы и режим только чтения", () => {
  assert.deepEqual(C.argv({}), ["run", "--format", "json", "--auto"])
  assert.deepEqual(C.argv({ model: "opencode/x-free", resume: "ses_1", readOnly: true }), ["run", "--format", "json", "-m", "opencode/x-free", "--session", "ses_1", "--agent", "plan", "--auto"])
})

test("parseEvent: беседа один раз, инструмент парой, текст и расход из step_finish", () => {
  const st = C.newParseState("p:", "opencode/x-free")
  const lines = [
    { type: "step_start", sessionID: "ses_1", part: { id: "prt_0" } },
    {
      type: "tool_use", sessionID: "ses_1",
      part: { id: "call_1", tool: "grep", state: { status: "completed", input: { pattern: "ок" }, output: "нашлось" } },
    },
    { type: "text", sessionID: "ses_1", part: { id: "prt_1", messageID: "msg_1", text: "готово" } },
    { type: "step_finish", sessionID: "ses_1", part: { reason: "stop", cost: 0.5, tokens: { input: 10, output: 3, reasoning: 1, cache: { read: 7, write: 2 } } } },
  ]
  const ev = lines.flatMap((m) => C.parseEvent(m, st))
  assert.deepEqual(ev.map((e) => e.type), ["session", "tool.start", "tool.end", "text"])
  assert.equal(ev[0].id, "ses_1")
  assert.deepEqual(
    { type: ev[1].type, id: ev[1].id, name: ev[1].name, kind: ev[1].kind, pattern: ev[1].input.pattern, raw: ev[1].input.raw },
    { type: "tool.start", id: "p:call_1", name: "grep", kind: "search", pattern: "ок", raw: { pattern: "ок" } },
  )
  assert.equal(ev[2].ok, true)
  assert.equal(ev[3].text, "готово")
  assert.deepEqual(
    { in: st.usage.in, out: st.usage.out, cacheRead: st.usage.cacheRead, cacheWrite: st.usage.cacheWrite, cost: st.usage.cost, ctx: st.ctxTokens },
    { in: 10, out: 4, cacheRead: 7, cacheWrite: 2, cost: 0.5, ctx: 17 },
  )
  // повторные события той же беседы не дают второго `session`
  assert.equal(C.parseEvent({ type: "text", sessionID: "ses_1", part: { text: "ещё" } }, st).filter((e) => e.type === "session").length, 0)
})

test("onceText: ответ — последний text в JSONL", () => {
  const out = ['{"type":"text","part":{"text":"первый"}}', "мусор", '{"type":"text","part":{"text":"последний"}}'].join("\n")
  assert.equal(C.onceText(out), "последний")
})

test("ход: первый без --session, второй с ним; события, расход и своя история", async () => {
  const events = []
  const h = C.start({ cwd, model: "opencode/x-free", systemPrompt: "РОЛЬ: слот", bin: BIN, histRoot: hroot }, { spawn: cp.spawn, onEvent: (e) => events.push(e) })
  h.send("привет")
  await wait(() => events.some((e) => e.type === "turn.end"))
  const te = events.find((e) => e.type === "turn.end")
  assert.equal(te.ok, true)
  assert.equal(te.usage.in, 100)
  assert.equal(te.usage.out, 7, "reasoning прибавляется к выходу")
  assert.equal(te.ctxTokens, 150)
  assert.equal(events.filter((e) => e.type === "session").length, 1)

  h.send("продолжи")
  await wait(() => events.filter((e) => e.type === "turn.end").length >= 2)
  const r = runs()
  assert.deepEqual(r[0].args.slice(0, 3), ["run", "--format", "json"])
  assert.equal(r[0].input.startsWith("РОЛЬ: слот"), true, "подсказка роли — началом первого задания")
  assert.equal(r[0].args.includes("--session"), false, "первый ход — новая беседа")
  assert.equal(r[1].args[r[1].args.indexOf("--session") + 1], "ses_fake_1", "второй ход продолжает беседу")
  assert.equal(r[1].input, "продолжи", "подсказка роли не повторяется")
  h.kill()

  const hist = fs.readFileSync(path.join(hroot, cwd.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase(), "ses_fake_1.jsonl"), "utf8")
  assert.match(hist, /"type":"user","text":"привет"/)
  assert.match(hist, /"type":"text".*"text":"готово"/)
  assert.deepEqual((await C.readHistory(cwd, "ses_fake_1", hroot)).map((x) => x.t), ["user", "tool", "assistant", "user", "tool", "assistant"])
  assert.equal(C.lastAnswer(hist).text, "готово")
  assert.deepEqual(C.latestSession(cwd, hroot), { id: "ses_fake_1", at: C.latestSession(cwd, hroot).at })
})

test("очередь и прерывание: сообщение во время хода уходит следующим, прерванный ход закрывается как «прерван»", async () => {
  const events = []
  const before = runs().length
  const h = C.start({ cwd, model: "m", bin: BIN, histRoot: hroot }, { spawn: cp.spawn, onEvent: (e) => events.push(e) })
  h.send("ЗАВИСНИ")
  await wait(() => events.some((e) => e.type === "tool.end"))
  h.send("в очереди")
  assert.equal(h.queued(), 1, "сообщение во время хода ждёт в очереди")
  h.interrupt()
  await wait(() => events.some((e) => e.type === "turn.end" && e.ok === false))
  assert.equal(events.find((e) => e.type === "turn.end" && e.ok === false).why, "прерван")
  // прерванный ход очередь не разбирает: накопленное уходит следующим send вместе с новым заданием
  assert.equal(h.queued(), 1)
  h.send("дальше")
  await wait(() => runs().some((x) => x.input.includes("дальше")))
  assert.equal(runs().find((x) => x.input.includes("дальше")).input, "в очереди\n\nдальше")
  h.kill()
})

test("сбой хода: код выхода даёт turn.end с ok:false", async () => {
  const events = []
  const h = C.start({ cwd, model: "m", bin: BIN, histRoot: hroot }, { spawn: cp.spawn, onEvent: (e) => events.push(e) })
  h.send("СБОЙ")
  await wait(() => events.some((e) => e.type === "turn.end"))
  assert.equal(events.find((e) => e.type === "turn.end").ok, false)
  h.kill()
})

test("разовый запуск: --agent plan и задание в stdin", async () => {
  const c = C.onceCommand({ prompt: "задание", model: "opencode/x-free", readOnly: true, bin: BIN })
  assert.deepEqual(c.args, [...BIN.pre, "run", "--format", "json", "-m", "opencode/x-free", "--agent", "plan", "--auto"])
  assert.equal(c.input, "задание")
  assert.equal(C.onceCommand({ readOnly: false, bin: BIN }).args.includes("--agent"), false)
})

test("чужой agent.bin (dsh от acp) не запускается: ищем opencode в PATH", () => {
  const dir = path.join(TMP, "path")
  fs.mkdirSync(dir, { recursive: true })
  const fake = path.join(dir, "opencode")
  fs.writeFileSync(fake, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  const b = C.findBin({ bin: "dsh", env: { PATH: dir }, platform: "linux" })
  assert.equal(b.cmd, fake.replace(/\\/g, "/"))
  assert.deepEqual(C.findBin({ bin: "/opt/oc/opencode", env: { PATH: dir }, platform: "linux" }), { cmd: "/opt/oc/opencode", pre: [] })
})

test("запреты слота: AGENTS.md и строка в info/exclude; файл проекта в git не трогается", () => {
  const repo = path.join(TMP, "slot")
  fs.mkdirSync(repo, { recursive: true })
  cp.execFileSync("git", ["init", "-q", repo])
  const r = C.writeSlotPolicy(repo, { deny: { commands: ["rm -rf /"], edit: [".env"], ask: ["git push"], read: ["secrets/**"] }, editDeny: ["package.json"] })
  const text = fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8")
  assert.match(text, /dispatcher: slot-policy/)
  assert.match(text, /Нельзя запускать/)
  assert.match(text, /`rm -rf \/`/)
  assert.match(text, /Нельзя править/)
  assert.match(text, /package\.json/)
  assert.equal(r.excluded, true)
  assert.match(fs.readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8"), /^\/AGENTS\.md$/m)
  // повторная запись не копирует наш же файл в «правила проекта»
  assert.equal(C.writeSlotPolicy(repo, { deny: {} }).merged, false)
  // AGENTS.md, который проект держит в git, не переписывается (файл в exclude, поэтому add -f)
  cp.execFileSync("git", ["-C", repo, "add", "-f", "AGENTS.md"])
  assert.equal(C.writeSlotPolicy(repo, { deny: {} }), null)
})
