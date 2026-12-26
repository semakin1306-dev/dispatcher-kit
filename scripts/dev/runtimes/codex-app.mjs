import { childEnv } from "./child-env.mjs"
import { factory } from "../factory.mjs"
import { codexEnv, feature } from "../runtime-guards.mjs"
// Codex App Server по stdio. Один процесс на беседу, короткий отдельный запрос для шапки.
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { randomUUID } from "node:crypto"

function connect(bin, opts, launch, notify, closed) {
  const env = codexEnv(childEnv("agent", { runtime: "codex", extra: opts.env }))
  const proc = launch(bin.cmd, [...bin.pre, "app-server"], { cwd: opts.cwd, env, windowsHide: true })
  const pending = new Map()
  let seq = 0, done = false
  const write = m => proc.stdin.write(JSON.stringify(m) + "\n")
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    if (done) return reject(new Error("Codex остановлен"))
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error("Нет ответа Codex на " + method))
    }, 30000)
    pending.set(id, m => {
      clearTimeout(timer)
      if (m.error) reject(new Error(m.error.message))
      else resolve(m.result)
    })
    write({ id, method, params })
  })
  const finish = (code, error) => {
    if (done) return
    done = true
    for (const fn of pending.values()) fn({ error: { message: error || "Codex остановлен" } })
    pending.clear()
    closed(code, error)
  }
  proc.on("error", e => finish(null, e.message))
  proc.on("close", code => finish(code))
  proc.stdin.on("error", () => proc.kill())
  proc.stderr.resume()
  createInterface({ input: proc.stdout }).on("line", line => {
    let m
    try { m = JSON.parse(line) } catch { return }
    if (m.method) notify(m)
    else { pending.get(m.id)?.(m); pending.delete(m.id) }
  })
  const ready = request("initialize", { clientInfo: { name: "dispatcher_kit", version: "1.0" } }).then(() => write({ method: "initialized", params: {} }))
  return { proc, ready, request, write }
}

let quota, fetching = false, next = 0
export function windowsOf(snapshot) {
  return [snapshot?.primary, snapshot?.secondary].filter(w => Number.isFinite(w?.usedPercent)).map(w => ({
    left: Math.max(0, Math.min(100, 100 - w.usedPercent)), minutes: w.windowDurationMins, reset: w.resetsAt ? w.resetsAt * 1000 : null,
  }))
}
function update(snapshot) {
  const windows = windowsOf(snapshot)
  if (!windows.length) return
  quota = { windows, at: Date.now() }
  next = quota.at + 120000
}

// /api/state не ждёт сети. После сбоя старые показатели помечаются устаревшими.
export function quotaState(bin, env) {
  const now = Date.now()
  if (bin && !fetching && now >= next) {
    fetching = true
    next = now + 60000
    void (async () => {
      const rpc = connect(bin, { env }, spawn, () => {}, () => {})
      const timeout = setTimeout(() => rpc.proc.kill(), 15000)
      try {
        await rpc.ready
        const r = await rpc.request("account/rateLimits/read")
        if (!quota || quota.at <= now) update(r.rateLimits)
      } finally { clearTimeout(timeout); rpc.proc.kill() }
    })().catch(() => {}).finally(() => { fetching = false })
  }
  if (!quota) return { loading: fetching }
  return { ...quota, stale: now - quota.at > 180000 || quota.windows.some(w => w.reset && w.reset <= now) }
}

// Для резерва требуем два согласованных события и полную историю ровно этого хода.
// Нулевые счётчики сами по себе ничего не доказывают. Сетевой обрыв не является отказом.
function refusalCode(error) {
  const info = error?.codexErrorInfo
  if (["rateLimitExceeded","usageLimitExceeded","modelNotFound","flexUnavailable"].includes(info)) return info
  if (info?.responseTooManyFailedAttempts?.httpStatusCode === 429) return "http429"
  return ""
}

function confirmedRefusal(turn, t) {
  const user = turn?.items?.[0]
  return !t.cancel && !t.acted && !t.tokens && turn?.id === t.id && turn.status === "failed" &&
    turn.itemsView === "full" && turn.items?.length === 1 && user.type === "userMessage" && user.id === t.user &&
    user.content?.length === 1 && user.content[0]?.type === "text" && user.content[0].text === t.prompt &&
    !!t.refusal && refusalCode(turn.error) === t.refusal
}

export function startApp(opts, { spawn, kill, onEvent }, bin, history) {
  let baseline = opts.resume ? opts.usageTotal : null
  let model = opts.model, resultModel, thread, active, dead = false, stopped = false
  const queue = [], permissions = new Map(), prefix = randomUUID() + ":"
  const emit = e => {
    history.write(e)
    try { onEvent(e) } catch (err) { console.error("Событие Codex", e.type, err.message) }
  }
  function end(ok, why = "", refused = false) {
    if (!active) return
    const t = active
    active = null
    for (const id of permissions.keys()) emit({ type: "permission.closed", id })
    permissions.clear()
    const u = t.usage, last = t.tokens?.last || {}
    const usage = { in: u.inputTokens || 0, out: u.outputTokens || 0, cacheRead: u.cachedInputTokens || 0, cacheWrite: u.cacheWriteInputTokens || 0 }
    emit({ type: "turn.end", ok, why, ...(refused ? {refusedBeforeStart:true} : {}), ms: Date.now() - t.at,
      ...(t.tokens?.total ? {usageTotal:t.tokens.total} : {}),
      usage:t.tokens || refused ? usage : null, cost: 0, ctxTokens: last.totalTokens || 0 })
    if (queue.length && !active && !t.cancel && !dead && !stopped) {
      emit({ type: "turn.start", queued: queue.length })
      send(queue.splice(0).join("\n\n"))
    }
  }
  function fail(err) {
    if (dead || stopped) return
    stopped = true
    end(false, err.message)
    emit({ type: "error", message: err.message })
    kill(rpc.proc)
  }
  function approval(m, p) {
    const id = prefix + m.id
    const cmd = m.method === "item/commandExecution/requestApproval"
    const file = m.method === "item/fileChange/requestApproval"
    if (!cmd && !file && m.method !== "item/permissions/requestApproval") {
      rpc.write({ id: m.id, error: { code: -32601, message: "Запрос не поддерживается" } })
      return
    }
    permissions.set(id, m)
    const paths = file ? active?.paths.get(p.itemId) : undefined
    // Проверяем пакет целиком. Запрос на весь каталог остаётся ручным.
    const path = p.grantRoot || (paths?.length === 1 ? paths[0] : undefined)
    const files = paths?.length > 1 ? paths : undefined
    const name = cmd ? "Команда Codex" : file ? "Изменение файлов Codex" : "Дополнительные права Codex"
    const input = { files, command: policyCommand(p, opts.cwd), commandActions:p.commandActions, description: p.reason, path,
      text: JSON.stringify({ files, command: p.command, reason: p.reason, path, permissions: p.permissions, network: p.networkApprovalContext }) }
    // Предложение запомнить префикс не принимаем. Ответ accept ниже действует только на одну команду.
    if (cmd && opts.readOnly && opts.sandbox === "read-only") {
      input.localReadCandidate = p.kind === "command" && !!p.cwd && p.cwd === opts.cwd &&
        !p.networkApprovalContext && !p.proposedNetworkPolicyAmendments?.length && !p.permissions && !p.additionalPermissions && !p.grantRoot
    }
    const auto = opts.sandbox === "workspace-write"
    const kind = auto && cmd && p.command && (!p.cwd || p.cwd === opts.cwd) && !p.networkApprovalContext ? "bash" : auto && file && (path || files) && !p.grantRoot ? "edit" : "other"
    emit({ type: "permission", id, name, kind, input, manual: kind === "other" })
  }
  async function available(nextModel, cancelled) {
    let cursor
    for (let page = 0; page < 10; page++) {
      const r = await rpc.request("model/list",{limit:100,includeHidden:false,...(cursor ? {cursor} : {})})
      if (cancelled()) throw Error("Состояние Codex изменилось")
      if (r.data.some(x => !x.hidden && x.model === nextModel)) return
      cursor = r.nextCursor
      if (!cursor) break
    }
    throw Error("Резервная модель не найдена в каталоге Codex")
  }

  // Повторяем только подтверждённый отказ до первого действия в той же сессии.
  async function reserveTurn(t) {
    const next = opts.verifiedFallback
    if (!next || next === model || t.plan || t.reserved || !opts.canReserve?.()) return false
    const cancelled = () => {
      const q = quotaState(null)
      return dead || stopped || active !== t || t.cancel || t.acted || !!queue.length ||
        !opts.canReserve?.() || (!q?.stale && q?.windows?.some(w => w.left <= 0))
    }
    if (cancelled()) return false
    await available(next, cancelled)
    if (cancelled()) return false
    model = next
    active = null
    send(t.prompt, {reserved:true})
    opts.onReserve?.(next)
    return true
  }

  function notify(m) {
    const p = m.params || {}, item = p.item
    if (m.id != null) {
      if (active) active.acted = true
      return approval(m, p)
    }
    if (m.method === "account/rateLimits/updated") {
      update(p.rateLimits)
      for (const w of windowsOf(p.rateLimits)) emit({ type: "limits", limit: String(w.minutes), util: (100 - w.left) / 100, resetsAt: w.reset, status: w.left ? "allowed" : "limited" })
      return
    }
    if (m.method === "serverRequest/resolved" && permissions.delete(prefix + p.requestId)) emit({ type: "permission.closed", id: prefix + p.requestId })
    // При resume сервер может повторить последний счётчик ещё до начала нового хода.
    if (m.method === "thread/tokenUsage/updated" && p.tokenUsage?.total && (!active || !active.submitted)) {
      if (p.threadId && p.threadId === (thread || opts.resume)) baseline = p.tokenUsage.total
      return
    }
    if (!active || (p.threadId && p.threadId !== thread)) return
    const tid = p.turnId || p.turn?.id
    if (tid && active.id && tid !== active.id) return
    if (feature("routes") && m.method === "model/rerouted") {
      active.rerouted = true
      emit({type:"stderr",text:"Codex изменил маршрут модели, проверьте результат вручную"})
    }
    if (m.method === "turn/started" && tid) active.id = tid
    if (opts.guardAttempts) {
      if (m.method === "error") {
        if (!active.refusal && p.willRetry === false && tid && tid === active.id && p.threadId === thread && refusalCode(p.error)) active.refusal = refusalCode(p.error)
        else active.acted = true
      }
      if (m.method === "model/rerouted" || m.method === "thread/tokenUsage/updated") active.acted = true
      if (m.method.startsWith("item/")) {
        if (p.threadId !== thread || tid !== active.id || item?.type !== "userMessage" || !item.id || (active.user && active.user !== item.id)) active.acted = true
        else active.user = item.id
      }
    }
    if (m.method === "thread/tokenUsage/updated" && p.tokenUsage?.last) {
      // Повторная доставка прежней суммы не оплачивает ход и не служит доказательством отказа.
      const { last, total } = p.tokenUsage
      const keys = ["inputTokens","outputTokens","cachedInputTokens","cacheWriteInputTokens"]
      const previous = active.tokens?.total || baseline
      const comparable = previous && total && keys.every(k => (total[k] ?? 0) >= (previous[k] ?? 0))
      if (comparable && keys.every(k => (total[k] ?? 0) === (previous[k] ?? 0))) return
      for (const key of keys) {
        const delta = comparable ? (total[key] ?? 0) - (previous[key] ?? 0) : last[key] || 0
        active.usage[key] = (active.usage[key] || 0) + delta
      }
      baseline = total
      active.tokens = p.tokenUsage
      if (opts.monitorBudget && !active.cancel) {
        const u = active.usage
        emit({type:"budget.usage",usage:{in:u.inputTokens,out:u.outputTokens,cacheRead:u.cachedInputTokens,cacheWrite:u.cacheWriteInputTokens}})
      }
    }
    if (m.method === "turn/completed") {
      const t = active
      if (t.verifying) return
      if (t.rerouted) return end(false,"Codex изменил маршрут во время хода")
      if (opts.guardAttempts && (!thread || p.threadId !== thread || !tid || t.ack !== tid)) {
        end(false,"Codex не подтвердил идентификатор хода")
        return
      }
      if (opts.guardAttempts && t.user && !t.acted && !t.cancel && t.refusal && p.turn.status === "failed" &&
          !queue.length && refusalCode(p.turn.error) === t.refusal && p.turn.items?.every(x => x.type === "userMessage")) {
        t.verifying = true
        rpc.request("thread/turns/list",{threadId:thread,limit:1,itemsView:"full"}).then(async r => {
          if (active !== t) return
          const verified = !stopped && !dead && !queue.length && confirmedRefusal(r?.data?.[0],t)
          if (verified && opts.verifiedFallback) {
            try { if (await reserveTurn(t)) return }
            catch (e) { if (active === t) return end(false,t.cancel ? "cancelled" : e.message,verified) }
          }
          if (active === t) end(false,t.cancel ? "cancelled" : p.turn.error.message,verified)
        }).catch(() => { if (active === t) end(false,"Не удалось сверить историю хода Codex") })
        return
      }
      const ok = p.turn.status === "completed"
      end(ok, ok ? "" : p.turn.error?.message || (p.turn.status === "interrupted" ? "cancelled" : p.turn.status))
      return
    }
    const id = prefix + (item?.id || p.itemId)
    if (m.method === "item/agentMessage/delta") {
      if (!active.live.has(id)) { active.live.add(id); emit({ type: "text.delta", msgId: id, text: "" }) }
      emit({ type: "text.delta", msgId: id, text: p.delta })
    }
    const start = m.method === "item/started"
    if (!item || (!start && m.method !== "item/completed")) return
    if (item.type === "agentMessage") {
      if (!start) emit({ type: "text", msgId: id, text: item.text })
      return
    }
    const kind = { commandExecution: "bash", fileChange: "edit", mcpToolCall: "other", webSearch: "search", dynamicToolCall: "other" }[item.type]
    if (!kind) return
    const path = item.changes?.map(c => c.path).join(", ")
    if (item.changes?.length) active.paths.set(item.id, item.changes.flatMap(c => [c.path, ...(c.kind?.move_path || c.kind?.movePath ? [c.kind.move_path || c.kind.movePath] : [])]))
    if (start) emit({ type: "tool.start", id, name: item.tool || item.type, kind, input: { command: item.command,
      commandActions:item.commandActions, path, pattern: item.query, text: item.tool } })
    else {
      const read = item.type === "mcpToolCall" && item.server === "review_snapshot" && item.tool === "read_snapshot"
      let file = read && item.arguments?.file
      if (read && typeof item.arguments==="string") {
        try { file=JSON.parse(item.arguments)?.file } catch { /* Нет подтверждения пути */ }
      }
      const success = !["failed", "declined"].includes(item.status) && !item.exitCode &&
        (!read || (item.status==="completed" && !!item.result && !item.error && !item.result.isError && !item.result.is_error))
      emit({ type: "tool.end", id, ok: success, result: (item.aggregatedOutput || item.error?.message || "").slice(0, 1500),
        ...(typeof file==="string" && /^(case\.json|slot-\d+\/[\w./-]+)$/.test(file) ? {snapshotRead:file.slice(0,300)} : {}) })
    }
  }
  const rpc = connect(bin, opts, spawn, notify, (code, error) => {
    dead = true
    end(false, stopped ? "cancelled" : error || "Codex остановлен")
    if (error) emit({ type: "error", message: error })
    emit({ type: "exit", code })
  })
  const ready = rpc.ready.then(async () => {
    if (dead || stopped) return
    const args = { cwd: opts.cwd, developerInstructions: opts.systemPrompt || null, model: model || null, approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: opts.sandbox,
      config: {
        ...(opts.readTokens ? {tool_output_token_limit:opts.readTokens} : {}),
        ...(opts.mcpServers ? { mcp_servers: opts.mcpServers } : {}),
        "sandbox_workspace_write.network_access": opts.network,
        "sandbox_workspace_write.writable_roots": opts.addDirs || [],
      } }
    let result
    if (opts.resume) {
      try {
        for (let attempt = 0; !stopped && !dead; attempt++) {
          try { result = await rpc.request("thread/resume", { ...args, threadId: opts.resume, excludeTurns: true }); break }
          catch (err) {
            if (!/active writer/i.test(err.message) || attempt >= 6) throw err
            await new Promise(resolve => setTimeout(resolve, 350 * (attempt + 1)))
          }
        }
      }
      catch (err) {
        if (!/not found|no rollout|invalid thread|invalid.*uuid|invalid.*id/i.test(err.message)) throw err
        emit({ type: "stderr", text: "Прежняя беседа недоступна, начинаю новую" })
      }
    }
    if (dead || stopped) return
    const replaced = Boolean(opts.resume && !result)
    if (!result) result = await rpc.request("thread/start", args)
    if (!result?.thread?.id) throw Error("Codex не подтвердил идентификатор беседы")
    if (feature("routes") && model && result.model && result.model !== model)
      throw Error("Codex вернул другую модель "+result.model+" вместо "+model)
    resultModel = result.model
    thread = result.thread.id
    if (replaced || thread !== opts.resume) baseline = null
    if (!model) model = result.model
    history.setId(thread)
    emit({ type: "session", id: thread, model: result.model || model, ...(replaced ? { replaced: true } : {}) })
  }).catch(fail)
  function interrupt(t) {
    if (!t || t.cancel) return
    t.cancel = true
    if (t.id) t.interruptSent = rpc.request("turn/interrupt", { threadId: thread, turnId: t.id }).catch(err => { if (active === t) fail(err) })
  }
  let restoreSandbox = false
  function send(text, { plan = false, reserved = false } = {}) {
    if (plan && (active || queue.length)) throw new Error("для плана коммита нужен свободный агент")
    if (dead || stopped) throw new Error("Codex остановлен")
    if (active) { queue.push(text); return }
    const prompt = [...queue.splice(0), text].join("\n\n")
    const t = active = { at: Date.now(), usage: {}, live: new Set(), paths: new Map(), model, prompt, plan, reserved }
    if (!reserved) history.write({ type: "user", text: prompt })
    ready.then(async () => {
      if (dead || stopped || active !== t) return
      if (t.cancel) return end(false, "cancelled")
      if (factory("routing")) {
        const q = quotaState(null)
        if (!q.stale && q.windows?.some(w => w.left <= 0)) throw Error("Квота Codex исчерпана")
        if (t.model && t.model !== resultModel) {
          let cursor, found = false
          for (let i=0;i<20;i++) {
            const row = await rpc.request("model/list",{limit:100,includeHidden:false,...(cursor ? {cursor} : {})})
            if (row.data.some(m => !m.hidden && m.model === t.model)) { found = true; break }
            cursor = row.nextCursor
            if (!cursor) break
          }
          if (!found) throw Error("Нет выбранной модели в каталоге Codex")
          resultModel = t.model
        }
        if (dead || stopped || active !== t || t.cancel) return end(false,"cancelled")
      }
      const policy = plan ? { type: "readOnly", networkAccess: false } :
        opts.sandbox === "workspace-write" ? { type: "workspaceWrite", writableRoots: opts.addDirs || [], networkAccess: !!opts.network } :
          { type: opts.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" }
      const override = plan || restoreSandbox ? { sandboxPolicy: policy } : {}
      restoreSandbox = plan
      t.submitted = true
      const r = await rpc.request("turn/start", { ...override, threadId: thread, model: t.model || null, input: [{ type: "text", text: prompt, text_elements: [] }] })
      if (active !== t) return
      if (!t.interruptSent && t.cancel) await rpc.request("turn/interrupt", { threadId: thread, turnId: r.turn.id })
      if (t.id && t.id !== r.turn.id) throw Error("Неверный ID хода Codex")
      t.id = t.ack = r.turn.id
    }).catch(fail)
  }
  return {
    // Подготовка беседы без turn/start. Ошибка инициализации не означает доставку сообщения.
    async sessionReady() {
      await ready
      if (!thread || stopped || dead) throw Error("Беседа Codex не открылась")
      return thread
    },
    proc: rpc.proc, send, queued: () => queue.length, setModel(m) { model = m }, interrupt() { interrupt(active) },
    // В App Server модель передаётся непосредственно в turn/start. Сначала проверяем каталог текущего провайдера.
    async confirmModel(nextModel, cancelled = () => false) {
      await ready
      if (!nextModel || nextModel === model || active || queue.length || dead || stopped) throw Error("Смена модели Codex недоступна")
      const before = model
      const changed = () => cancelled() || dead || stopped || active || queue.length || before !== model
      await available(nextModel, changed)
      if (changed()) throw Error("Состояние Codex изменилось")
      model = nextModel
    },
    kill() {
      if (stopped || dead) return
      stopped = true
      queue.length = 0
      const close = () => { if (!dead) rpc.proc.stdin.end() }
      if (thread && !active) rpc.request("thread/unsubscribe", { threadId: thread }).then(close, close)
      else close()
      setTimeout(() => { if (!dead) kill(rpc.proc) }, 3000).unref()
    },
    answerPermission(id, { allow }) {
      const m = permissions.get(id)
      if (!m) return
      permissions.delete(id)
      const result = m.method === "item/permissions/requestApproval" ? { permissions: allow ? m.params.permissions : {}, scope: "turn" } : { decision: allow ? "accept" : "decline" }
      rpc.write({ id: m.id, result })
    },
  }
}

// Codex показывает запуск через оболочку. Раскрываем только буквальное сообщение
// коммита в своей папке. Само разрешение по-прежнему проверяет agent-policy.
export function policyCommand({ command, cwd }, root) {
  if (!root || cwd !== root || !command) return command
  const m = command.match(/^\/(?:usr\/)?bin\/(?:bash|sh) -lc (['"])(git commit(?: -m (?:'[^']*'|"[^"]*"))+)\1$/)
  if (!m || m[2].includes(m[1]) || /[$`\\]/.test(m[2])) return command
  return m[2]
}

// Не создаём беседу и не отправляем текст модели. Неизвестная квота и нулевой остаток различаются.
export async function inspectProvider(bin,env,launch=spawn) {
  if (!bin) throw Error("Не найден Codex CLI")
  const rpc = connect(bin,{env},launch,()=>{},()=>{})
  const timer = setTimeout(() => rpc.proc.kill(),15000)
  try {
    await rpc.ready
    const models = []
    let cursor
    for (let i=0;i<20;i++) {
      const r = await rpc.request("model/list",{limit:100,includeHidden:false,...(cursor ? {cursor} : {})})
      for (const x of r.data) if (!x.hidden && typeof x.model === "string" && x.model) models.push(x.model)
      cursor = r.nextCursor
      if (!cursor) break
    }
    if (cursor || !models.length) throw Error("Неполный каталог моделей Codex")
    const limits = await rpc.request("account/rateLimits/read").catch(() => null)
    const windows = windowsOf(limits?.rateLimits)
    if (windows.length) update(limits.rateLimits)
    return {models:[...new Set(models)],windows,at:Date.now()}
  } finally { clearTimeout(timer); rpc.proc.kill() }
}
