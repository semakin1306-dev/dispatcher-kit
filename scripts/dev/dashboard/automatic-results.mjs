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
        const key=JSON.stringify([j.task,j.input||"",j.factoryWave||j.reviewWave||"",j.fpStart,j.reviewDocs,j.reviewScope,j.factoryStart,j.splitParent,j.shard,j.runDir])
        if (j.infra || j.envFail || j.fpEnd && j.fpStart && j.fpStart!==j.fpEnd ||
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
