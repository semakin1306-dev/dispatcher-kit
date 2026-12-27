import {digestKey,lookup} from "./attempts.mjs"

// Отправленное замечание гарда можно вернуть только по явной сверке оборванной
// попытки. Падение, код и уточнённый план должны по-прежнему совпадать.
export function checkedGuard(data,t,j,guards) {
    const wave=t.wagon || t.wave
    if (!j?.reported || !j.auto || !guards.has(j.task) || j.tree!==t.key || j.status!=="fail" ||
        t.verdict?.guards!=="fail" || t.verdict.gfailJob!==j.id || j.factoryWave!==wave ||
        !t.fp || j.fpStart!==t.fp || j.fpEnd!==t.fp || !t.reviewScope) return
    const id=digestKey("results",wave,[j.id]),row=lookup(data,t.key,id),retry=row?.guardRetry
    if (!retry || row.state!=="checked" || !row.retryResults || row.kind!=="results" || row.wave!==wave ||
        retry.job!==j.id || retry.fp!==t.fp || retry.scope!==t.reviewScope || lookup(data,t.key,digestKey(id,row.attempt))) return
    return retry
}

// Последний законченный результат для одного задания и снимка. Разные фильтры,
// части и волны не могут отменять друг друга. Повтор с пропуском доказательств
// не закрывает старое падение.
export function automaticResults(tree, ids, jobs, fp) {
    const wanted=new Set(ids), observed=new Set(), ready=[], held=[]
    for (let i=jobs.length-1;i>=0 && wanted.size;i--) {
        const j=jobs[i]
        if (j.tree!==tree) continue
        const selected=wanted.delete(j.id)
        if (!["ok","fail"].includes(j.status) || j.cancelled || j.skipped || j.dry || j.quarantine) {
            if (selected && j.status==="fail" && !j.reported) held.push(j.id)
            continue
        }
        if (j.fpStart && fp && j.fpStart!==fp) continue
        const key=JSON.stringify([j.task,j.input||"",j.factoryWave||j.reviewWave||j.resultWave||"",j.fpStart,j.reviewDocs,j.reviewScope,j.factoryStart,j.splitParent,j.shard,j.runDir])
        // Полный повтор на том же снимке уже заменил технический сбой.
        // Прогон остаётся в истории, повторно звать владельца не требуется.
        if (observed.has(key) && j.fpEnd===fp && (j.task!=="review" || j.reviewScope)) continue
        if (j.infra || j.envFail || j.factoryError || j.retryAt || j.factoryStart && j.factoryStart!==j.factoryEnd ||
            j.fpEnd && j.fpStart && j.fpStart!==j.fpEnd ||
            j.task==="review" && !j.review?.verdict) {
            if (selected && j.status==="fail" && !j.reported) held.push(j.id)
            continue
        }
        if (observed.has(key)) continue
        if (fp && j.fpStart===fp && j.fpEnd===fp && !j.splitParent && !j.shard &&
            (!j.factoryStart || j.factoryStart===j.factoryEnd) && (j.status==="fail" || j.code===0)) observed.add(key)
        if (selected && !j.reported && j.status==="fail") ready.push(j.id)
    }
    return {ready:ready.reverse(),held:held.reverse()}
}

// После освобождения резерва пересматриваем только непрочитанные автоматические
// ошибки с доказанным совпадением волны и снимка. Ручные прогоны остаются в пульте.
export function deferredFailures(t,ids,jobs) {
    const wave=(t.wagon || t.wave || "").toUpperCase()
    if (!wave || !t.fp || t.readOnly || t.archived || t.verdict?.merged || !t.exists || t.planError) return []
    const selected=new Set(ids)
    const matching=jobs.filter(j=>selected.has(j.id) && j.tree===t.key && j.auto===true &&
        (!j.epic || !t.epic || j.epic===t.epic) && (!j.resultBranch || j.resultBranch===t.branch) &&
        !j.retryAt && (!j.factoryStart || j.factoryStart===j.factoryEnd) &&
        j.fpStart===t.fp && j.fpEnd===t.fp && (j.factoryWave || j.reviewWave || j.resultWave || "").toUpperCase()===wave)
    return automaticResults(t.key,matching.map(j=>j.id),jobs,t.fp).ready
}

// Перенос снимает старую квоту, но автору всё ещё нужны замечания к неизменившемуся коду.
// Это адрес доставки, он не выдаёт дополнительную попытку ревью.
export function feedbackCheckpoint(t,policy) {
    const wave=(t.wagon || t.wave || "").toUpperCase()
    const checkpoint=policy.reviewAfter?.[wave]
    if (checkpoint) return checkpoint
    const r=t.review
    if (!policy.astraWaves?.includes(wave) || !r || r.reported || !r.verdict || r.verdict==="ЗА") return
    if (r.pendingFeedback || r.fresh) return r.jobId
}

// Вердикт хранится отдельно от карточки тестов. При выдаче ещё одного
// ревью автор должен получить ровно замечания разрешённого снимка.
export function deferredReview(t,checkpoint,jobs) {
    if (!checkpoint || !(t.review?.fresh || t.review?.pendingFeedback) || t.review.jobId!==checkpoint ||
        !t.review.verdict || t.review.verdict==="ЗА") return [];
    const j=jobs.findLast(x=>x.tree===t.key && x.task==="review");
    if (j?.id!==checkpoint || j.review?.verdict!==t.review.verdict) return [];
    return deferredFailures(t,[checkpoint],jobs);
}
