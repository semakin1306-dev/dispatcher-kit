import { childEnv } from "./child-env.mjs"
// runtimes/acp.mjs — адаптер DeepSeek Harness по Agent Client Protocol (ACP): один процесс `dsh --profile acp` на агента,
// ходы — `session/prompt`, события — `session/update`, разрешения — `session/request_permission`.
//
// Контракт рантайма — runtimes/index.mjs. Наружу уходят только нормализованные события и нейтральные имена инструментов
// (KINDS), поэтому диспетчерская не знает ни про JSON-RPC, ни про ACP.
//
// Как устроено:
//   · процесс живёт между ходами (caps.persistentProcess): send пишет `session/prompt`, ответ ждём один на ход;
//   · продолжение — `session/resume`; DSH отвечает на него без sessionId (только configOptions), id берём из запроса;
//   · сообщения во время хода копятся и уходят следующим ходом;
//   · разрешения — настоящие (caps.permissionHook): ACP-запрос ждёт ответа, answerPermission выбирает optionId;
//   · модель — маршрут ACP (например ["polza","deepseek/deepseek-v4.1-flash"]), ставится session/set_config_option;
//   · сеть — ПРЯМАЯ: туннель Anthropic (agent.proxy) в ACP не передаётся, явное исключение — DASH_ACP_PROXY;
//   · скиллы диспетчерской — патчем профиля (skill-filesystem → customSkillDirs), иначе у слота их не видно;
//   · разовый запуск (ревью/ретро) — приложение headless, задание в stdin; маршрут роли ставится патчем
//     `agent-default-model` (у headless нет флага модели), иначе берётся умолчание профиля.
//   · история чата — своя: нормализованные события ходов пишутся в <данные>/acp-sessions/<папка>/<session>.jsonl.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { PROJECT } from "../slots.mjs"
import { DATA } from "../dashboard/config.mjs"
import { killTree } from "../dashboard/spawner.mjs"
import { findAgentBin, ownBinName } from "./bin.mjs"

export const name = "acp"
export const label = "DeepSeek Harness (ACP)"
export const experimental = true
export const caps = { permissionHook: true, persistentProcess: true, rateLimits: false }
/** Сеть у DSH своя: туннель Anthropic в разовый запуск не передаётся (см. runtimes/index.mjs, onceEnv). */
export const directNetwork = true

const NO_BIN = "не найден DeepSeek Harness: поставьте `dsh` в PATH или укажите путь в `agent.bin` конфига проекта"
const DEFAULT_PROFILE = "acp"
/** Профиль разового запуска: приложение headless — у него нет ни ACP-сессии, ни флага модели. */
const DEFAULT_ONCE_PROFILE = "headless"
const KINDS = ["bash", "read", "write", "edit", "search", "other"]
const KIND_OF = { execute: "bash", read: "read", edit: "edit", search: "search", fetch: "other", think: "other", delete: "bash", move: "bash", switch_mode: "other", other: "other" }

/**
 * Вид инструмента для диспетчерской. ACP у DeepSeek часто присылает kind "other" и имя "bash", а команда лежит
 * в rawInput.command — по одному kind тогда не понять, что это bash, и в ленте видно только «bash» без строки.
 * Поэтому вид выводим из имени и полей ввода; явный известный kind сильнее догадки.
 */
export function kindOf(toolCall = {}) {
  const k = String(toolCall.kind || "")
  if (KIND_OF[k] && KIND_OF[k] !== "other") return KIND_OF[k]
  const name = String(toolCall.name || toolCall.title || "").toLowerCase()
  const raw = toolCall.rawInput && typeof toolCall.rawInput === "object" ? toolCall.rawInput : {}
  if (typeof raw.command === "string" && raw.command.trim()) return "bash"
  if (/\b(bash|shell|exec|terminal|command|run|sh)\b/.test(name)) return "bash"
  if (raw.old_string != null || raw.new_string != null || raw.oldText != null || raw.newText != null) return "edit"
  if (raw.file_path != null && raw.content != null) return "write"
  if (typeof raw.pattern === "string" && raw.pattern.trim()) return "search"
  if (raw.file_path != null || raw.path != null) return "read"
  return "other"
}
const PROXY_KEYS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]

const fwd = (p) => String(p).replace(/\\/g, "/")
const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n) + "…" : s }

// ───────────────────────────── бинарник и профиль ─────────────────────────────

/** Как запускать dsh: `agent.bin` из конфига, иначе `dsh` из PATH. */
export const findBin = ({ bin = PROJECT.agent.bin, env = process.env, platform = process.platform } = {}) => findAgentBin("acp", { bin: ownBinName(bin, "acp"), env, platform })

/** Есть ли рантайм на машине (без запуска модели). */
export function probe(o = {}) {
  const b = findBin(o)
  return b ? { ok: true, bin: b.pre.length ? b.pre[0] : b.cmd, why: "" } : { ok: false, bin: "", why: NO_BIN }
}

/** Патч профиля DSH с корнями скиллов диспетчерской: у слота свой DSH_HOME, иначе скиллы не находятся. */
export function skillsPatchFile(env = process.env) {
  const raw = String(env.DSH_SKILLS_DIRS || "").trim()
  const home = env.HOME || os.homedir()
  const dirs = raw ? raw.split(path.delimiter) : [path.join(home, ".claude", "skills"), path.join(home, ".agents", "skills")]
  const found = []
  for (const d of dirs) { const p = String(d || "").trim(); if (p && !found.includes(p)) { try { if (fs.statSync(p).isDirectory()) found.push(p) } catch { /* нет каталога */ } } }
  if (!found.length) return ""
  const file = path.join(DATA, "acp", "skills.yml")
  const yaml = "- id: skill-filesystem\n  config:\n    customSkillDirs:\n" + found.map((d) => "      - " + JSON.stringify(d)).join("\n") + "\n"
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== yaml) fs.writeFileSync(file, yaml, "utf8")
    return file
  } catch { return "" }
}

/** Окружение без прокси Anthropic: туннель нужен Claude, DeepSeek/Polza ходят напрямую. */
export function directEnv(env = {}) {
  const out = { ...env }
  for (const k of PROXY_KEYS) delete out[k]
  return out
}

/** Маршрут роли из конфига (`["polza","deepseek/…"]`, JSON-строкой) → { provider, model }; не маршрут — null. */
export function routeOf(text = "") {
  if (typeof text !== "string" || !text.trim()) return null
  let v
  try {
    v = JSON.parse(text)
  }
  catch {
    return null
  }
  return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "string" && x.trim())
    ? { provider: v[0].trim(), model: v[1].trim() }
    : null
}

/**
 * Патч с маршрутом роли для разового запуска. У приложения headless нет флага модели, поэтому оно берёт умолчание
 * профиля — в dsh-base это `deepseek-official`/`deepseek-flash`, ключа которого у службы обычно нет: ревьюер падал
 * на `MISSING_CREDENTIAL` за 3 с, ещё до чтения кода. Патч ставит ту же модель, что у роли в конфиге проекта
 * (`agent.models.review`); как дойти до провайдера — по-прежнему дело профиля. Пусто — маршрута нет или не записался.
 */
export function onceRoutePatch(model = "", dir = path.join(DATA, "acp")) {
  const r = routeOf(model)
  if (!r) return ""
  const file = path.join(dir, "once.yml")
  const yaml =
    "# Разовый запуск диспетчерской (ревью/ретро): маршрут роли вместо умолчания профиля.\n" +
    "- id: agent-default-model\n  config:\n    provider: " + JSON.stringify(r.provider) + "\n    model: " + JSON.stringify(r.model) + "\n"
  try {
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== yaml) fs.writeFileSync(file, yaml, "utf8")
    return file
  }
  catch {
    return ""
  }
}

// ───────────────────────────── нейтральные события ─────────────────────────────

/** Ввод инструмента ACP → NeutralInput диспетчерской. */
export function neutralInput(raw = {}) {
  const r = raw && typeof raw === "object" ? raw : {}
  return {
    command: r.command || "",
    description: r.description || "",
    path: r.file_path || r.path || r.notebook_path || "",
    pattern: r.pattern || "",
    content: r.content || "",
    old: r.old_string || r.oldText || "",
    neu: r.new_string || r.newText || "",
    text: r.text || "",
    raw,
  }
}

/** Текст из массива блоков ACP. */
export function contentText(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map(contentText).join("")
  if (content && typeof content === "object") {
    if (content.type === "text") return content.text || ""
    if (content.type === "content") return contentText(content.content)
  }
  return ""
}

// ───────────────────────────── история ─────────────────────────────

export const historyRoot = (data = DATA) => path.join(data, "acp-sessions")
const slug = (cwd) => fwd(path.resolve(cwd)).replace(/^\/+/, "").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "root"

function historyWriter(cwd, root = historyRoot()) {
  const dir = path.join(root, slug(cwd))
  let id = ""
  const file = () => (id ? path.join(dir, id + ".jsonl") : "")
  return {
    setId(v) { id = String(v || ""); if (id) fs.mkdirSync(dir, { recursive: true }) },
    write(ev) { if (!id) return; try { fs.appendFileSync(file(), JSON.stringify(ev) + "\n") } catch { /* история не должна ронять ход */ } },
  }
}

/** Последняя сессия рантайма для папки (по времени файла). */
export function latestSession(cwd, root = historyRoot()) {
  const dir = path.join(root, slug(cwd))
  try {
    const list = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => ({ id: f.slice(0, -6), at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at)
    return list[0] || null
  } catch { return null }
}

export async function readHistory(cwd, sessionId, root = historyRoot()) {
  try {
    const text = fs.readFileSync(path.join(root, slug(cwd), sessionId + ".jsonl"), "utf8")
    const out = []
    for (const line of text.split("\n")) {
      if (!line.trim()) continue
      let ev; try { ev = JSON.parse(line) } catch { continue }
      if (ev.type === "user") out.push({ t: "user", text: String(ev.text || "") })
      else if (ev.type === "text") out.push({ t: "assistant", text: String(ev.text || "") })
      else if (ev.type === "tool.start") out.push({ t: "tool", name: ev.name || "", kind: ev.kind || "other", input: ev.input || {} })
    }
    return out
  } catch { return [] }
}

export function readTail(cwd, sessionId, bytes = 3e6, root = historyRoot()) {
  try { return fs.readFileSync(path.join(root, slug(cwd), sessionId + ".jsonl"), "utf8").slice(-bytes) } catch { return "" }
}

/** Последний законченный ответ агента в хвосте записи. */
export function lastAnswer(tail) {
  const lines = String(tail || "").split("\n").filter(Boolean)
  let text = "", at = null, id = null
  for (let i = lines.length - 1; i >= 0; i--) {
    let ev; try { ev = JSON.parse(lines[i]) } catch { continue }
    if (ev.type === "turn.end") { at = ev.at || null; continue }
    if (ev.type === "text" && ev.text) { text = ev.text; id = ev.msgId || null; break }
  }
  return text ? { text, at, id } : null
}

// ───────────────────────────── JSON-RPC поверх stdio ─────────────────────────────

function rpcOver({ proc, onRequest, onNotify }) {
  const pending = new Map()
  let nextId = 1
  const write = (obj) => { try { proc.stdin.write(JSON.stringify(obj) + "\n") } catch { /* процесс уже закрыт */ } }
  const call = (method, params, timeoutMs = 120000) => new Promise((resolve, reject) => {
    const id = nextId++
    const t = timeoutMs ? setTimeout(() => { pending.delete(id); reject(new Error("ACP: " + method + " не ответил за " + timeoutMs + " мс")) }, timeoutMs) : null
    pending.set(id, { resolve: (v) => { if (t) clearTimeout(t); resolve(v) }, reject: (e) => { if (t) clearTimeout(t); reject(e) } })
    write({ jsonrpc: "2.0", id, method, params })
  })
  const notify = (method, params) => write({ jsonrpc: "2.0", method, params })
  const handle = (line) => {
    let m; try { m = JSON.parse(line) } catch { return }
    if (!m || typeof m !== "object") return
    if (m.id != null && (Object.prototype.hasOwnProperty.call(m, "result") || Object.prototype.hasOwnProperty.call(m, "error"))) {
      const p = pending.get(m.id); if (!p) return
      pending.delete(m.id)
      if (m.error) p.reject(new Error("ACP: " + (m.error.message || m.error.code || "ошибка")))
      else p.resolve(m.result)
      return
    }
    if (m.method && m.id != null) {
      Promise.resolve().then(() => (onRequest ? onRequest(m.method, m.params || {}, m.id) : Promise.reject(new Error("метод не поддержан: " + m.method))))
        .then((result) => write({ jsonrpc: "2.0", id: m.id, result: result === undefined ? {} : result }))
        .catch((e) => write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: String((e && e.message) || e) } }))
      return
    }
    if (m.method) { try { onNotify && onNotify(m.method, m.params || {}) } catch { /* событие не должно ронять транспорт */ } }
  }
  const failAll = (err) => { for (const [, p] of pending) p.reject(err); pending.clear() }
  return { call, notify, handle, failAll }
}

// ───────────────────────────── запуск агента ─────────────────────────────

export function start(opts, { spawn, kill = killTree, onEvent }) {
  const bin = opts.bin || findBin()
  if (!bin) throw new Error(NO_BIN)
  const hist = historyWriter(opts.cwd)
  // 02.12: пишем в свою историю КАЖДОЕ событие (текст, инструменты, конец хода), иначе после перезапуска чат агента
  // пуст: readHistory читает именно эту запись. Ошибка записи ход не роняет.
  const emit = (ev) => {
    try { hist.write(ev) } catch { /* история не должна ронять ход */ }
    try { onEvent(ev) } catch (e) { console.error("событие ACP", ev && ev.type, e && e.stack || e) }
  }
  const profile = opts.profile || PROJECT.agent.acpProfile || DEFAULT_PROFILE
  const args = ["--profile", profile]
  const skills = skillsPatchFile()
  if (skills) args.push("--patch", skills)
  const env = childEnv("agent", { runtime: name, extra: opts.env, directNetwork })
  const proc = spawn(bin.cmd, [...bin.pre, ...args], { cwd: opts.cwd, windowsHide: true, env })
  // Свои MCP-серверы диспетчерской в формате ACP (env — массив {name,value}); чужие не передаются.
  const mcp = Object.entries(opts.mcpServers && typeof opts.mcpServers === "object" ? opts.mcpServers : {}).map(([name, v]) => ({
    name,
    command: String(v.command || ""),
    args: Array.isArray(v.args) ? v.args.map(String) : [],
    env: Object.entries(childEnv("agent", { env: {}, extra: v.env })).map(([n, val]) => ({ name: n, value: String(val) })),
  }))
  let sessionId = null, model = opts.model || "", primed = !!opts.resume, busy = false, dead = false, exitSent = false
  let turnAt = 0, turn = null, idleTimer, cancelTimer
  const turnIdleMs = Number.isSafeInteger(opts.turnIdleMs) && opts.turnIdleMs > 0 ? opts.turnIdleMs : 10 * 60e3
  const cancelGraceMs = Number.isSafeInteger(opts.cancelGraceMs) && opts.cancelGraceMs > 0 ? opts.cancelGraceMs : 5000
  const queue = [], perms = new Map(), seenTools = new Set(), texts = new Map()
  let ctxUsed = 0 // session/update usage_update: сколько контекста занято (DSH шлёт used/size)
  const usagePrev = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

  const rpc = rpcOver({
    proc,
    onNotify: (method, params) => { if (method === "session/update") onUpdate(params) },
    onRequest: (method, params, id) => {
      if (method !== "session/request_permission") throw new Error("метод не поддержан: " + method)
      if (!turn || turn.cancelReason || (params.sessionId && params.sessionId !== sessionId))
        return { outcome: { outcome: "cancelled" } }
      const toolCall = params.toolCall || {}, kind = kindOf(toolCall)
      return new Promise((resolve) => {
        const key = String(id)
        perms.set(key, { options: Array.isArray(params.options) ? params.options : [], resolve })
        clearTimeout(idleTimer) // ожидание человека не является зависшим ходом
        emit({ type: "permission", id: key, name: String(toolCall.name || toolCall.title || kind), kind, input: neutralInput(toolCall.rawInput || {}) })
      })
    },
  })

  const dec = new StringDecoder("utf8")
  let buf = ""
  proc.stdout.on("data", (d) => { buf += dec.write(d); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) rpc.handle(line) } })
  proc.stderr.on("data", (d) => { const s = String(d || "").trim(); if (s) emit({ type: "stderr", text: clip(s, 400) }) })
  // Запоздалая запись в stdin уже закрытого процесса на Windows приходит асинхронным EPIPE, а не исключением
  // из write(); без слушателя он становится uncaughtException и роняет сервер (и тест).
  proc.stdin.on("error", () => { /* процесс закрыт: писать больше некуда */ })
  proc.on("error", (e) => emit({ type: "error", message: String((e && e.message) || e) }))
  proc.on("close", (code) => {
    dead = true
    const error = new Error("ACP-процесс закрыт (код " + code + ")")
    if (turn) { turn.noRetry = !turn.cancelReason || turn.noRetry; finish(turn, null, error) }
    rpc.failAll(error)
    if (!exitSent) { exitSent = true; emit({ type: "exit", code: code ?? null }) }
  })

  function onUpdate(params) {
    if (!params || (sessionId && params.sessionId && params.sessionId !== sessionId)) return
    const u = params.update || {}
    if (u.sessionUpdate === "agent_message_chunk") {
      const msgId = u.messageId || "m" + (turnAt || 0)
      if (!texts.has(msgId)) { texts.set(msgId, ""); emit({ type: "text.delta", msgId, text: "" }) }
      const t = u.content && u.content.type === "text" ? u.content.text || "" : contentText(u.content)
      if (t) { armIdle(); texts.set(msgId, texts.get(msgId) + t); emit({ type: "text.delta", msgId, text: t }) }
      return
    }
    if (u.sessionUpdate === "usage_update") {
      // 02.12: DSH отдаёт занятый контекст отдельным обновлением; без него в журнале и в ротации ноль.
      const used = Number(u.used || 0)
      if (used > 0) ctxUsed = used
      return
    }
    if (u.sessionUpdate === "tool_call") {
      if (u.toolCallId && seenTools.has(u.toolCallId)) return
      if (u.toolCallId) seenTools.add(u.toolCallId)
      const kind = kindOf(u)
      armIdle()
      emit({ type: "tool.start", id: u.toolCallId || null, name: String(u.title || u.name || kind), kind, input: neutralInput(u.rawInput || {}) })
      return
    }
    if (u.sessionUpdate === "tool_call_update") {
      const ok = u.status === "completed"
      if (ok || u.status === "failed") {
        seenTools.delete(u.toolCallId)
        armIdle()
        emit({ type: "tool.end", id: u.toolCallId || null, ok, result: clip(contentText(u.content), 700) })
      } else if (u.toolCallId && !seenTools.has(u.toolCallId)) {
        seenTools.add(u.toolCallId)
        armIdle()
        emit({ type: "tool.start", id: u.toolCallId, name: String(u.title || u.name || "tool"), kind: kindOf(u), input: neutralInput(u.rawInput || {}) })
      }
    }
  }

  function usageDelta(u) {
    if (!u) return null
    const cur = { input: u.inputTokens || 0, output: u.outputTokens || 0, cacheRead: u.cachedReadTokens || 0, cacheWrite: u.cachedWriteTokens || 0 }
    const d = {
      in: Math.max(0, cur.input - usagePrev.input),
      out: Math.max(0, cur.output - usagePrev.output),
      cacheRead: Math.max(0, cur.cacheRead - usagePrev.cacheRead),
      cacheWrite: Math.max(0, cur.cacheWrite - usagePrev.cacheWrite),
    }
    usagePrev.input = cur.input; usagePrev.output = cur.output; usagePrev.cacheRead = cur.cacheRead; usagePrev.cacheWrite = cur.cacheWrite
    return { usage: d, ctxTokens: u.totalTokens || 0 }
  }

  function clearPermissions() {
    for (const [id, { resolve }] of perms) {
      resolve({ outcome: { outcome: "cancelled" } })
      emit({ type: "permission.closed", id })
    }
    perms.clear()
  }
  function armIdle() {
    clearTimeout(idleTimer)
    if (!turn || turn.cancelReason || perms.size || dead) return
    idleTimer = setTimeout(() => stopTurn("нет прогресса ACP; состояние действий нужно проверить", true), turnIdleMs)
    idleTimer.unref()
  }
  function stopTurn(reason, noRetry = false) {
    if (!turn || turn.cancelReason) return
    const token = turn
    token.cancelReason = reason
    token.noRetry = noRetry
    clearTimeout(idleTimer)
    clearPermissions()
    rpc.notify("session/cancel", { sessionId })
    cancelTimer = setTimeout(() => {
      if (turn !== token) return
      dead = true
      try { kill(proc) } catch { /* состояние всё равно неопределённо */ }
      finish(token, null, new Error(reason))
      rpc.failAll(new Error(reason))
    }, cancelGraceMs)
    cancelTimer.unref()
  }
  function finish(token, res, err) {
    if (turn !== token) return
    turn = null
    clearTimeout(idleTimer)
    clearTimeout(cancelTimer)
    clearPermissions()
    seenTools.clear()
    const ms = Date.now() - turnAt
    for (const [msgId, text] of texts) if (text) emit({ type: "text", msgId, text })
    texts.clear()
    const stop = (res && res.stopReason) || "end_turn"
    const u = err ? null : usageDelta(res && res.usage)
    const why = token.cancelReason || (err ? "ошибка ACP: " + String(err.message || err) : stop === "end_turn" ? "" : stop)
    const ev = { type: "turn.end", ok: !why && stop === "end_turn", why, ms, cost: null }
    if (token.noRetry) ev.outcomeUncertain = true
    if (u) ev.usage = u.usage
    if (ctxUsed) ev.ctxTokens = ctxUsed
    else if (u && u.ctxTokens) ev.ctxTokens = u.ctxTokens
    emit(ev)
    busy = false
    if (dead || token.noRetry) {
      if (queue.length) emit({ type: "stderr", text: "Сообщения из очереди ACP не отправлены; проверьте результат и отправьте их вручную" })
      queue.length = 0
      return
    }
    const next = queue.shift(); if (next) prompt(next)
  }

  function prompt(text) {
    if (dead) { emit({ type: "error", message: "ACP-процесс закрыт" }); return }
    busy = true; turnAt = Date.now()
    const token = turn = {}
    armIdle()
    const body = !primed && opts.systemPrompt ? String(opts.systemPrompt) + "\n\n" + String(text) : String(text)
    primed = true
    hist.write({ type: "user", text: String(text), at: Date.now() })
    rpc.call("session/prompt", { sessionId, prompt: [{ type: "text", text: body }] }, 0)
      .then((r) => finish(token, r, null), (e) => finish(token, null, e))
  }

  function send(text) { if (!dead && (!readyValue || busy)) { queue.push(String(text)); return } prompt(text) }
  function interrupt() { stopTurn("ход ACP отменён") }
  function setModel(m) {
    model = String(m || "")
    if (!readyValue || !sessionId || !model) return
    rpc.call("session/set_config_option", { sessionId, configId: "model", value: model }, 30000)
      .catch((e) => emit({ type: "stderr", text: "модель ACP: " + String((e && e.message) || e) }))
  }
  function answerPermission(id, { allow = false } = {}) {
    const p = perms.get(String(id)); if (!p) return false
    perms.delete(String(id))
    const pick = (prefix) => (p.options.find((o) => String(o.kind || "").startsWith(prefix)) || {}).optionId || null
    const optionId = allow ? pick("allow") : pick("reject")
    p.resolve(optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } })
    armIdle()
    return true
  }

  let readyValue = false
  ;(async () => {
    try {
      await rpc.call("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "dispatcher-kit", version: "1" },
      }, 60000)
      let opened = null
      // Продолжение сессии: DSH отвечает на session/resume без sessionId (только configOptions) — id берём из запроса.
      // Иначе успешный resume выглядел как «сессия не открылась», процесс оставался жив и держал запись сессии,
      // а следующая попытка получала «already owned by an active write handle»: после перезапуска диспетчерской
      // агент терял контекст (шла новая сессия) или не поднимался вовсе.
      if (opts.resume) {
        try {
          opened = await rpc.call("session/resume", { sessionId: opts.resume, cwd: opts.cwd, mcpServers: mcp }, 60000)
          sessionId = String((opened && opened.sessionId) || "") || String(opts.resume)
        } catch {
          opened = null
          sessionId = null
        }
      }
      if (!sessionId) {
        opened = await rpc.call("session/new", { cwd: opts.cwd, mcpServers: mcp }, 60000)
        sessionId = (opened && opened.sessionId) || null
        primed = false
        if (sessionId && opts.resume) emit({ type: "stderr", text: "Не удалось продолжить ACP: запущена новая сессия" })
      }
      if (!sessionId) throw new Error("ACP: сессия не открылась (нет sessionId)")
      hist.setId(sessionId)
      emit({ type: "session", id: sessionId, model })
      if (model) {
        try { await rpc.call("session/set_config_option", { sessionId, configId: "model", value: model }, 30000) }
        catch (e) { emit({ type: "stderr", text: "модель ACP: " + String((e && e.message) || e) }) }
      }
      readyValue = true
      const first = queue.shift(); if (first) prompt(first)
    } catch (e) {
      emit({ type: "error", message: String((e && e.message) || e) })
      // Процесс после провала рукопожатия снимаем: он мог успеть занять запись сессии, и тогда её уже не продолнить
      // ни этому агенту, ни следующей попытке («already owned by an active write handle»).
      try { kill(proc) } catch { /* уже мёртв */ }
    }
  })()

  return {
    get proc() { return proc },
    send,
    interrupt,
    setModel,
    answerPermission,
    kill() {
      dead = true
      clearTimeout(idleTimer); clearTimeout(cancelTimer); clearPermissions()
      try { rpc.notify("session/cancel", { sessionId }) } catch { /* закрыт */ }
      try { rpc.call("session/close", { sessionId }, 2000).catch(() => {}) } catch { /* закрыт */ }
      try { kill(proc) } catch { /* уже мёртв */ }
    },
  }
}

/**
 * Разовый запуск (ревью/ретро): task в stdin, ответ — последнее сообщение.
 * Профиль — приложение headless (`agent.acpOnceProfile`, иначе `headless`); маршрут роли ставится патчем, скиллы
 * диспетчерской — тем же способом, что у постоянного процесса; прокси снимает onceEnv (directNetwork).
 */
export function onceCommand({ prompt = "", model = "", bin = findBin() } = {}) {
  if (!bin) throw new Error(NO_BIN)
  const args = [...bin.pre, "--profile", PROJECT.agent.acpOnceProfile || DEFAULT_ONCE_PROFILE]
  const skills = skillsPatchFile()
  if (skills) args.push("--patch", skills)
  const route = onceRoutePatch(model)
  if (route) args.push("--patch", route)
  args.push("-")
  return { cmd: bin.cmd, args, env: {}, input: prompt }
}

/** Запреты слота: у ACP их держит политика разрешений диспетчерской, файл не нужен. */
export function writeSlotPolicy() { return "" }
