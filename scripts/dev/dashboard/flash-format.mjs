// Ошибка распознавания допустима только до записи в рабочее дерево.
import {digestKey,lookup} from "./attempts.mjs"
import {FLASH} from "./flash.mjs"
import {mask} from "../factory.mjs"
import {prompt} from "../prompts.mjs"

export const FORMAT_RETRIES=2
export class FlashFormatError extends Error {
    constructor(message,report) {
        super(message)
        if (typeof report==="string") this.report=mask(report).slice(0,4000)
    }
}

export function formatInput(input,issue,round,reviewCase,onlyReport=false) {
    const hint="Повтор формата "+round+" из "+FORMAT_RETRIES+". "+issue.message+". Верни только корректный JSON."
    if (!onlyReport && !issue.report) return input+"\n"+hint
    const {items,sources,checks}=reviewCase
    return prompt("flash-format",{hint,packet:JSON.stringify({items,sources,checks,report:issue.report || ""})})
}

// Восстановление ранее проверенной оператором доставки. Старая отметка отправки остаётся в журнале.
export function checkedFormat(data,t,j) {
    if (!j?.reported || j.reviewReply || j.flashDispute || !j.flashOnly || j.flashGate?.status!=="red" ||
        j.tree!==t.key || !t.review?.fresh || t.review.jobId!==j.id || j.fpStart!==t.fp || j.fpEnd!==t.fp) return
    const wave=t.wagon || t.wave,id=digestKey("results",wave,[j.id])
    const row=lookup(data,t.key,id),f=row?.formatRetry
    if (!f || !row.retryResults || row.state!=="checked" || row.kind!=="results" || row.model!==FLASH || row.wave!==wave ||
        f.job!==j.id || f.fp!==t.fp || f.scope!==t.reviewScope || f.screen!==j.flashReservation ||
        lookup(data,t.key,digestKey(id,row.attempt))) return
    return f
}
