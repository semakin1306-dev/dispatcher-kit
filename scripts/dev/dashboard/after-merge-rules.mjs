// after-merge-rules.mjs — чистые правила соседних наборов после влива (stations.afterMerge): какие наборы гонять на
// staging после влива ветки или поезда и что сказать владельцу влитой волны, если набор красный. Станции слота гоняют
// только свои спеки; демо-покрытие, справку, эталоны и селф-тесты гардов ловил только полный прогон (ночь 27.11).
import { matchAny } from "./tasks.mjs";

/** Наборы после влива, которые задевают тронутые вливом файлы: без paths — всегда, с paths — если тронут хоть один путь. */
export function afterMergePlan(entries = [], files = []) {
    return entries.filter((e) => !(e.paths || []).length || files.some((f) => matchAny(f, e.paths)));
}

/** Письмо владельцу влитой волны: красный соседний набор на staging после его влива. */
export function afterMergeRedText({ label, input = "", jobId, log = "", branches = [], specs = [] }) {
    return "[Диспетчерская] После влива " + (branches.join(", ") || "ветки") + " в staging соседний набор «" + label + (input ? " " + input : "") +
        "» на staging КРАСНЫЙ (прогон " + jobId + (log ? ", лог " + log : "") + ")." +
        (specs.length ? "\nУпавшие:\n" + specs.slice(0, 20).map((f) => "- " + f).join("\n") : "") +
        "\nСтанции волны этот набор не гоняют (демо-покрытие, справка, эталоны, селф-тесты гардов), поэтому его поймали только сейчас." +
        " Разбери: если упало из-за правки твоей волны — почини доделкой в своей ветке (коммит с той же строкой Wave), проверки поставит диспетчерская;" +
        " если не твоё — ответь одной строкой, чьё, оркестратор решит.";
}

// Ждём окончания серии вливов. Адрес задания всегда полный SHA staging.
// Отмена владельцем и красный итог завершают попытку на данном коммите.
export const AFTER_MERGE_DELAY = 60_000;
export const commitSha = value => typeof value==="string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);

export function regressionBatch(jobs, now=Date.now()) {
    const pending=jobs.filter(j=>j.task==="merge" && j.status==="ok" && !j.cancelled && j.regressionPending);
    if (!pending.length || pending.some(j=>now<j.regressionPending.at+AFTER_MERGE_DELAY ||
        now<j.regressionPending.retryAt)) return [];
    return pending;
}

export function regressionRoute({sha,run,full,neighbors,preparing=false}) {
    if (!commitSha(sha) || preparing || run?.paused) return "wait";
    if (run?.sha===sha && !run.prepOnly && (!run.rerunOf || run.coveredTotal || run.status==="cancelled"))
        return "existing";
    if (run?.status==="running") return "wait";
    return full ? "full" : neighbors ? "neighbors" : "off";
}
