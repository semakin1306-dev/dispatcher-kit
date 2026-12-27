// Проверяем маршрут на момент получения каждого результата. Файлы диспетчерской не меняем.
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { createInterface } from "node:readline"
import { exceptionFor } from "./orch-exception.mjs"
import { openCards, restoredReview } from "./review-findings.mjs"
import { completionDecision, replayRoute } from "./completion.mjs"

export async function replay(file,epics,until) {
    if (!Number.isFinite(until) || !epics.length || epics.some(x=>!x)) throw Error("Укажите эпики и дату среза")
    const jobs=new Map(), groups=new Map()
    const lines=createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
    for await (const line of lines) {
        if (!line.trim()) continue
        const j=JSON.parse(line)
        if (!epics.includes(j.epic) || j.task!=="review" || !j.endedAt || j.endedAt>until || j.dry) continue
        jobs.set(j.id,{...jobs.get(j.id),...j})
    }
    const actions={}
    for (const raw of [...jobs.values()].sort((a,b)=>a.endedAt-b.endedAt)) {
        // Снятое с очереди задание не начинало проверку. Старые журналы
        // без отметки очереди могут содержать только итоговое состояние.
        if (raw.queuedAt && !raw.startedAt && !raw.reviewInvoked && !raw.flashReservation && !raw.reviewReservation && !raw.review?.verdict) continue
        const wave=raw.reviewWave || (raw.wagons?.waves?.length===1 && raw.wagons.waves[0])
        if (!wave) throw Error("Не определена волна "+raw.id)
        const key=raw.epic+"/"+wave.toUpperCase()
        if (!groups.has(key)) groups.set(key,{history:[],rows:[],first:null,verdicts:0})
        const g=groups.get(key)
        // Флаги доставки относятся к будущему относительно момента отказа.
        const j={...restoredReview(raw),reported:false,reviewWave:wave}
        const t={key:j.tree,epic:j.epic,wagon:wave,fp:j.fpEnd,reviewScope:j.reviewScope}
        const verdict=j.cancelled ? null : j.review?.verdict || null
        const ids=verdict ? openCards([j]).map(f=>f.id) : []
        const current={verdict,ids,snapshot:j.audit?.content,scope:j.reviewScope,
            reserved:!!(j.flashReservation || j.reviewReservation || j.reviewInvoked),
            arbitration:!!(j.arbitration?.job && j.arbitration.job===g.last?.job && j.flashGate?.status==="disputed"),job:j.id}
        g.history.push(j)
        const issue=verdict && exceptionFor(t,g.history,new Set())
        const decision=completionDecision({t,engineer:issue?.kind})
        const route=replayRoute(g.last,current)
        const action=verdict && route!=="duplicate" && decision.action==="engineer" ? "engineer" : route
        if (action==="positive" && (j.status!=="ok" || verdict!=="ЗА" || ids.length)) throw Error("Недопустимый переход "+j.id)
        if (verdict) {
            g.verdicts++
            if (verdict==="ЗА" && !g.first) g.first=g.verdicts
            g.last=current
        }
        actions[action]=(actions[action] || 0)+1
        g.rows.push({job:j.id,verdict,ids,action,reason:issue?.kind})
    }
    const waves=Array.from(groups,([key,{first,verdicts,rows}])=>({key,first,verdicts,rows})).sort((a,b)=>a.key.localeCompare(b.key))
    return {until:new Date(until).toISOString(),jobs:waves.reduce((n,w)=>n+w.rows.length,0),actions,waves}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
    const arg=name=>process.argv.slice(2).find(x=>x.startsWith("--"+name+"="))?.slice(name.length+3)
    const file=path.join(arg("data") || ".","runs.jsonl")
    const result=await replay(file,(arg("epics") || "").split(","),Date.parse(arg("until")))
    console.log(JSON.stringify(result,null,2))
}
