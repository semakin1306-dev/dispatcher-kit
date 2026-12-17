import {prompt} from "../prompts.mjs"
// Вкладка меняет только вид. Запуск связан с состоянием эпика и первым рабочим слотом.
const slots = e => (e.slots || []).filter(s => !s.archived)
const phase = e => e.pausedAt ? "paused" : slots(e).length ? "open" : "empty"

export function startBrief(e, reason) {
  const rows = slots(e).map(s => {
    const waves = (s.wagons || []).map(w => w.wave).join(", ") || s.branch
    return [s.tag,s.slot,waves].filter(Boolean).join(" · ")
  })
  return prompt("orch-start",{event:reason==="resume"?"Эпик возобновлён":"Эпик запущен",epic:e.id,slots:rows.join("\n")})
}

export function scenarioNotice(rows) {
  const states = rows.filter(r=>r?.wave).map(r=>r.wave+" — "+(r.approved ? "подтверждён" : r.body ? "ждёт подтверждения" : "сценарий не заполнен"))
  if (!states.length) return ""
  return "\n\n"+prompt("scenario-status",{states:states.join("\n")})
}

// Снимок при подключении не запускает повторные ходы действующих эпиков.
export function createOrchStart({list, blocked, ensure, send, log, now=Date.now}) {
  const snapshot = () => new Map(list().map(e=>[e.id,phase(e)]))
  let previous = snapshot()
  const pending = new Map(), running = new Set()
  async function run(id, ticket) {
    const valid = () => pending.get(id)===ticket && !blocked(id) && list().some(e=>e.id===id && phase(e)==="open")
    if (running.has(id) || now()<ticket.retry || !valid()) return
    running.add(id)
    try {
      const agent = await ensure(id)
      if (!valid() || agent.busy || agent.dead || agent.stopping || agent.switching) return
      const epic = list().find(e=>e.id===id)
      send(agent,startBrief(epic,ticket.reason))
      pending.delete(id)
      log("orch.kickoff",{epic:id,reason:ticket.reason})
    } catch (error) {
      ticket.retry = now()+60000
      log("orch.kickoff.failed",{epic:id,why:String(error.message).slice(0,200)})
    } finally { running.delete(id) }
  }
  return function scan() {
    const current=snapshot()
    for(const id of pending.keys()) if(current.get(id)!=="open") pending.delete(id)
    for(const [id,state] of current) {
      if(state==="open" && previous.get(id)!=="open")
        pending.set(id,{reason:previous.get(id)==="paused"?"resume":"start",retry:0})
    }
    previous=current
    return Promise.all([...pending].map(([id,ticket])=>run(id,ticket)))
  }
}

let observer
export function observeStarts(scan) { observer=scan }
export function epicStateChanged() {
  if(observer) Promise.resolve().then(observer).catch(e=>console.error("Старт оркестратора",e.message))
}
