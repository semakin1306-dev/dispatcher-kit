// Правила для очереди и отчётов. Считаем только наблюдаемые события.
import {createHash} from "node:crypto"
import {tokenParts} from "./token-stats.mjs"
export const hash = text => createHash("sha256").update(text).digest("hex")
export function scenario(plan) {
  const blocks = [...plan.matchAll(/^```dispatcher-scenario[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)]
  if (blocks.length !== 1) return null
  let value
  try { value=JSON.parse(blocks[0][1]) } catch { return null }
  const fields=["actor","input","action","result"]
  if (fields.some(k=>typeof value?.[k]!=="string" || !value[k].trim() || value[k].length>800 || /^(?:TODO|TBD|\.\.\.)$/i.test(value[k].trim()))) return null
  return Object.fromEntries(fields.map(k=>[k,value[k].trim()]))
}
export function buildDecision(tree,fp,stamp,jobs) {
  if (!tree) return "ready"
  const last=jobs.findLast(j=>j.tree===tree.key && j.task==="build" && !j.cancelled)
  if (last && ["running","waiting","queued"].includes(last.status)) return "pending"
  if (!(tree.buildNeeded || tree.proofChecks?.some(p=>p.task==="build")) || !fp) return "ready"
  if (last?.fpStart===fp && last.status==="fail") return "failed"
  if (stamp?.fp===fp) return "ready"
  return "build"
}
export function priority(job,now=Date.now()) {
  const wait=Math.max(0,now-(job.queuedAt||now))
  const cost=job.task==="train"?5000:1000+String(job.input||"").split(/[,|]/).length*50
  return wait>=60000 ? -wait : cost
}
export function slowJobs(jobs,now=Date.now()){
  return jobs.flatMap(j=>{
    const queue=["queued","waiting"].includes(j.status)
    if(!queue && j.status!=="running") return []
    const ms=now-(queue?j.queuedAt:j.lastOutAt||j.startedAt)
    if(!(ms>=(queue?60000:300000))) return []
    return [{id:j.id,tree:j.tree,task:j.task,queue,seconds:Math.floor(ms/1000),
      urgent:queue && ms>=15*60000,
      why:queue?j.waitReason||"Ожидание места":"Нет вывода более пяти минут"}]
  }).sort((a,b)=>b.seconds-a.seconds)
}
export function history(reviews,open) {
  const key=f=>JSON.stringify([f.file,f.defect||f.body])
  const active=new Set(open.map(key)),seen=new Set(),lines=[]
  for(const j of reviews.slice(-12).reverse()){
    for(const f of [...(j.review?.rechecked||[])].reverse()){
      const id=key(f)
      if(!f.file||seen.has(id)||active.has(id))continue
      seen.add(id)
      if(f.confirmed)lines.push(j.id+" · "+f.file+" · "+String(f.defect||f.body||"").slice(0,150))
    }
  }
  return lines.slice(0,8)
}
export function summarize(id,events,jobs,waves,cutoff) {
  const start=events.find(e=>e.type==="job.start")?.at||events[0]?.at
  const end=cutoff||events.at(-1)?.at
  const r={id,start,end,waves,turns:0,orch:0,service:0,tokens:0,fresh:0,seconds:0,missing:0,
    reviews:0,rechecked:0,resolved:0,reads:0,rereads:0,filtered:0,blocked:0,coalesced:0,stale:0,alerts:0}
  const dt=[]
  for(const e of events){
    if(e.at<start||e.at>end)continue
    if(e.type==="agent.turn"||e.type==="agent.service"){
      const p=tokenParts(e)
      if(e.measured===false||!p.tokens)r.missing++
      r.tokens+=p.tokens
      r.fresh+=p.in+p.out
      if(e.type==="agent.service")r.service++
      else {
        r.turns++
        if(e.key?.startsWith("orchestrator@"))r.orch++
        r.seconds+=e.sec||0
        r.reads+=e.reads||0
        r.rereads+=e.rereads||0
      }
    }
    if(e.type==="review.start")r.reviews++
    if(e.type==="review.verdict"){r.rechecked+=e.checked?.length||0;r.resolved+=e.resolved?.length||0}
    if(e.type==="relay.skipped")r.filtered++
    if(e.type==="efficiency.dist") {r.blocked++;if(e.decision!=="build")r.coalesced++}
    if(e.type==="efficiency.grouped")r.coalesced++
    if(e.type==="efficiency.alert")r.alerts++
  }
  for(const j of jobs){
    if(!j.queuedAt||!j.startedAt||j.startedAt<start||j.startedAt>end||j.splitOf||!["ok","fail"].includes(j.status))continue
    dt.push(j.startedAt-j.queuedAt)
    if(j.status==="fail"&&j.summary?.includes("сборка (dist) на другом коде"))r.stale++
  }
  dt.sort((a,b)=>a-b)
  return {...r,queued:dt.length,long:dt.filter(x=>x>60000).length,p95:dt.length?dt[Math.floor(.95*dt.length)]/1000:null}
}

// Короткая пауза только для одинаковых автоматических повторов на том же коде.
// Первую причину и ручную проверку оставляем видимыми.
export function recentFailure(jobs,key,task,input,fp,now=Date.now()){
  if(!fp)return null
  const last=jobs.findLast(j=>j.tree===key && j.task===task && (j.input||"")===(input||"") && j.fpStart===fp)
  if(last?.status!=="fail" || !last.envFail || last.envFail==="build" || last.fpEnd!==fp ||
     !(last.endedAt<=now && now-last.endedAt<60000))return null
  return last
}

export function recommendations(r){
  const notes=[]
  if(r.stale)notes.push("Отказы по версии сборки — "+r.stale+". Проверьте очередь сборки и изменение кода после постановки.")
  if(r.p95>60)notes.push("Ожидание P95 выше минуты. Сравните занятость машин и очередь длинных задач.")
  if(r.waves){
    if(r.orch/r.waves>10)notes.push("Больше 10 ходов оркестратора на волну. Разберите повторные доклады.")
    if(r.reviews/r.waves>3)notes.push("Свыше трёх раундов ревью на волну. Сверьте повторные замечания и исправления.")
    if(r.fresh/r.waves>880000)notes.push("Превышена цель расхода без кеша. Сверьте повторные чтения и объём ревью.")
  }else notes.push("До принятия первой волны расчёт на волну недоступен.")
  if(r.missing)notes.push("Без измерения токенов остались вызовы — "+r.missing+".")
  return notes
}
