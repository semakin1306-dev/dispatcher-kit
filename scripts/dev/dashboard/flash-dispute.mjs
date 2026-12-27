// Возражение само не закрывает ни одной карточки. Допуск действует ровно
// на одну проверку Astra по тому же снимку и тем же материалам.
import {createHash} from "node:crypto"
import {mask} from "../factory.mjs"
import {openCards} from "./review-findings.mjs"
import {FLASH} from "./flash.mjs"

const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex")
export function supportingFacts(hook,root,files) {
    if (!hook) return []
    const materials=hook({files,root,purpose:"flash"})
    const out=[]
    for (const x of materials?.evidence || []) {
        if (!/^[\w.-]{1,48}$/.test(x.id) || !files.includes(x.file) || !x.text || out.some(y=>y.id===x.id)) continue
        out.push({id:x.id,file:x.file,text:mask(String(x.text).slice(0,2000))})
        if (out.length===6) break
    }
    return out
}

export function disputeCase(j,t,hook) {
    if (!j?.flashOnly || j.cancelled || !j.requiresFlash || j.status!=="fail" || j.flashGate?.status!=="red" || j.flashGate.model!==FLASH ||
        !j.flashReservation || !j.audit?.strict || !j.audit.content || !j.audit.id || j.flashGate.snapshot!==j.audit.id || !t?.fp || !t.reviewScope ||
        j.reviewScope!==t.reviewScope || j.flashGate.scope!==t.reviewScope || j.fpStart!==t.fp || j.fpEnd!==t.fp || t.key!==j.tree ||
        (t.wagon || t.wave || "").toUpperCase()!==j.reviewWave || !t.review?.fresh || t.review.jobId!==j.id) return
    const cards=openCards([j])
    if (!cards.length || !cards.some(c=>c.jobId===j.id)) return
    const sources=supportingFacts(hook,t.path,cards.map(c=>c.file))
    const checks=(t.proofChecks || []).filter(c=>c.state==="ok").map(c=>({task:c.task,input:c.input})).slice(0,12)
    if (!checks.length) return
    const items=cards.map(c=>({id:c.id,file:c.file,line:c.line,current:c.jobId===j.id,refs:sources.filter(x=>x.file===c.file).map(x=>x.id)}))
    if (items.some(item=>!item.refs.length)) return
    return {job:j.id,screen:j.flashReservation,snapshot:j.audit.id,content:j.audit.content,scope:j.reviewScope,fp:t.fp,items,sources,checks}
}

// Проверяем сопоставимость ссылок, полноту и формат. Верность вывода проверяет независимый ревьюер.
export function disputeReply(packet,report) {
    if (!packet || typeof report!=="string" || !packet.items.length) throw Error("Нет проверяемых возражений")
    const lines=report.trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
    if (lines.length!==packet.items.length) throw Error("Нужна одна строка на каждый открытый ID")
    for (const item of packet.items) {
        const line=lines.find(x=>x.startsWith(item.id+" ")) || ""
        const answer=line.slice(item.id.length+1)
        if (!/^(?:ВОЗРАЖЕНИЕ|ИСПРАВЛЕНО):\s+\S/.test(answer) || answer.length>480 || /ДАЛЬШЕ:|ВЕРДИКТ|[~\x60]|rc-j\d+-\d+|\x00/i.test(answer) ||
            answer.split(":").slice(1).join(":").replace(/\[[^\]]+\]/g,"").trim().length<28) throw Error("Нет доказательства по "+item.id)
        if (item.current && !answer.startsWith("ВОЗРАЖЕНИЕ:")) throw Error("Для нового замечания нужна правка или возражение")
        const citations=Array.from(answer.matchAll(/\[([\w.-]+)\]/g),m=>m[1])
        if (!citations.length || !citations.every(id=>item.refs.includes(id))) throw Error("Нужна ссылка по "+item.id+" из "+item.refs.map(ref=>"["+ref+"]").join(" или "))
    }
    return {job:packet.job,screen:packet.screen,snapshot:packet.snapshot,content:packet.content,scope:packet.scope,fp:packet.fp,
        evidence:hash(packet),report:mask(lines.join("\n"))}
}

export function confirmedDispute(j) {
    const d=j?.flashDispute
    return !!(j?.reported && j.flashOnly && !j.cancelled && j.flashGate?.status==="red" && j.flashGate.model===FLASH &&
        d?.repair && d.evidence && d.report && d.job===j.id && d.screen===j.flashReservation && d.snapshot===j.audit?.id &&
        d.content===j.audit?.content && d.scope===j.reviewScope && d.fp===j.fpStart && j.fpStart===j.fpEnd)
}

export function verifyDispute(j,t,hook) {
    if (!confirmedDispute(j)) return
    const packet=disputeCase(j,t,hook)
    if (!packet || hash(packet)!==j.flashDispute.evidence) throw Error("Изменились доказательства возражения")
    const checked=disputeReply(packet,j.flashDispute.report)
    return {...checked,repair:j.flashDispute.repair,sources:packet.sources}
}
