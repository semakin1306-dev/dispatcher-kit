// acp.test.mjs — контрактный тест адаптера DeepSeek Harness (ACP) на поддельном агенте: node-скрипт говорит JSON-RPC
// по stdin/stdout так же, как `dsh --profile acp`. Настоящий DSH не запускается.
// Проверяется: рукопожатие и сессия, поток текста и инструментов, запрос разрешения (allow/deny), итог хода с расходом,
// модель через set_config_option, очередь сообщений во время хода, персона префиксом, разовый запуск и прямое окружение.
import { describe, test, after } from "node:test"
import assert from "node:assert/strict"
import cp from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dk-acp-"))
after(() => fs.rmSync(TMP, { recursive: true, force: true }))

// Папка данных — своя: адаптер пишет туда патч скиллов и патч маршрута роли (config.mjs читает DASH_DATA при загрузке).
const ACPDIR = path.join(TMP, "data", "acp")
process.env.DASH_DATA = path.join(TMP, "data")
const A = await import("./acp.mjs")
const I = await import("./index.mjs")

const FAKE = path.join(TMP, "fake-acp.mjs")
fs.writeFileSync(FAKE, `
import fs from "node:fs"
const log = (o) => fs.appendFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(o) + "\\n")
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
const perms = new Map(); let n = 100; let session = "s1"; let busy = 0
const upd = (u) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session, update: u } })
const ask = (toolCall, options) => {
  const id = n++
  out({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: session, toolCall, options } })
  return new Promise((r) => perms.set(id, r))
}
async function handle(m) {
  log({ method: m.method || "response", params: m.params || null, id: m.id ?? null })
  if (m.id != null && m.method === undefined) { const r = perms.get(m.id); if (r) { perms.delete(m.id); r(m.result) } return }
  if (m.method === "initialize") return out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } } })
  if (m.method === "session/new") { session = "s1"; return out({ jsonrpc: "2.0", id: m.id, result: { sessionId: session, configOptions: [{ id: "model", type: "select", options: [] }] } }) }
  if (m.method === "session/resume") { session = m.params.sessionId; return out({ jsonrpc: "2.0", id: m.id, result: { sessionId: session } }) }
  if (m.method === "session/set_config_option") return out({ jsonrpc: "2.0", id: m.id, result: {} })
  if (m.method === "session/close") return out({ jsonrpc: "2.0", id: m.id, result: {} })
  if (m.method === "session/prompt") {
    busy++; const text = (m.params.prompt || []).map((b) => b.text || "").join("")
    if (text.includes("БЕЗ ПРОГРЕССА")) return
    upd({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "думаю " } })
    if (text.includes("МЕДЛЕННО")) await new Promise((r) => setTimeout(r, 300))
    upd({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "и отвечаю" } })
    upd({ sessionUpdate: "tool_call", toolCallId: "t1", title: "bash", name: "bash", kind: "other", status: "pending", rawInput: { command: "echo hi", description: "echo" } })
    const toolCall = { toolCallId: "t1", title: "bash", name: "bash", kind: "other", rawInput: { command: "echo hi", description: "echo" } }
    const d = await ask(toolCall, [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }])
    const ok = d && d.outcome && d.outcome.optionId === "allow"
    upd({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: ok ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: ok ? "hi" : "нет" } }] })
    upd({ sessionUpdate: "usage_update", used: 5972, size: 1000000 })
    busy--; out({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn", usage: { totalTokens: 42, inputTokens: 10, outputTokens: 5, cachedReadTokens: 7, cachedWriteTokens: 3 } } })
  }
}
let buf = ""; process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) handle(JSON.parse(l)) } })
`, "utf8")

const LOG = path.join(TMP, "log.ndjson")
process.env.DISPATCHER_AGENT_FORWARD_ENV = "FAKE_ACP_LOG FAKE_ACP_MODE"
process.env.FAKE_ACP_LOG = LOG
const BIN = { cmd: process.execPath, pre: [FAKE] }

// Второй поддельный агент — про продолжение сессии: DSH отвечает на session/resume без sessionId, а на провале
// оставляет процесс живым держать запись сессии. Режим задаётся FAKE_ACP_MODE: resume (по умолчанию) или fail.
const FAKE2 = path.join(TMP, "fake-acp2.mjs")
fs.writeFileSync(FAKE2, `
const mode = process.env.FAKE_ACP_MODE || "resume"
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
async function handle(m) {
  if (m.method === "initialize") return out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } })
  if (m.method === "session/resume") {
    if (mode !== "resume") return out({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Internal error", data: { details: "session is already owned by an active write handle" } } })
    return out({ jsonrpc: "2.0", id: m.id, result: { configOptions: [] } })
  }
  if (m.method === "session/new") return out({ jsonrpc: "2.0", id: m.id, result: mode === "fail" ? {} : { sessionId: "s-new" } })
  if (m.method === "session/set_config_option") return out({ jsonrpc: "2.0", id: m.id, result: {} })
  if (m.method === "session/close") return out({ jsonrpc: "2.0", id: m.id, result: {} })
  if (m.method === "session/prompt") {
    const text = mode === "fresh" ? m.params.prompt[0].text : "продолжаю"
    out({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: m.params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } }
    } })
    return out({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } })
  }
}
let buf = ""; process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) handle(JSON.parse(l)) } })
`, "utf8")
const BIN2 = { cmd: process.execPath, pre: [FAKE2] }

function collect() {
  const events = [], waiters = []
  const push = (e) => { events.push(e); for (const w of [...waiters]) if (w.pred(e)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(e) } }
  return { events, onEvent: push, waitFor: (pred) => { const f = events.find(pred); return f ? Promise.resolve(f) : new Promise((r) => waiters.push({ pred, resolve: r })) } }
}
const start = (opts, c) => A.start({ cwd: TMP, bin: BIN, ...opts }, { spawn: cp.spawn, kill: (p) => p.kill(), onEvent: c.onEvent })

describe("ACP-рантайм", () => {
  test("сессия, текст, инструмент, разрешение allow, итог с расходом", async () => {
    const c = collect()
    const h = start({ model: '["polza","deepseek/deepseek-v4.1-flash"]', systemPrompt: "Ты тестовый агент." }, c)
    const s = await c.waitFor((e) => e.type === "session")
    assert.equal(s.id, "s1")
    h.send("привет")
    const p = await c.waitFor((e) => e.type === "permission")
    assert.equal(p.kind, "bash"); assert.equal(p.input.command, "echo hi")
    assert.equal(h.answerPermission(p.id, { allow: true }), true)
    const end = await c.waitFor((e) => e.type === "turn.end")
    assert.equal(end.ok, true); assert.equal(end.usage.out, 5); assert.equal(end.ctxTokens, 5972, "контекст берём из usage_update DSH")
    assert.equal(c.events.filter((e) => e.type === "text.delta").map((e) => e.text).join(""), "думаю и отвечаю")
    assert.equal(c.events.find((e) => e.type === "tool.end").ok, true)
    const firstPrompt = fs.readFileSync(LOG, "utf8").split("\n").filter(Boolean).map(JSON.parse).find((x) => x.method === "session/prompt")
    assert.match(firstPrompt.params.prompt[0].text, /^Ты тестовый агент\.\n\nпривет/)
    const cfg = fs.readFileSync(LOG, "utf8").split("\n").filter(Boolean).map(JSON.parse).find((x) => x.method === "session/set_config_option")
    assert.equal(cfg.params.value, '["polza","deepseek/deepseek-v4.1-flash"]')
    h.kill()
  })

  test("история сохраняет текст и инструменты — чат переживает перезапуск", async () => {
    const c = collect()
    const h = start({}, c)
    await c.waitFor((e) => e.type === "session")
    h.send("привет")
    const p = await c.waitFor((e) => e.type === "permission")
    h.answerPermission(p.id, { allow: true })
    await c.waitFor((e) => e.type === "turn.end")
    const last = A.latestSession(TMP)
    assert.ok(last && last.id, "сессия найдена в своей истории")
    const hist = await A.readHistory(TMP, last.id)
    assert.ok(hist.some((x) => x.t === "user" && x.text === "привет"), "вопрос в истории")
    assert.ok(hist.some((x) => x.t === "assistant" && /думаю/.test(x.text)), "ответ в истории")
    assert.ok(hist.some((x) => x.t === "tool" && x.kind === "bash"), "инструмент в истории")
    h.kill()
  })

  test("deny — инструмент с ошибкой, ход всё равно заканчивается", async () => {
    const c = collect()
    const h = start({}, c)
    await c.waitFor((e) => e.type === "session")
    h.send("привет")
    const p = await c.waitFor((e) => e.type === "permission")
    h.answerPermission(p.id, { allow: false })
    const end = await c.waitFor((e) => e.type === "turn.end")
    assert.equal(end.ok, true)
    assert.equal(c.events.find((e) => e.type === "tool.end").ok, false)
    h.kill()
  })

  test("сообщение во время хода встаёт в очередь", async () => {
    const c = collect()
    const h = start({}, c)
    await c.waitFor((e) => e.type === "session")
    h.send("МЕДЛЕННО раз")
    h.send("два")
    await c.waitFor((e) => e.type === "permission")
    let p = c.events.find((e) => e.type === "permission"); h.answerPermission(p.id, { allow: true })
    await c.waitFor((e) => e.type === "turn.end")
    const p2 = await c.waitFor((e) => e.type === "permission" && e.id !== p.id)
    h.answerPermission(p2.id, { allow: true })
    await c.waitFor((e) => e.type === "turn.end" && c.events.filter((x) => x.type === "turn.end").length > 1)
    assert.equal(c.events.filter((e) => e.type === "turn.end").length, 2)
    h.kill()
  })

  test("продолжение сессии: DSH отвечает без sessionId — id берём из запроса", async () => {
    const c = collect()
    const h = A.start({ cwd: TMP, bin: BIN2, resume: "s-old" }, { spawn: cp.spawn, kill: (p) => p.kill(), onEvent: c.onEvent })
    const s = await c.waitFor((e) => e.type === "session")
    assert.equal(s.id, "s-old", "успешный resume без sessionId — не провал")
    assert.ok(!c.events.some((e) => e.type === "error"), "ошибки запуска нет")
    h.send("продолжай")
    const end = await c.waitFor((e) => e.type === "turn.end")
    assert.equal(end.ok, true, "в продолженной сессии ход идёт")
    h.kill()
  })

  test("неудачное продолжение: новая сессия получает инструкции роли", { timeout: 5000 }, async () => {
    const c = collect()
    const h = start({ bin: BIN2, resume: "старый-id", systemPrompt: "Инструкции роли", env: { FAKE_ACP_MODE: "fresh" } }, c)
    try {
      assert.equal((await c.waitFor(e => e.type === "session")).id, "s-new")
      h.send("новая задача")
      await c.waitFor(e => e.type === "turn.end")
      assert.equal(c.events.find(e => e.type === "text")?.text, "Инструкции роли\n\nновая задача")
      assert.ok(c.events.some(e => e.type === "stderr" && e.text.includes("новая сессия")))
    } finally { h.kill() }
  })

  test("ожидание разрешения приостанавливает контроль прогресса ACP", { timeout: 5000 }, async () => {
    const c = collect()
    const h = start({ turnIdleMs: 300, cancelGraceMs: 40 }, c)
    try {
      await c.waitFor(e => e.type === "session")
      h.send("ждём решение")
      const p = await c.waitFor(e => e.type === "permission")
      await new Promise(r => setTimeout(r, 450))
      assert.ok(!c.events.some(e => e.type === "turn.end"))
      assert.ok(h.answerPermission(p.id, { allow: true }))
      assert.equal((await c.waitFor(e => e.type === "turn.end")).ok, true)
    } finally { h.kill() }
  })

  test("без прогресса ACP отменяет ход, закрывает процесс и не повторяет очередь", { timeout: 5000 }, async () => {
    const c = collect()
    const h = start({ turnIdleMs: 150, cancelGraceMs: 30 }, c)
    try {
      await c.waitFor(e => e.type === "session")
      h.send("БЕЗ ПРОГРЕССА")
      h.send("не повторять автоматически")
      const end = await c.waitFor(e => e.type === "turn.end")
      assert.equal(end.ok, false)
      assert.match(end.why, /нет прогресса/)
    assert.equal(end.outcomeUncertain, true)
      await c.waitFor(e => e.type === "exit")
      assert.ok(c.events.some(e => e.type === "stderr" && e.text.includes("не отправлены")))
      assert.equal(c.events.filter(e => e.type === "turn.end").length, 1)
    } finally { h.kill() }
  })

  test("провал рукопожатия снимает процесс: сессия не остаётся занятой", async () => {
    const c = collect()
    process.env.FAKE_ACP_MODE = "fail"
    const h = A.start({ cwd: TMP, bin: BIN2, resume: "s-old" }, { spawn: cp.spawn, kill: (p) => p.kill(), onEvent: c.onEvent })
    const err = await c.waitFor((e) => e.type === "error")
    assert.match(err.message, /сессия не открылась/)
    const ex = await c.waitFor((e) => e.type === "exit")
    assert.ok(ex, "процесс снят, а не брошен держать запись сессии")
    delete process.env.FAKE_ACP_MODE
    h.kill()
  })

  test("разовый запуск — headless с заданием в stdin", () => {
    const c = A.onceCommand({ prompt: "проверь", bin: BIN })
    assert.equal(c.cmd, process.execPath, "поддельный агент запускается тем же node")
    assert.ok(c.args.includes("--profile") && c.args.includes("headless"))
    assert.equal(c.args[c.args.length - 1], "-", "задание читается из stdin")
    assert.equal(c.input, "проверь")
  })

  test("разовый запуск ставит маршрут роли патчем: у headless нет флага модели", () => {
    const route = '["polza","deepseek/deepseek-v4.1-flash"]'
    const file = A.onceRoutePatch(route, ACPDIR)
    assert.ok(file && fs.existsSync(file), "патч маршрута записан")
    const text = fs.readFileSync(file, "utf8")
    assert.match(text, /id: agent-default-model/)
    assert.match(text, /provider: "polza"/)
    assert.match(text, /model: "deepseek\/deepseek-v4\.1-flash"/)
    const c = A.onceCommand({ prompt: "п", model: route, bin: BIN })
    assert.ok(c.args.includes("--patch") && c.args.includes(file), "патч уходит в dsh")
    assert.equal(c.args[c.args.length - 1], "-")
  })

  test("не маршрут — патча нет, профиль берёт своё умолчание", () => {
    assert.equal(A.onceRoutePatch("", ACPDIR), "")
    assert.equal(A.onceRoutePatch("deepseek-flash", ACPDIR), "", "имя модели без провайдера — не маршрут")
    assert.equal(A.onceRoutePatch('["polza"]', ACPDIR), "")
    assert.equal(A.onceCommand({ prompt: "п", bin: BIN }).args.filter((x) => /once\.yml$/.test(x)).length, 0)
  })

  test("прямая сеть: туннель Anthropic в разовый запуск не протекает, DASH_ACP_PROXY — можно", () => {
    const env = { HTTPS_PROXY: "http://tunnel", http_proxy: "http://tunnel", PATH: "/bin", DASH_ACP_PROXY: "" }
    const direct = I.onceEnv(A, {}, env)
    assert.equal(direct.HTTPS_PROXY, undefined)
    assert.equal(direct.http_proxy, undefined)
    assert.equal(direct.PATH, "/bin")
    const proxied = I.onceEnv(A, {}, { ...env, DASH_ACP_PROXY: "http://acp:3130" })
    assert.equal(proxied.HTTPS_PROXY, "http://acp:3130", "явное исключение сильнее прямой сети")
    assert.equal(proxied.HTTP_PROXY, "http://acp:3130")
  })

  test("вид инструмента выводится из имени и полей, если ACP прислал other", () => {
    assert.equal(A.kindOf({ kind: "other", name: "bash", rawInput: { command: "ls -la" } }), "bash")
    assert.equal(A.kindOf({ kind: "other", title: "Edit", rawInput: { file_path: "/a", old_string: "x", new_string: "y" } }), "edit")
    assert.equal(A.kindOf({ kind: "other", rawInput: { file_path: "/a", content: "x" } }), "write")
    assert.equal(A.kindOf({ kind: "other", rawInput: { file_path: "/a" } }), "read")
    assert.equal(A.kindOf({ kind: "other", rawInput: { pattern: "foo" } }), "search")
    assert.equal(A.kindOf({ kind: "execute", rawInput: {} }), "bash", "известный kind сильнее догадки")
  })

  test("прямое окружение: прокси Anthropic не протекает", () => {
    const env = A.directEnv({ HTTPS_PROXY: "http://tunnel", http_proxy: "x", PATH: "/bin" })
    assert.deepEqual(env, { PATH: "/bin" })
  })
})
