// train-eta.js — оценка ETA для вагонов поезда: не обещание, а прогноз по прошлым вагонам.
//
// Чистые правила: на вход деревья и прогоны страницы, на выход минуты. Вагон в staging — 0, готов но не влит — ждёт
// median влива, выдан агенту — остаток медианы работы, ещё в депо — очередь из медиан. Если истории нет — грубая
// оценка 40 минут на вагон и 5 минут на влив, и это честно написано в подсказке.

export const DEFAULT_WAGON_MIN = 40;
export const DEFAULT_MERGE_MIN = 5;

/** Медиана: прогноз не должен прыгать от одного выброса. */
export function median(xs) {
    const a = (xs || []).map(Number).filter(Number.isFinite).sort((x, y) => x - y);
    if (!a.length)
        return null;
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** «~ 18 мин», «~ 2 ч 10 мин», «<1 мин» — как читает человек. */
export function etaText(min) {
    const n = Number(min);
    if (!Number.isFinite(n) || n <= 0)
        return "";
    if (n < 1)
        return "<1 мин";
    if (n < 60)
        return "~ " + Math.round(n) + " мин";
    const h = Math.floor(n / 60), m = Math.round(n % 60);
    return "~ " + h + " ч" + (m ? " " + m + " мин" : "");
}

/** Сколько минут в среднем идёт вагон от выдачи агенту до готовности — по прошлым вагонам всех поездов. */
export function wagonMedian(trees, fallback = DEFAULT_WAGON_MIN) {
    const xs = [];
    for (const t of trees || [])
        for (const w of t.wagonsView || []) {
            const a = Number(w.times && w.times.issuedAt), b = Number(w.times && w.times.doneAt);
            if (a > 0 && b >= a)
                xs.push((b - a) / 60000);
        }
    return median(xs) ?? fallback;
}

/** Сколько минут идёт влив в staging — по прошлым удачным вливам. */
export function mergeMedian(jobs, fallback = DEFAULT_MERGE_MIN) {
    const xs = (jobs || [])
        .filter((j) => j && j.task === "merge" && j.status === "ok" && j.startedAt && j.endedAt && j.endedAt >= j.startedAt)
        .map((j) => (j.endedAt - j.startedAt) / 60000);
    return median(xs) ?? fallback;
}

/**
 * ETA одного вагона в минутах от «сейчас».
 * position — место в очереди поезда (0 — головной); нужно только для ещё не выданных.
 */
export function wagonEta(w, { now = Date.now(), wagonMin = DEFAULT_WAGON_MIN, mergeMin = DEFAULT_MERGE_MIN, position = null } = {}) {
    if (!w)
        return null;
    if (w.state === "staging" || (w.times && w.times.mergedAt))
        return 0;
    const t = w.times || {};
    if (t.doneAt)
        return mergeMin;
    if (t.issuedAt)
        return Math.max(0, wagonMin - (now - Number(t.issuedAt)) / 60000) + mergeMin;
    if (position != null)
        return wagonMin * (Number(position) + 1) + mergeMin;
    return null;
}

/** ETA всего поезда — самый поздний живой вагон. */
export function trainEta(t, opts = {}) {
    const list = (t && t.wagonsView ? t.wagonsView : [])
        .map((w, i) => wagonEta(w, { ...opts, position: i }))
        .filter((n) => n != null && n > 0);
    return list.length ? Math.max(...list) : null;
}
