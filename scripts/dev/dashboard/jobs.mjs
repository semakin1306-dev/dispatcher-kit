// jobs.mjs — список прогонов (S.jobs) и счётчик их номеров (S.seq): единственный модуль, который их меняет. Остальные
// читают jobList().
import { pendingCandidates } from "./auto-merge-rules.mjs";
import { S } from "./state.mjs";
import { jobNum } from "./config.mjs";
import { INFRA_TRIES } from "./host-health.mjs";

export const jobList = () => S.jobs;

export const addJob = (job) => {
    S.jobs.push(job);
};

export const withinRestoreWindow = (job, now = Date.now()) =>
    !!job.pausedAt || now - (job.queuedAt || 0) <= 6 * 3600e3;

// Окно истории не ограничивает незаконченные действия. Сохраняем также
// последующие прогоны этого слота: они могут отменить устаревшее замечание.
export const keepLastJobs = (n, cards = [], seen) => {
    const cutoff = S.jobs.length - n;
    if (cutoff <= 0) return;
    const pending = new Set(cards.filter(c => c.kind === "result").flatMap(c => c.jobs || []));
    // Последний нерешённый отказ на слот переживает обрезку истории.
    // Сравнение пары ревизий перед автовливом делает failedCandidate.
    const candidates = pendingCandidates(S.jobs);
    const slots = new Set(), now = Date.now();
    S.jobs = S.jobs.filter((j,i) => {
        // Для общего регресса достаточно самого заказа. Не держим всю историю
        // staging за ожидающим вливом при долгой паузе эпика.
        if (i >= cutoff || j.regressionPending || candidates.get(j.slot)===j) return true;
        const interrupted = j.bootInterrupted || (j.infra && (j.infraTry || 0) < INFRA_TRIES);
        const retry = !j.requeued && (j.retryAt || j.pausedAt || (interrupted && withinRestoreWindow(j,now)));
        if ((!j.reported && (j.resultPending || j.reviewPending || pending.has(j.id))) ||
            retry || ["running","waiting","queued"].includes(j.status))
            slots.add(j.tree);
        if (slots.has(j.tree)) return true;
        seen?.delete(j.id);
        return false;
    });
};

export const nextSeq = () => ++S.seq;

export function loadJobs(list) {
    S.jobs = list;
    S.seq = S.jobs.reduce((m, j) => Math.max(m, jobNum(j)), 0);
}
