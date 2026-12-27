// Автоматический повтор нужен только для воспроизводимой проверки. Операции записи никогда не переигрываем.
export function checkOnly(j, stations) {
    return !!j && !j.pipeline && !j.train && !j.splitOf && !j.fullRun && !j.baseline && !j.accBatch &&
        !/^(?:commit|merge|release|deploy|accept|slot-|train|review)/.test(j.task) &&
        (j.task === "build" || [...stations.tests, ...stations.guards, ...(stations.beforeBuild || [])].includes(j.task));
}

export function technicalRetry(j, stations) {
    return checkOnly(j, stations) && j.status === "fail" && !j.infra && !j.factoryError && !j.retryOf && !j.envRetryOf && !j.cancelled &&
        !j.force && !j.quarantine && !j.dry && !j.skipped && !j.timedOut && !j.hung &&
        ["network", "prepare"].includes(j.envFail) && !/assertionerror|expected:|received:|\bFAIL\s+\S+\.(spec|test)\./i.test(j.summary || "");
}

// Повторяется одна проверка, а не вся станция. Метка привязана к исходному
// прогону и сохраняется в журнале вплоть до фактической постановки повтора.
export function scheduleTechnical(j, stations, tree, wave, now = Date.now()) {
    if (!technicalRetry(j, stations) || !j.auto || !j.fpStart || j.fpStart !== j.fpEnd ||
        j.factoryStart && j.factoryEnd !== j.factoryStart || j.retryAt || j.requeued ||
        tree?.kind !== "slot" || tree.readOnly || tree.archived || !tree.plannedBranch ||
        j.epic !== tree.epic || wave && j.factoryWave && j.factoryWave !== wave) return false;
    Object.assign(j, {pausedEpic:tree.epic, pausedBranch:tree.plannedBranch, pausedWave:wave, retryAt:now+15000});
    return true;
}

export function technicalState(t, jobs) {
    if (!t?.fp || !t.exists || t.readOnly || t.verdict?.merged) return;
    const seen = new Set();
    for (let i=jobs.length-1;i>=0;i--) {
        const j=jobs[i];
        if (j.tree!==t.key || j.splitOf || j.baseline || j.quarantine || j.dry || j.skipped || j.cancelled ||
            j.fpStart!==t.fp || j.fpEnd!==t.fp || (j.factoryWave && j.factoryWave!==(t.wagon || t.wave))) continue;
        const scope=JSON.stringify([j.task,j.input || ""]);
        if (seen.has(scope)) continue;
        seen.add(scope);
        if (!j.auto || !j.envFail || j.status!=="fail") continue;
        if (j.retryAt && !j.requeued) return {job:j,waiting:true};
        if (j.restoreError || j.envRetryOf || j.preflightStop || j.factoryError) return {job:j,waiting:false};
    }
}

export function restoreReason(j, tree, wave) {
    if (!tree || tree.archived || tree.readOnly || tree.kind !== "slot" || tree.epic !== j.pausedEpic) return "слот недоступен";
    if (tree.plannedBranch !== j.pausedBranch) return "ветка изменилась";
    if ((j.pausedWave || "") !== (wave || "")) return "вагон сменился";
    return "";
}

// Строгий автопоезд сам восстановит нужную станцию в текущем порядке.
export const restoreViaChain = (j, tree, strict) =>
    !!(strict && tree?.kind === "slot" && !tree.readOnly && j?.auto && !j.retryAt && !j.pipeline && !j.splitOf && !j.baseline);

// Предлагаем ещё одну попытку по последнему не переданному автору отказу.
// После нажатия сервер повторяет проверку по свежему снимку и журналу.
export function reviewRenewal(t,balance,jobs) {
    const id=balance?.review?.renewable, wave=(t?.wagon || t?.wave)?.toUpperCase();
    if (!id || !wave || t.kind!=="slot" || !t.exists || t.archived || t.readOnly || t.verdict?.merged || t.planError ||
        !t.fp || !t.reviewScope || !t.review || t.review.reported || t.review.disputed ||
        !t.stages?.some(s=>s.id==="review" && !s.done) || balance.turns>=balance.maxTurns ||
        balance.repair?.missing || balance.review.available<balance.review.need) return;
    const j=jobs.findLast(x=>x.tree===t.key && x.task==="review");
    // Уточнение задания сохраняет доступ к замечаниям по тому же коду и базе.
    // Кнопка привязана к новому плану. Зачёт ревью проверяется отдельно.
    const updated=!t.review.fresh && t.review.pendingFeedback && j?.reviewScope && j.reviewScope!==t.reviewScope &&
        t.review.feedbackBase && t.review.feedbackBase===j.audit?.base;
    if (!updated && (!t.review.fresh || j?.reviewScope!==t.reviewScope)) return;
    if (!j || j.id!==t.review.jobId || !j.auto || !j.requiresFlash || j.status!=="fail" || j.reported ||
        !j.reviewPending || j.cancelled || j.epic!==t.epic || j.reviewWave?.toUpperCase()!==wave ||
        j.fpStart!==t.fp || j.fpEnd!==t.fp || j.reviewDocs!==t.reviewDocs || j.review?.verdict!==t.review.verdict ||
        !["ВОПРОСЫ","ПРОТИВ"].includes(t.review.verdict) || (j.flashOnly ? j.flashReservation : j.reviewReservation)!==id) return;
    const {flashLimit,astraLimit}=balance.review.targets;
    return {epic:t.epic,key:t.key,wave,id,job:j.id,flashLimit,astraLimit,...(updated ? {scope:t.reviewScope} : {})};
}
