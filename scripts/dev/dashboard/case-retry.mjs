// Диагностика ровно одного упавшего кейса. Выбор по реальному имени
// из журнала, без командной оболочки. Окончательный успех требует весь файл.
export function singleFailedCase(job,jobs,parse,read,selector) {
    if (!selector || !job.input || job.force || job.quarantine || job.baseline || job.splitParent ||
        job.splitOf || job.dry || job.input.includes("|") || !job.factoryWave) return null;
    const prev=jobs.findLast(x=>x!==job && x.tree===job.tree && x.task===job.task &&
        x.factoryWave===job.factoryWave && (job.retryOf ? x.id===job.retryOf : x.input===job.input) &&
        ["ok","fail"].includes(x.status));
    if (!prev || prev.status!=="fail" || prev.cancelled || prev.envFail || prev.infra || prev.dry ||
        prev.force || prev.skipped || prev.quarantine || !prev.fpStart || prev.fpStart!==prev.fpEnd) return null;
    const log=read(prev.id);
    const {failed,names}=parse(log,job.task);
    if (failed.length!==1 || names.length!==1) return null;
    const title=names[0].replace(/^\s*›\s*/,"").split(" › ").join(" ").trim();
    if (!title || title.length>400 || /[\x00-\x1f]|Test suite failed to run/.test(title)) return null;
    const command=selector({task:job.task,input:job.input,file:failed[0],log});
    if (typeof command!=="string" || !command.startsWith("/")) return null;
    return {from:prev.id,command,encoded:Buffer.from(title).toString("base64url")};
}

// Файл с собственным окружением не смешивается с остальными даже при
// повторной упаковке после фильтрации и при повторе нескольких падений.
export function suiteBatches(task,names,limit,separate) {
    const solo=[], common=[];
    for (const file of new Set(names)) {
        if (separate?.({task,file})) solo.push([file]);
        else common.push(file);
    }
    const parts=Math.ceil(common.length/limit);
    const size=parts ? Math.ceil(common.length/parts) : 1;
    for (let i=0;i<common.length;i+=size) solo.push(common.slice(i,i+size));
    return solo;
}
