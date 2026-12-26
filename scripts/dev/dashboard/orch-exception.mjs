// Основание для вмешательства дают только результаты диспетчерской этой волны.
// Номер нового задания и время опроса не дают права на ещё один ход.
import { digestKey } from "./attempts.mjs"
import { matchAny } from "./path-globs.mjs"
import { automaticResults } from "./automatic-results.mjs"
import { openCards, referencedIds, unanswered } from "./review-findings.mjs"
import { bumpVer } from "./events.mjs"

export const exceptionMode = () => process.env.DASH_ORCH_MODE === "exceptions"
// Пауза известна на момент остановки. Сохраняем и исходную причину, если одновременно возникла другая ошибка.
export function exceptionHold(t,reason,paused) {
    const wave=t.wagon || t.wave
    const state=paused ? "Эпик на паузе. " : ""
    return {tree:t.key,wave,paused,why:"Разбор исключения "+t.tag+" ("+wave+"). "+state+reason}
}
export const exceptionId = (t,content,conflict) => digestKey("orch-exception",t.epic,t.key,(t.wagon || t.wave).toUpperCase(),t.branch,content,
    conflict && [conflict.other,conflict.files.map(f=>f.digest)])

const sound = j => !j.cancelled && !j.dry && !j.skipped && !j.quarantine && !j.infra && !j.envFail &&
    !j.splitParent && !j.shard && j.fpStart && j.fpStart===j.fpEnd && (!j.factoryStart || j.factoryStart===j.factoryEnd)
const refused = j => j?.status==="fail" && ["ВОПРОСЫ","ПРОТИВ"].includes(j.review?.verdict)
const sameTest = (a,b) => a.task===b.task && (a.input || "")===(b.input || "") && (a.runDir || "")===(b.runDir || "")

export function exceptionFor(t,jobs,checks) {
    const wave=(t?.wagon || t?.wave || "").toUpperCase()
    if (!wave || !t.fp || t.readOnly || t.archived || t.verdict?.merged || t.planError) return
    const history=jobs.filter(j=>j.tree===t.key && (!j.epic || j.epic===t.epic) && (j.reviewWave || j.factoryWave || "").toUpperCase()===wave)
    const reviews=history.filter(j=>j.task==="review" && !j.cancelled)
    const last=reviews.at(-1), previous=reviews.slice(0,-1).findLast(j=>j.review?.verdict && sound(j))
    // Автор передал частичное исправление. Прежний отказ доказывает повтор ID,
    // а текущий снимок привязываем к новой завершённой проверке, без подмены ревью.
    if (last?.reported && last.reportedAt && last.reportedVia!=="оркестратор" && last.auto && refused(last) && sound(last) &&
        last.fpEnd!==t.fp && last.audit?.complete && last.audit.content && refused(previous) && last.reviewReply &&
        last.reviewScope && last.reviewScope===t.reviewScope) {
        const prior=new Set(openCards([previous]).map(f=>f.id))
        const cards=unanswered(last)
        const left=new Set(last.reviewReply.split("\n").map(line=>line.trim().match(/^(rc-[\w-]+-\d+)\s+ОТКРЫТО\s*[:—-]/i)?.[1]).filter(Boolean))
        const proof=history.findLast(j=>j.auto && checks.has(j.task) && j.fpEnd===t.fp && j.startedAt>=last.reportedAt &&
            j.status==="ok" && j.code===0 && j.factoryEnd && j.factoryEnd===j.factoryStart && sound(j))
        if (proof && proof.factoryEnd!==last.audit.content && cards.length && cards.every(f=>left.has(f.id)) && cards.some(f=>prior.has(f.id)))
            return {kind:"unresolved",jobs:[last],previous:last,cards,proof,reply:last.reviewReply}
    }
    if (last?.fpEnd===t.fp && !last.reported && last.auto && refused(last) && sound(last) && last.audit?.complete!==false &&
        (!last.reviewScope || !t.reviewScope || last.reviewScope===t.reviewScope)) {
        const cards=openCards([last])
        if (!cards.length) return
        const prior=refused(previous) ? openCards([previous]) : []
        const old=new Map(prior.map(f=>[f.id,f]))
        const rechecked=last.review.rechecked || []
        // Уточнение могло перейти на другую строку или в другой файл.
        const repeated=cards.some(f=>old.has(f.id) || referencedIds(f.defect).some(id=>old.has(id))) ||
            rechecked.some(f=>old.has(f.id) && f.confirmed===false)
        const outside=cards.some(f=>/^\[ВНЕ ПЛАНА\]/i.test(f.defect || "") ||
            last.exceptionScope?.length && f.file && !matchAny(f.file,last.exceptionScope))
        // Смена набора замечаний сама по себе не доказывает регрессию.
        const replaced=refused(previous) && cards.some(f=>/^\[РЕГРЕССИЯ\]\s+\S/i.test(f.defect || "") && f.reproduce?.trim())
        if (outside || repeated || replaced)
            return {kind:outside ? "scope" : repeated ? "repeat" : "changed",jobs:[last],previous,cards}
        return
    }
    // До исправления этот же фильтр был зелёным на том самом снимке.
    // Красный повтор прежней ошибки и падение среды сюда не попадают.
    const repair=history.findLast(j=>j.reported && sound(j) && j.status==="fail" &&
        (j.task==="review" ? refused(j) && j.reviewReply : checks.has(j.task) && ["auto","wake","оркестратор"].includes(j.reportedVia)))
    if (!repair || repair.fpEnd===t.fp || !repair.reportedAt || (last && last.endedAt>repair.reportedAt)) return
    const baseline=repair.audit?.content || repair.factoryEnd
    function passedBefore(j) {
        const prior=history.findLast(k=>sound(k) && k.fpEnd===repair.fpEnd &&
            k.endedAt<=repair.reportedAt && sameTest(j,k) && ["ok","fail"].includes(k.status))
        return prior?.status==="ok" && prior.code===0 && (!baseline || prior.factoryEnd===baseline)
    }
    const red=history.filter(j=>j.auto && j.status==="fail" && !j.reported && sound(j) && j.fpEnd===t.fp &&
        j.startedAt>=repair.reportedAt && checks.has(j.task) && passedBefore(j))
    if (!red.length) return
    const ids=automaticResults(t.key,red.map(j=>j.id),history,t.fp).ready
    if (ids.length) return {kind:"regression",jobs:red.filter(j=>ids.includes(j.id)),previous:repair,cards:[]}
}

// Пока готовится снимок и применяются замены, блокируем также служебные действия сервера.
// На время самого вызова дополнительно берём сохраняемую на диске операцию слота.
const editing=new Map()
export const engineerBusy=key=>editing.has(key)
export const engineerStatus=key=>editing.get(key)
export function engineerPhase(slot,phase) {
    const active=editing.get(slot)
    if (!active || active.phase===phase) return
    active.phase=phase
    bumpVer("orch.exception")
}
export function acquireEngineer(slot,orch,cards=[]) {
    if (editing.has(slot) || editing.has(orch)) throw Error("Оркестратор уже разбирает исключение")
    const active={slot,findings:cards.map(f=>f.id),since:Date.now()}
    editing.set(slot,active)
    editing.set(orch,active)
    engineerPhase(slot,"готовит снимки")
    return ()=>{ editing.delete(slot); editing.delete(orch); bumpVer("orch.exception") }
}
