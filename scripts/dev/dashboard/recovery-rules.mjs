// Автоматический повтор нужен только для воспроизводимой проверки. Операции записи никогда не переигрываем.
export function checkOnly(j, stations) {
    return !!j && !j.pipeline && !j.train && !j.splitOf && !j.fullRun && !j.baseline && !j.accBatch &&
        !/^(?:commit|merge|release|deploy|accept|slot-|train|review)/.test(j.task) &&
        (j.task === "build" || [...stations.tests, ...stations.guards, ...(stations.beforeBuild || [])].includes(j.task));
}

export function technicalRetry(j, stations) {
    return checkOnly(j, stations) && j.status === "fail" && !j.infra && !j.retryOf && !j.envRetryOf && !j.cancelled &&
        ["network", "prepare"].includes(j.envFail) && !/assertionerror|expected:|received:|\bFAIL\s+\S+\.(spec|test)\./i.test(j.summary || "");
}

export function restoreReason(j, tree, wave) {
    if (!tree || tree.archived || tree.readOnly || tree.kind !== "slot" || tree.epic !== j.pausedEpic) return "слот недоступен";
    if (tree.plannedBranch !== j.pausedBranch) return "ветка изменилась";
    if ((j.pausedWave || "") !== (wave || "")) return "вагон сменился";
    return "";
}

// Строгий автопоезд сам восстановит нужную станцию в текущем порядке.
export const restoreViaChain = (j, tree, strict) =>
    !!(strict && tree?.kind === "slot" && !tree.readOnly && j?.auto && !j.pipeline && !j.splitOf && !j.baseline);
