// История слота читается только для раскрытой карточки. Тексты диалогов в неё не попадают.
import { charge } from "./token-budget.mjs"
import { mask } from "../factory.mjs"

const short = s => mask(s || "").replace(/^\(в [^)]+\)\s*·?\s*/,"").replace(/^(?:\[блок\]\s*)?(?:СВОДКА:\s*)?/i,"").replace(/\s+/g," ").trim().slice(0,240)
const finished = new Set(["ok","fail","skipped","cancelled","interrupted"])

// Как и в бюджете, чтение кэша показываем отдельно. Не подменяем пропущенные замеры нулём.
function usage(events) {
    const result = {spent:0,read:0,write:0,output:0,calls:events.length,missing:0}
    for (const e of events) {
        const amount = e.measured===false || !e.runtime ? null : charge(e.runtime,e)
        if (amount===null) { result.missing++; continue }
        result.spent += amount
        result.read += e.cacheRead ?? e.cr ?? 0
        result.write += e.cacheWrite ?? e.cw ?? 0
        result.output += e.out
    }
    return result
}

export function slotHistory(tree, jobs, events, count=40) {
    const rows = [], seen = new Set()
    const mine = e => !tree.epic || !e.epic || e.epic===tree.epic
    const reviews = new Map(), calls = new Set()
    for (const e of events) {
        if (e.key!==tree.key || !mine(e)) continue
        if (e.type==="agent.service" && e.jobId && (/^review(?:-|$)/.test(e.purpose) || e.purpose==="visual")) {
            if (e.callId && calls.has(e.callId)) continue
            if (e.callId) calls.add(e.callId)
            if (!reviews.has(e.jobId)) reviews.set(e.jobId,[])
            reviews.get(e.jobId).push(e)
        }
        if (e.type!=="agent.turn" || !e.at) continue
        if (e.turnId && seen.has(e.turnId)) continue
        if (e.turnId) seen.add(e.turnId)
        const edits = Number(e.edits)||0
        const label = e.findingIds?.length ? "Правки по ревью" : edits ? "Работа с кодом" :
            ({results:"Разбор проверок",discussion:"Обсуждение",resume:"Продолжение работы",triz:"Разбор задачи","commit-plan":"Подготовка коммита"})[e.kind] || "Ход агента"
        rows.push({agent:true,usage:usage([e]),label,wave:e.activeWave || e.wave,startedAt:e.at-Math.max(0,Number(e.sec)||0)*1000,
            endedAt:e.at,edits,decision:e.decision,summary:short(e.brief),status:e.ok===false?"fail":"ok"})
    }
    for (const j of jobs) {
        if (j.tree!==tree.key || !mine(j) || !finished.has(j.status)) continue
        const measured = reviews.get(j.id)
        const tokens = j.task!=="review" ? undefined : measured ? usage(measured) :
            j.reviewPreflight && !j.reviewInvoked ? usage([]) : null
        rows.push({id:j.id,usage:tokens,label:j.label || j.task,task:j.task,wave:j.factoryWave || j.reviewWave || j.wagons?.waves?.[0],
            startedAt:j.startedAt,queuedAt:j.queuedAt,endedAt:j.endedAt,status:j.status,
            verdict:j.review?.verdict,summary:short(j.summary),input:short(j.input),moved:!!(j.bootInterrupted && !j.startedAt && j.requeued)})
    }
    const at = r => r.startedAt || r.queuedAt || r.endedAt || 0
    rows.sort((a,b)=>at(b)-at(a) || (b.endedAt||0)-(a.endedAt||0))
    const totals = {agent:0,review:0,missing:0}
    for (const r of rows) {
        if (r.usage===null) totals.missing++
        if (!r.usage) continue
        totals[r.agent ? "agent" : "review"] += r.usage.spent
        totals.missing += r.usage.missing
    }
    return {totals,total:rows.length,rows:rows.slice(0,Math.max(1,Number(count)||40))}
}
