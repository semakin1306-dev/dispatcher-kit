import { execFile } from "./spawner.mjs"
import { factory, diskState, mask } from "../factory.mjs"
import { quotaHealth } from "../runtime-guards.mjs"
import { inspectProvider, quotaState } from "../runtimes/codex-app.mjs"
import { runtime, proxyEnv } from "../runtimes/index.mjs"
import { sandboxStatus, workers, bwrapPath } from "./sandbox.mjs"
import { DRY, DATA } from "./config.mjs"
import { PROJECT, MAIN } from "../slots.mjs"

let catalog, flight
export async function probe(fresh=false) {
  if (DRY) return null
  if (!fresh && catalog && !latest().stale) return latest()
  if (!flight) flight = inspectProvider(runtime("codex").findBin(),proxyEnv())
    .then(row => { catalog = row; return latest() })
    .catch(e => { catalog = null; throw Error(mask(e.message)) })
    .finally(() => { flight = null })
  return flight
}
export function latest() {
  if (!catalog) return null
  const q = quotaState(null)
  const windows = q.at >= catalog.at ? q.windows : catalog.windows
  const stale = Date.now()-catalog.at > 60000 || windows.some(w => w.reset && w.reset <= Date.now())
  return {...catalog,windows,stale,health:quotaHealth({windows,stale})}
}
export function choose(row,primary,reserve,other=[],busy=[],keep="") {
  if (!row || row.stale) throw Error("Нет свежего каталога Codex")
  if (row.windows.some(w => w.left <= 0)) throw Error("Квота аккаунта Codex исчерпана")
  const available = m => typeof m === "string" && !!m && row.models.includes(m)
  const pool = [...new Set([primary,...other])].filter(available)
  if (keep && pool.includes(keep)) return keep
  if (!pool.length && !primary && !other.length) return ""
  if (!pool.length && available(reserve)) return reserve
  if (!pool.length) throw Error("Назначенные модели отсутствуют в каталоге Codex")
  const load = m => busy.filter(x => x === m).length
  return pool.sort((a,b) => load(a)-load(b))[0]
}
export function overview(agents=[],jobs=[]) {
  const agentRows = [...agents].filter(a => !a.dead).map(a => ({key:a.key,model:a.model,runtime:a.runtimeName,busy:a.busy,blocked:!!a.protectedError}))
  const pending = jobs.filter(j => ["running","waiting","queued"].includes(j.status)).map(j => ({id:j.id,task:j.task,state:j.status,tree:j.tree}))
  return {data:diskState(DATA),repo:diskState(MAIN),sandbox:sandboxStatus(),workers:workers(),agents:agentRows,jobs:pending,provider:latest(),
    enabled:["proof","xray","disk","redact","sandbox","routing"].filter(factory)}
}
export async function preflightFactory({dry=false,agent=PROJECT.agent}={}) {
  const result = overview(), errors = [], warnings = []
  if (factory("disk") && (!result.data.ok || !result.repo.ok)) errors.push("Недостаточно места или диск недоступен")
  if (factory("sandbox") && !result.sandbox.installed) errors.push("Нужны Linux и Bubblewrap")
  if (factory("sandbox") && result.sandbox.installed) {
    const flags = ["--die-with-parent","--unshare-pid","--unshare-net","--ro-bind","/usr","/usr","--ro-bind","/lib","/lib","--ro-bind-try","/lib64","/lib64","--","/usr/bin/true"]
    result.sandbox.usable = await new Promise(resolve => execFile(bwrapPath,flags,{timeout:5000},err => resolve(!err)))
    if (!result.sandbox.usable) errors.push("Ядро не разрешило запуск изолированного процесса")
  }
  if (factory("sandbox") && (agent.runtimes?.slot || agent.runtime) !== "codex") errors.push("Для песочницы слота нужен Codex")
  if (factory("proof") && PROJECT.modules?.review === false) errors.push("Строгая приёмка требует включённого ревью")
  if (factory("proof") && !agent.models?.reviewB) warnings.push("Для рискованных правок задайте reviewB")
  const roles = ["slot","orch","review","reviewB"]
  const hasCodex = roles.some(k => (agent.runtimes?.[k] || agent.runtime) === "codex")
  if (hasCodex && factory("routing") && !dry && !DRY) {
    try {
      const row = result.provider = await probe(true)
      if (!row.windows.length) warnings.push("Codex не сообщил квоту")
      result.routes = {}
      for (const role of roles) {
        if ((agent.runtimes?.[role] || agent.runtime) !== "codex") continue
        const model = agent.models?.[role] || ""
        if (!model && role === "reviewB") continue
        result.routes[role] = choose(row,model,agent.fallbacks?.[role])
      }
      if (result.routes.reviewB && result.routes.reviewB === result.routes.review) errors.push("Модели ревью совпадают")
    } catch (e) { errors.push(mask(e.message)) }
  } else if (hasCodex && factory("routing")) warnings.push("В сухом режиме каталог не запрашивается")
  return {...result,errors,warnings,ok:!errors.length}
}

export function telemetry(events) {
  const rows = new Map()
  for (const e of events) {
    if (!["agent.turn","agent.service","agent.reserve","agent.receipt","factory.route","audit.progress"].includes(e.type)) continue
    const id = JSON.stringify([e.runtime,e.model])
    if (!rows.has(id)) rows.set(id,{runtime:e.runtime,model:e.model,calls:0,failed:0,unknown:0,repeated:0,reserves:0,tokens:0,retryTokens:0,cacheRead:0,ms:0,reused:0})
    const row = rows.get(id)
    if (e.type === "agent.reserve") row.reserves++
    if (e.type === "agent.receipt" && e.state === "unknown") row.unknown++
    if (e.type === "audit.progress" && e.reused) row.reused++
    if (!["agent.turn","agent.service"].includes(e.type)) continue
    row.calls++
    row.failed += Number(e.ok === false)
    const tokens = (e.in || 0)+(e.out || 0)
    row.tokens += tokens
    row.cacheRead += e.cr || e.cacheRead || 0
    row.ms += (e.sec || 0)*1000
    if (e.repeated || /retry|reserve/.test(e.kind || "")) { row.repeated++; row.retryTokens += tokens }
  }
  return [...rows.values()].filter(r => r.calls || r.unknown || r.reserves || r.reused)
}
