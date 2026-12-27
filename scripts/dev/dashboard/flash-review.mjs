// Проверка в отдельном профиле. Красный вердикт сохраняется и при передаче доказанного спора в Astra.
import {mask} from "../factory.mjs"
import {prompt} from "../prompts.mjs"
import {FLASH,ASTRA,flash} from "./flash.mjs"
import {digest} from "./review-session.mjs"
import {comparisonsFor} from "./audit-delta.mjs"
import {flashOrigin,referencedIds} from "./review-findings.mjs"
import {flashContext,fitContext} from "./flash-context.mjs"

// Каждый проверяет изменения после собственного вердикта. Между двумя
// проверками Astra может быть ещё один возврат от Flash.
export async function reviewDeltas(history,{frozen,base,scope,arbitration,targets,compare,newBase,files=[],reviewCards=[]}) {
    const last=history.filter(j=>j.requiresFlash && j.review?.verdict && !j.cancelled)
    if (targets?.flash.filter(x=>x==="red").length>last.filter(j=>j.flashOnly).length ||
        targets?.astra.filter(x=>x==="red").length>last.filter(j=>!j.flashOnly && j.review.verdict!=="ЗА").length)
        throw Error("Нет истории подтверждённых замечаний. Полное ревью автоматически не запускается")
    // У закрытой правки после синхронизации может быть новая база. Проверяем
    // её с нуля, сохраняя все последующие замечания, попытки и расходы.
    const approved=last.findLast(j=>j.review.verdict==="ЗА" && !j.flashOnly)
    const restart=approved && approved.audit?.base!==base && await newBase?.(approved)
    const active=restart ? last.slice(last.lastIndexOf(approved)+1) : last
    const beforeFlash=arbitration ? null : active.findLast(j=>!j.arbitration)
    const beforeAstra=active.findLast(j=>!j.flashOnly)
    const patches=new Map()
    let delta=compare && ((before,options)=>compare(frozen,before,options))
    async function since(j,role) {
        if (!j) return null
        const a=j.audit, g=j.flashGate
        const validFlash=j.flashOnly ? g?.status==="red" && j.review.votes?.some(v=>v.name==="F" && v.model===FLASH) : gatePassed(j)
        const validAstra=a?.complete && a.votes?.some(v=>v.role==="A" && v.runtime==="codex" &&
            v.model===ASTRA && v.total===1 && v.done===1)
        if (!a?.strict || !j.reviewScope || !j.fpStart || j.fpStart!==j.fpEnd ||
            !["ok","fail"].includes(j.status) || !validFlash || (!j.flashOnly && !validAstra) ||
            g?.model!==FLASH || g.scope!==j.reviewScope || g.snapshot!==a.id ||
            a.id!==digest(JSON.stringify([j.reviewScope,a.base,a.content])) || a.base!==base)
            throw Object.assign(Error(role+" — не подтверждена база "+j.id+". Сверьте снимок и историю ревью."),{reviewBaseError:j.id})
        let nearby
        if (!patches.has(a.content)) {
            delta??=comparisonsFor(frozen)
            const options={strict:true}
            if (role==="Flash" && files.length) options.inspect=async(patch,read)=>{ nearby=await flashContext(patch,files,reviewCards,read) }
            try { patches.set(a.content,await delta(a.content,options)) }
            catch(e) { throw Error(role+" — нет проверенной разницы с "+j.id+". "+e.message+". Полное ревью автоматически не запускается") }
        }
        const patch=patches.get(a.content)
        if (!patch || !patch.startsWith("diff --git "))
            throw Error(role+" — нет проверенной разницы с "+j.id+". Полное ревью автоматически не запускается")
        return {id:j.id,patch,vote:j.review.verdict,replan:j.reviewScope!==scope,...(nearby?.length ? {nearby} : {})}
    }
    return {flash:await since(beforeFlash,"Flash"),astra:await since(beforeAstra,"Astra"),
        ...(restart && !beforeAstra ? {newBaseAfter:approved.id} : {})}
}

export const flashCheckIds=(cards=[])=>cards.filter(f=>f.severity==="blocking" && f.status==="open" && flashOrigin(f) &&
    /^rc-j\d+-\d+$/.test(f.id)).map(f=>f.id)

const unsafeLine=/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029¦]|ВЕРДИКТ|──/i

// Пропускаем только однозначные подтверждения. Ошибка в одном подтверждении
// оставляет этот ID открытым, остальные замечания и доказательства сохраняются.
function confirmations({checked,findings},cards) {
    if (!Array.isArray(checked)) return []
    const allowed=new Set(flashCheckIds(cards))
    for (const f of findings) for (const id of referencedIds(f.defect)) allowed.delete(id)
    const seen=new Set(),lines=new Map()
    for (const item of checked) {
        const id=item?.id, evidence=item?.evidence
        if (!allowed.has(id)) continue
        if (seen.has(id)) { lines.delete(id); continue }
        seen.add(id)
        if (typeof evidence!=="string" || evidence.length>480 || unsafeLine.test(evidence) || /\brc-[\w-]+-\d+\b/i.test(evidence)) continue
        const proof=mask(evidence.trim())
        if (proof.length>=5 && /\p{L}/u.test(proof)) lines.set(id,"ПРОВЕРЕНО "+id+" "+proof)
    }
    return [...lines.values()]
}

export function flashVerdict(text,files,reviewCards) {
    let v
    try { v=JSON.parse(text) } catch { throw Error("Flash не вернул JSON ревью") }
    if (!v || !Array.isArray(v.findings) || v.findings.length>8) throw Error("Нет списка замечаний Flash")
    if (v.status==="green" && !v.findings.length && Object.keys(v).length===2) return {status:v.status,findings:[]}
    if (v.status!=="red" || !v.findings.length) throw Error("Противоречивый вердикт Flash")
    const findings=v.findings.map(f=>{
        if (!files.includes(f?.file) || unsafeLine.test(f.file) || !Number.isSafeInteger(f.line) || f.line<1) throw Error("Проверьте адрес замечания Flash")
        const parts=[f.defect,f.example,f.fix]
        if (parts.some(s=>typeof s!=="string" || !s.trim() || s.length>1000 || unsafeLine.test(s)))
            throw Error("Некорректное замечание Flash")
        return mask("- "+f.file+":"+f.line+" — "+f.defect+" ¦ "+f.example+" ¦ не указана ¦ "+f.fix)
    })
    const checked=confirmations(v,reviewCards)
    return {status:v.status,findings,...(checked.length ? {checked} : {})}
}

export function flashReviewText(result) {
    return ["── ревьюер F · "+FLASH+" ──","ВЕРДИКТ: ВОПРОСЫ",...result.findings,...(result.checked || []),""].join("\n")
}

export function screenPacket({files,plan,packets,previous,checks=[],sources=[],repeat,reviewCards}) {
    if (files.some(f=>unsafeLine.test(f))) throw Error("Проверьте имена файлов для ревью")
    const context={plan:mask(plan),previous:mask(previous || ""),files,checks,sources,confirmable:flashCheckIds(reviewCards)}
    const render=(changes,nearby)=>prompt("flash-review",{packet:JSON.stringify({...context,changes,nearby})})
    const full=render(packets.map(p=>mask(p.block)))
    const repeated=nearby=>prompt("flash-recheck")+"\n"+render([mask(repeat.patch)],nearby)
    let input=repeat ? repeated() : full
    if (repeat && (!repeat.patch?.trim() || input.length>=full.length))
        throw Error("Повтор Flash не короче полной проверки. Нужен разбор границ правки")
    if (input.length>360000) throw Error("Разделите изменения перед проверкой Flash")
    if (repeat?.nearby?.length) {
        const allowed=new Set(files)
        const nearby=fitContext(repeat.nearby.filter(p=>allowed.has(p.file)),Math.min(full.length-1,360000)-input.length)
        if (nearby.length) input=repeated(nearby)
    }
    return {input,fullChars:full.length}
}

export async function screenChanges({signal,run=flash,...request}) {
    const {input,fullChars}=screenPacket(request)
    const {text}=await run(input,signal,fullChars)
    return flashVerdict(text,request.files,request.reviewCards)
}

export function gatePassed(job) {
    const g=job.flashGate
    if (!job.audit?.id || !job.reviewScope || g?.snapshot!==job.audit.id || g.scope!==job.reviewScope || g.model!==FLASH) return false
    if (g.status==="green") return true
    const d=job.arbitration
    return !!(g.status==="disputed" && !job.flashOnly && job.audit.strict && job.audit.content && job.fpStart && job.flashReservation &&
        d?.job && d.repair && d.evidence && d.report && d.job!==job.id &&
        d.screen===job.flashReservation && d.snapshot===g.snapshot && d.scope===g.scope && d.content===job.audit.content && d.fp===job.fpStart)
}
