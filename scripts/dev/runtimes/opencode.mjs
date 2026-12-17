import { childEnv } from "./child-env.mjs"
// runtimes/opencode.mjs — адаптер opencode CLI на `opencode run --format json`: флаги запуска хода, разбор событий JSONL
// в нормализованные (runtimes/index.mjs), очередь сообщений между ходами, прерывание, своя запись истории ходов, разовый
// запуск и запреты слота.
//
// Зачем он в диспетчерской: бесплатные модели самого opencode (opencode/<модель>-free) шлюз отдаёт ТОЛЬКО своему клиенту —
// любой сторонний клиент, включая DSH, получает 429 FreeUsageLimitError. Поэтому «работать бесплатными моделями» можно
// ровно одним способом: пусть ход делает сам opencode, а диспетчерская запускает его как ещё один рантайм.
//
// Как устроено:
//   · ход = процесс. Первый ход — `opencode run --format json [-m модель] [--auto|--agent plan]` (задание в stdin),
//     следующие — с `--session <id>`; id беседы (ses_…) приходит в событиях. Между ходами процесса нет
//     (caps.persistentProcess: false);
//   · сообщения, пришедшие во время хода, копятся и уходят следующим ходом одним заданием;
//   · прерывание — остановка процесса хода (SIGINT, на Windows — снятие дерева процессов); следующий ход идёт через --session;
//   · запросов разрешения нет (caps.permissionHook: false): ход идёт с `--auto` (слот) или `--agent plan` (разовый запуск,
//     только чтение). Песочницы как у Codex у opencode нет — запреты слота держит текст AGENTS.md и сам агент;
//   · сеть у opencode своя (opencode.ai), туннель Anthropic ему не нужен — directNetwork: true;
//   · системной подсказки у `opencode run` нет — подсказка роли идёт началом первого задания новой беседы;
//   · история чата — своя: нормализованные события ходов пишутся в папку данных диспетчерской
//     (<данные>/opencode-sessions/<папка>/<ses_id>.jsonl).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { StringDecoder } from "node:string_decoder"
import { PROJECT } from "../slots.mjs"
import { DATA } from "../dashboard/config.mjs"
import { killTree } from "../dashboard/spawner.mjs"
import { ensureExcluded } from "./git-exclude.mjs"
import { findAgentBin, ownBinName } from "./bin.mjs"

export const name = "opencode"
export const label = "opencode CLI"
export const experimental = true
export const EXPERIMENTAL_NOTE = "рантайм opencode: единственный способ работать в диспетчерской бесплатными моделями opencode (сторонним клиентам шлюз их не отдаёт)"
export const caps = { permissionHook: false, persistentProcess: false, rateLimits: false }

/** Сеть у opencode своя: туннель Anthropic (agent.proxy) в запуск не передаётся — иначе запросы к opencode.ai уйдут в него. */
export const directNetwork = true

const fwd = (p) => String(p).replace(/\\/g, "/")
const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n) + "…" : s }

// ───────────────────────────── бинарник ─────────────────────────────

/**
 * Как запускать opencode: `agent.bin` из конфига (путь или имя в PATH), иначе `opencode` из PATH (runtimes/bin.mjs).
 * Установка из скрипта кладёт его в ~/.opencode/bin — в PATH службы этой папки может не быть, тогда путь задаётся
 * `agent.bin` в конфиге проекта.
 * @returns {{cmd:string, pre:string[]}|null}
 */
export const findBin = ({ bin = PROJECT.agent.bin, env = process.env, platform = process.platform } = {}) => {
  const found = findAgentBin("opencode", { bin: ownBinName(bin, "opencode"), env, platform })
  if (found) return found
  // Установка скриптом кладёт opencode в ~/.opencode/bin, а PATH службы диспетчерской этой папки обычно не знает.
  for (const p of FALLBACK_BINS) if (fs.existsSync(p)) return { cmd: p, pre: [] }
  return null
}

/** Куда opencode ставится сам, если его нет в PATH: скрипт установки — в ~/.opencode/bin. */
const FALLBACK_BINS = [path.join(os.homedir(), ".opencode", "bin", "opencode"), "/usr/local/bin/opencode", "/usr/bin/opencode", "/snap/bin/opencode"]


const NO_BIN = "не найден opencode CLI: поставьте его так, чтобы команда `opencode` была в PATH, или укажите путь в `agent.bin` конфига проекта (обычно ~/.opencode/bin/opencode)"

/** Есть ли рантайм на этой машине. Модель не запускается. */
export function probe(o = {}) {
  const b = findBin(o)
  return b ? { ok: true, bin: b.pre.length ? b.pre[0] : b.cmd, why: "", note: EXPERIMENTAL_NOTE } : { ok: false, bin: "", why: NO_BIN, note: EXPERIMENTAL_NOTE }
}

// ───────────────────────────── флаги ─────────────────────────────

/**
 * Аргументы одного хода. Задание — из stdin (без аргумента-сообщения `opencode run` читает его оттуда).
 * `--auto` — не спрашивать разрешения на инструменты (слот); `--agent plan` — режим только чтения (разовый запуск).
 */
export function argv({ model = "", resume = null, readOnly = false } = {}) {
  const args = ["run", "--format", "json"]
  if (model) args.push("-m", model)
  if (resume) args.push("--session", resume)
  if (readOnly) args.push("--agent", "plan")
  args.push("--auto")
  return args
}

// ───────────────────────────── разбор событий ─────────────────────────────

/** Состояние разбора одного хода. prefix делает id сообщений и инструментов уникальными между ходами и запусками. */
export const newParseState = (prefix = "", model = "") => ({
  prefix,
  model,
  seen: new Set(),
  sessionSeen: false,
  ended: false,
  turnSeen: false,
  usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  ctxTokens: 0,
  why: "",
})

/** Имя инструмента opencode → вид, который понимает диспетчерская (KINDS в runtimes/index.mjs). */
const KIND_OF = {
  read: "read", write: "write", edit: "edit", patch: "edit", multiedit: "edit",
  bash: "bash", shell: "bash",
  grep: "search", glob: "search", list: "search", ls: "search",
  webfetch: "other", websearch: "other", task: "other", todowrite: "other", todoread: "other",
}
export const kindOf = (tool = "") => KIND_OF[String(tool).toLowerCase()] || "other"

/** Ввод инструмента opencode → нейтральный NeutralInput (runtimes/index.mjs). */
export function neutralInput(raw = {}) {
  const r = raw && typeof raw === "object" ? raw : {}
  return {
    command: r.command,
    description: r.description,
    path: r.filePath || r.path || r.file,
    pattern: r.pattern || r.query,
    content: r.content,
    old: r.oldString ?? r.old,
    neu: r.newString ?? r.new,
    offset: r.offset,
    limit: r.limit,
    text: r.prompt || r.url || r.description,
    raw: r,
  }
}

/** Начало инструмента по событию opencode → нормализованное tool.start. */
const toolStart = (part, id) => ({ type: "tool.start", id, name: String(part.tool || "tool"), kind: kindOf(part.tool), input: neutralInput(part.state && part.state.input) })

/** Итог инструмента: состояние completed/error в событии `tool_use`. */
function toolEnd(part, id) {
  const st = part.state || {}
  const out = st.output ?? st.error ?? st.metadata?.output ?? ""
  return { type: "tool.end", id, ok: st.status !== "error" && !st.error, result: clip(typeof out === "string" ? out : JSON.stringify(out), 700) }
}

/**
 * Одна строка JSONL `opencode run --format json` → нормализованные события (0 и больше). Чистая функция над состоянием `st`.
 * `turn.end` здесь не выдаётся: ход кончается вместе с процессом (см. start), а step_finish лишь копит расход.
 * @returns {object[]}
 */
export function parseEvent(m, st = newParseState()) {
  if (!m || typeof m !== "object") return []
  const out = []
  if (m.sessionID && !st.sessionSeen) {
    st.sessionSeen = true
    out.push({ type: "session", id: m.sessionID, model: st.model || "" })
  }
  const part = m.part || {}
  switch (m.type) {
    case "step_start":
      st.turnSeen = true
      return out
    case "text":
      return part.text ? [...out, { type: "text", msgId: st.prefix + (part.messageID || part.id || ""), text: String(part.text) }] : out
    case "reasoning":
      return out
    case "tool_use": {
      const id = st.prefix + (part.id || part.partID || "")
      if (!st.seen.has(id)) { st.seen.add(id); out.push(toolStart(part, id)) }
      const status = (part.state || {}).status
      if (status === "completed" || status === "error") out.push(toolEnd(part, id))
      return out
    }
    case "step_finish": {
      const t = part.tokens || {}, c = t.cache || {}
      st.usage.in += t.input || 0
      st.usage.out += (t.output || 0) + (t.reasoning || 0)
      st.usage.cacheRead += c.read || 0
      st.usage.cacheWrite += c.write || 0
      st.usage.cost += part.cost || 0
      st.ctxTokens = (t.input || 0) + (c.read || 0)
      st.turnSeen = true
      st.why = part.reason === "stop" ? "" : String(part.reason || "")
      return out
    }
    case "error":
      return [...out, { type: "stderr", text: String((m.error && (m.error.message || m.error)) || m.message || "") }]
    default:
      return out
  }
}

/** Байты stdout → объекты JSON построчно; неполная последняя строка остаётся в буфере, буква UTF-8 на стыке не рвётся. */
export function lineSplitter(onLine) {
  const dec = new StringDecoder("utf8"); let buf = ""
  return (chunk) => {
    buf += typeof chunk === "string" ? chunk : dec.write(chunk)
    let i
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      if (!line) continue
      let m; try { m = JSON.parse(line) } catch { continue } // не JSON — служебный вывод CLI
      onLine(m)
    }
  }
}

// ───────────────────────────── история ходов ─────────────────────────────

/** Корень записей истории opencode в папке данных диспетчерской. */
export const historyRoot = (data = DATA) => path.join(data, "opencode-sessions")
const slugOf = (cwd) => path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, "-").toLowerCase()
const histDir = (cwd, root) => path.join(root, slugOf(cwd))
const histFile = (cwd, id, root) => path.join(histDir(cwd, root), String(id).replace(/[^\w.-]/g, "_") + ".jsonl")
const KEEP_EVENTS = new Set(["session", "text", "tool.start", "tool.end", "turn.end"])

/** Запись истории одной беседы. Пока id беседы неизвестен (первый ход), строки копятся в памяти. */
function historyWriter(cwd, root) {
  let id = null, pending = []
  const line = (o) => JSON.stringify({ at: Date.now(), ...o }) + "\n"
  const append = (s) => { try { fs.mkdirSync(histDir(cwd, root), { recursive: true }); fs.appendFileSync(histFile(cwd, id, root), s) } catch { /* история не должна ронять агента */ } }
  return {
    setId(x) { if (!x || x === id) return; id = x; if (pending.length) { append(pending.join("")); pending = [] } },
    write(o) {
      if (o.type !== "user" && !KEEP_EVENTS.has(o.type)) return
      const s = line(o.type === "tool.start" ? { ...o, input: { ...o.input, raw: undefined } } : o)
      if (id) append(s); else pending.push(s)
    },
    drop() { pending = [] },
  }
}

export function latestSession(cwd, root = historyRoot()) {
  if (!cwd) return null
  const dir = histDir(cwd, root)
  try {
    return fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")).map((x) => ({ id: x.slice(0, -6), at: fs.statSync(path.join(dir, x)).mtimeMs })).sort((a, b) => b.at - a.at)[0] || null
  } catch { return null }
}

/** Записи истории → реплики и инструменты (нейтрально). Последние `max`. */
export function parseHistory(text, max = 40) {
  const out = []
  for (const l of String(text || "").split("\n")) {
    if (!l.trim()) continue
    let m; try { m = JSON.parse(l) } catch { continue }
    if (m.type === "user" && m.text) out.push({ t: "user", text: m.text })
    else if (m.type === "text" && m.text) out.push({ t: "assistant", text: m.text })
    else if (m.type === "tool.start") out.push({ t: "tool", name: m.name, kind: m.kind, input: m.input || {} })
  }
  return out.slice(-max)
}

export async function readHistory(cwd, sessionId, root = historyRoot()) {
  if (!cwd || !sessionId) return []
  try { return parseHistory(await fs.promises.readFile(histFile(cwd, sessionId, root), "utf8")) } catch { return [] }
}

export async function readTail(cwd, sessionId, bytes = 3e6, root = historyRoot()) {
  if (!cwd || !sessionId) return ""
  try {
    const fh = await fs.promises.open(histFile(cwd, sessionId, root), "r")
    try { const { size } = await fh.stat(), n = Math.min(size, bytes), b = Buffer.alloc(n); await fh.read(b, 0, n, size - n); return b.toString("utf8") } finally { await fh.close() }
  } catch { return "" }
}

/** Последний законченный ответ: текст агента, после которого не было ни инструмента, ни нового сообщения человека. */
export function lastAnswer(jsonl) {
  const lines = String(jsonl || "").split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i].trim(); if (!s) continue
    let m; try { m = JSON.parse(s) } catch { continue }
    if (m.type === "user" || m.type === "tool.start" || m.type === "tool.end") return null
    if (m.type === "text" && m.text) return { text: m.text, at: m.at || 0, id: m.msgId || "" }
  }
  return null
}

// ───────────────────────────── агент: ходы-процессы ─────────────────────────────

/** Сколько ждать выхода после SIGINT, прежде чем снять дерево процессов. */
export const INTERRUPT_GRACE_MS = 5000

/**
 * «Агент» opencode: ручка над последовательностью ходов-процессов. opts — см. runtimes/index.mjs (start) и argv();
 * дополнительно: readOnly, histRoot, bin. deps.spawn — запуск процесса, deps.kill — снятие дерева.
 * Кроме событий контракта шлёт `{ type: "turn.start", queued }`, когда сам начинает ход из очереди.
 * @returns {{proc, send(text), interrupt(), setModel(model), answerPermission(), kill(), queued():number}}
 */
export function start(opts, { spawn, kill = killTree, onEvent, platform = process.platform }) {
  const bin = opts.bin || findBin(); if (!bin) throw new Error(NO_BIN)
  const readOnly = !!opts.readOnly
  const hid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  let sessionId = opts.resume || null, model = opts.model || "", primed = !!opts.resume
  let cur = null, queue = [], dead = false, turnN = 0, exitSent = false
  let hist = historyWriter(opts.cwd, opts.histRoot || historyRoot())
  if (sessionId) hist.setId(sessionId)

  const emit = (ev) => { try { onEvent(ev) } catch (e) { console.error("событие агента", ev && ev.type, e && e.stack || e) } }
  const sendExit = (code) => { if (exitSent) return; exitSent = true; emit({ type: "exit", code }) }

  function runTurn(text, { retried = false } = {}) {
    const n = ++turnN, t0 = Date.now(), st = newParseState(hid + "." + n + ":", model), wasResume = !!sessionId
    const prompt = !primed && opts.systemPrompt ? opts.systemPrompt + "\n\n" + text : text
    primed = true
    const args = argv({ model, resume: sessionId, readOnly })
    hist.write({ type: "user", text })
    let proc
    const env = childEnv("agent", { runtime: name, extra: opts.env, directNetwork })
    try { proc = spawn(bin.cmd, [...bin.pre, ...args], { cwd: opts.cwd, windowsHide: true, env }) } catch (e) { fail(e); return }
    const turn = { proc, interrupted: false, grace: null, done: false }
    cur = turn

    const onEv = (ev) => {
      if (ev.type === "session") { sessionId = ev.id; hist.setId(ev.id) }
      hist.write(ev); emit(ev)
    }
    proc.stdout.on("data", lineSplitter((m) => { for (const ev of parseEvent(m, st)) onEv(ev) }))
    proc.stderr.on("data", (d) => { const s = String(d).trim(); if (s) emit({ type: "stderr", text: s }) })
    if (proc.stdin) { proc.stdin.on("error", () => { /* процесс закрылся раньше записи */ }); proc.stdin.end(prompt) }
    const finish = (code, err) => {
      if (turn.done) return; turn.done = true
      clearTimeout(turn.grace); if (cur === turn) cur = null
      // Продолжение не удалось (процесс ушёл, не начав ход) — один раз начать новую беседу с тем же заданием.
      if (wasResume && !retried && !err && !turn.interrupted && !dead && !st.turnSeen && !st.sessionSeen && code !== 0) {
        emit({ type: "stderr", text: `продолжить беседу ${String(sessionId).slice(0, 8)} не удалось (код ${code}) — начата новая` })
        sessionId = null; primed = false; hist.drop(); hist = historyWriter(opts.cwd, opts.histRoot || historyRoot())
        runTurn(text, { retried: true }); return
      }
      const ok = !turn.interrupted && !err && code === 0 && st.turnSeen
      onEv({
        type: "turn.end",
        ok,
        why: ok ? st.why : turn.interrupted ? "прерван" : err ? "не запустился: " + err.message : st.turnSeen ? "opencode завершился с кодом " + code : `opencode завершился с кодом ${code}`,
        ms: Date.now() - t0,
        cost: st.usage.cost,
        usage: { in: st.usage.in, out: st.usage.out, cacheRead: st.usage.cacheRead, cacheWrite: st.usage.cacheWrite },
        ctxTokens: st.ctxTokens,
      })
      if (err) { dead = true; emit({ type: "error", message: err.message }); return }
      if (dead) { sendExit(code); return }
      if (queue.length && !turn.interrupted) { const q = queue.splice(0); emit({ type: "turn.start", queued: q.length }); runTurn(q.join("\n\n")) }
    }
    proc.on("error", (e) => finish(null, e))
    proc.on("close", (code) => finish(code, null))
  }

  function fail(e) {
    dead = true
    emit({
      type: "turn.end",
      ok: false,
      why: "не запустился: " + e.message,
      ms: 0,
      cost: 0,
      usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
      ctxTokens: 0,
    })
    emit({ type: "error", message: e.message })
  }

  function stopTurn(t, hard) {
    if (!t || t.done) return
    t.interrupted = true
    if (hard || platform === "win32") { try { kill(t.proc) } catch { /* уже закончился */ } return }
    try { t.proc.kill("SIGINT") } catch { /* уже закончился */ }
    if (!t.grace) { t.grace = setTimeout(() => { if (!t.done) try { kill(t.proc) } catch { /* уже закончился */ } }, INTERRUPT_GRACE_MS); if (t.grace.unref) t.grace.unref() }
  }

  return {
    get proc() { return cur ? cur.proc : null },
    /** Сообщение агенту: свободен — новый ход; занят — в очередь. Отложенное прерыванием уходит вместе со следующим. */
    send(text) {
      if (dead) throw new Error("агент opencode остановлен")
      if (cur) { queue.push(String(text)); return }
      const q = queue.splice(0); runTurn([...q, String(text)].join("\n\n"))
    },
    /** Прервать ход: процесс останавливается, накопленные сообщения ждут следующего send. */
    interrupt() { stopTurn(cur, false) },
    setModel(m) { model = m || "" },
    answerPermission() { /* у opencode в разовом запуске нет карточек разрешения: ход идёт с --auto или --agent plan */ },
    kill() {
      dead = true; queue = []
      if (cur) stopTurn(cur, true); else setImmediate(() => sendExit(0))
    },
    queued: () => queue.length,
  }
}

// ───────────────────────────── разовый запуск ─────────────────────────────

/**
 * Команда разового запуска (ревью, ретро): `opencode run --format json --agent plan --auto`, задание — в stdin.
 * readOnly=true даёт режим планирования (без правок); addDirs и maxTurns у opencode не выражаются — рабочий каталог
 * задаёт cwd процесса, а предел ходов держит сам агент.
 */
export function onceCommand({ prompt = "", model = "", readOnly = true, bin = null } = {}) {
  const b = bin || findBin(); if (!b) throw new Error(NO_BIN)
  return { cmd: b.cmd, args: [...b.pre, ...argv({ model, readOnly })], env: {}, input: prompt }
}

/** Ответ разового запуска — текст последнего сообщения агента в выводе JSONL. */
export function onceText(stdout) {
  let text = ""
  lineSplitter((m) => { if (m.type === "text" && m.part && m.part.text) text = String(m.part.text) })(String(stdout || "") + "\n")
  return text
}

// ───────────────────────────── запреты слота ─────────────────────────────

/** Файл инструкций слота: opencode читает AGENTS.md папки проекта. */
export const POLICY_FILE = "AGENTS.md"
const MARK = "<!-- dispatcher: slot-policy -->"

const cmdLine = (c) => c.startsWith("=") ? "ровно `" + c.slice(1) + "`" : "`" + c + "` и всё, что так начинается"

/** Текст правил слота для агента. Машина у opencode не держит ничего: и запреты, и запись вне слота держат эти слова. */
export function policyText({ deny = PROJECT.deny, editDeny = [], allowEdit = [] } = {}) {
  const allowed = new Set(allowEdit.map(fwd))
  const edit = [...new Set([...(deny.edit || []), ...editDeny].map(fwd))].filter((p) => !allowed.has(p))
  const list = (xs, f = (x) => "`" + x + "`") => xs.map((x) => "- " + f(x)).join("\n")
  const parts = [
    MARK,
    "# Правила слота (диспетчерская)",
    "",
    "Файл создан диспетчерской для этой рабочей копии и перезаписывается при подготовке слота; в git он не попадает.",
    "",
    "У opencode нет песочницы: машина НЕ проверяет ничего из перечисленного ниже — соблюдай сам. Если задача требует запретного, остановись и спроси человека.",
  ]
  if ((deny.commands || []).length) parts.push("", "## Нельзя запускать", list(deny.commands, cmdLine))
  if ((deny.ask || []).length) parts.push("", "## Только по слову человека", list(deny.ask, cmdLine))
  if (edit.length) parts.push("", "## Нельзя править (шаблоны путей как в .gitignore)", list(edit))
  if ((deny.read || []).length) parts.push("", "## Нельзя читать", list(deny.read))
  return parts.join("\n") + "\n"
}

const gitOut = (dir, args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim()

/** Файл в индексе git этой папки? */
const tracked = (dir, rel) => { try { gitOut(dir, ["ls-files", "--error-unmatch", "--", rel]); return true } catch { return false } }

export { ensureExcluded }

/**
 * Запреты слота для opencode: AGENTS.md в корне папки слота (правила слота + AGENTS.md проекта, если он был) и строка о
 * нём в info/exclude. AGENTS.md, который проект сам держит в git, не трогается — иначе правила слота остаются только
 * словами в задании.
 * @returns {{file:string, deny:number, merged:boolean, excluded:boolean}|null} null — AGENTS.md есть в git проекта
 */
export function writeSlotPolicy(dir, policy = {}) {
  const file = path.join(dir, POLICY_FILE)
  if (tracked(dir, POLICY_FILE)) return null
  let base = ""
  try { base = fs.readFileSync(file, "utf8").trim() } catch { /* у проекта нет AGENTS.md */ }
  if (base.includes(MARK)) base = "" // наш же прошлый файл — не копировать его в себя
  const p = { deny: PROJECT.deny, editDeny: [], allowEdit: [], ...policy }
  const text = policyText(p) + (base ? "\n---\n\n# Правила проекта (копия AGENTS.md на момент подготовки слота)\n\n" + base + "\n" : "")
  const excluded = ensureExcluded(dir, "/" + POLICY_FILE)
  fs.writeFileSync(file, text)
  const d = p.deny || {}
  return { file: fwd(file), deny: (d.commands || []).length + (d.ask || []).length + (d.read || []).length + (d.edit || []).length + p.editDeny.length, merged: !!base, excluded }
}
