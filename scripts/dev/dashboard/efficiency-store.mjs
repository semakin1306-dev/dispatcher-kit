import fs from "node:fs"
import path from "node:path"
import {createInterface} from "node:readline"
import {writeAtomicSync} from "./store.mjs"
import {scenario,hash,summarize,slowJobs,recommendations} from "./efficiency.mjs"

export function scenarioState(data,t,wave,file) {
  if(!t?.epic || t.kind!=="slot" || t.readOnly || (process.env.DASH_SCENARIO_EXISTING||"").split(",").includes(t.epic))return null
  const key=t.key,epic=t.epic
  let body=null
  if(file && wave)body=scenario(fs.readFileSync(file,"utf8"))
  const stamp=hash(JSON.stringify([epic,key,wave,body]))
  const target=path.join(data,"scenarios",stamp+".json")
  const approved=!!body && fs.existsSync(target) && JSON.parse(fs.readFileSync(target,"utf8")).stamp===stamp
  return {key,epic,wave,body,stamp,approved}
}
export function approve(data,state,stamp) {
  if(!state?.body||stamp!==state.stamp)throw Error("Сценарий изменился или не заполнен. Обновите страницу.")
  const dir=path.join(data,"scenarios")
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  writeAtomicSync(path.join(dir,stamp+".json"),JSON.stringify({stamp,at:Date.now()}),{mode:0o600})
}
export function requireScenario(state){
  if(state&&!state.approved)throw Error(state.body?"Подтвердите сценарий в разделе «Эффективность» и повторите запуск слота."
    :"Сначала добавьте в план блок dispatcher-scenario с полями actor, input, action, result.")
}
const reportFile=data=>path.join(data,"efficiency.json")
export function reports(data){
  const file=reportFile(data)
  return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):[]
}
async function scan(file,ids,fn){
  if(!fs.existsSync(file))return
  const stream=fs.createReadStream(file)
  const lines=createInterface({input:stream,crlfDelay:Infinity})
  for await(const line of lines){
    if(!line.includes('"epic"'))continue
    let row
    try{row=JSON.parse(line)}catch{continue}
    if(ids.has(row.epic))fn(row)
  }
}
export async function collect(data,targets) {
  const groups=new Map(targets.map(t=>[t.id,{events:[],jobs:new Map()}]))
  await scan(path.join(data,"events.jsonl"),groups,e=>{
    if(["job.start","agent.turn","agent.service","review.start","review.verdict",
        "accept.verdict","relay.skipped","efficiency.dist","efficiency.grouped","efficiency.alert"].includes(e.type))groups.get(e.epic).events.push(e)
  })
  await scan(path.join(data,"runs.jsonl"),groups,({id,epic,queuedAt,startedAt,splitOf,status,summary})=>{
    groups.get(epic).jobs.set(id,{queuedAt,startedAt,splitOf,status,summary})
  })
  const results=[]
  for(const t of targets){
    const {events,jobs}=groups.get(t.id)
    if(!events.length)continue
    events.sort((a,b)=>a.at-b.at)
    const accepted=new Map()
    for(const e of events)if(e.type==="accept.verdict" && (e.wave||e.tree))accepted.set(e.wave||e.tree,e.verdict)
    const count=t.waves??[...accepted.values()].filter(v=>v==="accepted").length
    const row=summarize(t.id,events,jobs.values(),count,t.cutoff)
    if(t.status==="release"){
      row.blocked=row.coalesced=row.alerts=null
      if(!events.some(e=>typeof e.rereads==="number"))row.rereads=null
      if(!events.some(e=>Array.isArray(e.checked)))row.rechecked=row.resolved=null
    }
    results.push({...row,status:t.status,at:Date.now(),notes:recommendations(row)})
  }
  return results
}
export function saveReports(data,rows){
  writeAtomicSync(reportFile(data),JSON.stringify(rows,null,2),{mode:0o600})
}
export function monitorEfficiency({data,epics,jobs,log}){
  let active=false,seen=new Set(),last=""
  async function tick(){
    if(active)return
    active=true
    try{
      const stalled=slowJobs(jobs())
      const next=new Set()
      for(const row of stalled){
        const id=row.id+"-"+row.queue
        next.add(id)
        if(!seen.has(id))log("efficiency.alert",row)
      }
      seen=next
      const old=reports(data),byId=new Map(old.map(r=>[r.id,r]))
      const targets=epics().filter(t=>!["closed","release"].includes(byId.get(t.id)?.status) && (t.status!=="closed"||byId.has(t.id)))
      const key=JSON.stringify([targets.map(t=>[t.id,t.status]),...["events","runs"].map(k=>fs.statSync(path.join(data,k+".jsonl"),{throwIfNoEntry:false})?.mtimeMs)])
      if(last===key||!targets.length)return
      const fresh=await collect(data,targets)
      for(const row of fresh)if(row.turns>= (byId.get(row.id)?.turns||0))byId.set(row.id,row)
      saveReports(data,[...byId.values()].sort((a,b)=>a.start-b.start))
      last=key
    }catch(e){console.error("Сводка эпиков",e.message)}finally{active=false}
  }
  setTimeout(tick,5000).unref()
  setInterval(tick,60000).unref()
}

// Предпросмотр очереди не выдаёт вагон и не даёт разрешения на работу.
export function scenarioCards(tree,current,read,paused) {
  if(!current)return []
  const cards=current.wave || !tree.train ? [{...current,paused}] : []
  if(tree.train) {
    for(const wagon of tree.wagons || []) {
      if(!wagon.wave || wagon.wave===current.wave)continue
      const state=read(wagon.wave)
      if(state)cards.push({...state,preview:true,paused})
    }
  }
  return cards
}
