// Проверенный по формату ответ Flash ещё не даёт допуска к Astra.
// При обрыве повторяем локальную сверку, не обращаясь к модели.
import {flashVerdict} from "./flash-review.mjs"
import {FLASH} from "./flash.mjs"
import {digest} from "./review-session.mjs"

const transient = error => ["EAGAIN","EMFILE","ENFILE","EBUSY","ETIMEDOUT"].includes(error?.code) ||
    /^Не удалось получить полный список файлов для аудита(?:$| \([^)]*истекло время ожидания Git\)$)/.test(error?.message)

export async function runCheckedFlash({job,budget,subject,files,input,run,verify,previous,onResume,cancelled=()=>false}) {
    const {epic,tree:key,reviewWave:wave}=job
    const pin=digest(JSON.stringify([FLASH,epic,key,wave,job.fpStart,job.reviewScope,job.reviewDocs,subject,files,digest(input)]))
    const current=()=>{
        try { return budget.screenReceipt(epic,wave,key,pin) }
        catch (e) { job.flashCheckFailed=true; throw e }
    }
    const active=()=>{
        if (cancelled() || job.cancelled) throw Error("Сверка Flash отменена")
    }
    let receipt
    try {
        active()
        receipt=current()
        if (receipt) {
            if (!previous || previous.id!==receipt.job || previous.tree!==key || previous.epic!==epic ||
                previous.task!=="review" || previous.reviewWave!==wave || previous.cancelled ||
                !["interrupted","fail"].includes(previous.status) || previous.review?.verdict || previous.flashGate ||
                previous.reviewInvoked || previous.reviewReservation || previous.flashReservation!==receipt.id ||
                receipt.subject!==pin) throw Error("Условия сохранённого ответа Flash изменились")
            job.flashReservation=receipt.id
            job.flashResumedFrom=receipt.job
            onResume?.(receipt.job)
        } else {
            // Отсутствие результата после оплаченного вызова не означает, что его можно повторить.
            if (previous?.flashReservation && !previous.flashGate && !previous.review?.verdict &&
                previous.fpStart===job.fpStart && previous.reviewScope===job.reviewScope && previous.reviewDocs===job.reviewDocs)
                throw Error("Нет проверяемого ответа оплаченной попытки Flash")
            const store=text=>{
                // Только очищенные поля протокола, без сырого вывода и текста запроса.
                const result=flashVerdict(text,files,job.reviewCards)
                return {job:job.id,subject:pin,result}
            }
            await run(store)
            receipt=current()
            if (!receipt || receipt.id!==job.flashReservation || receipt.job!==job.id || receipt.subject!==pin)
                throw Error("Нет подтверждения оплаченного ответа Flash")
        }
        active()
        try {
            await verify()
        } catch (e) {
            if (!transient(e)) throw e
            active()
            onResume?.(job.id)
            await verify()
        }
        active()
        budget.verdict(epic,wave,receipt.id,receipt.result.status,receipt.hash)
        return receipt.result
    } catch (e) {
        if (receipt || job.flashReservation || previous?.flashReservation) job.flashCheckFailed=true
        if (receipt && !transient(e)) budget.discardScreen(epic,wave,receipt.id,receipt.hash)
        throw e
    }
}
