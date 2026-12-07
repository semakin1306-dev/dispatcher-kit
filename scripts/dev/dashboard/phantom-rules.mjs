// phantom-rules.mjs — фантомная станция: «Регресс» или «Ревью» висят в очереди/идут, а прогона на этом коде нет.
// Владелец 06.12: станция «Регресс» держала четыре готовых вагона 9 ч 46 мин, пока ждали ответа владельца на влив.
// Такое снимаем сами, не спрашивая: станция становится stale, автопоезд поставит её заново, когда код двинется.
// Лист без импортов — его проверяет node --test phantom-rules.test.mjs.
export const PHANTOM_QUEUE_MIN = 20;
export const PHANTOM_RUN_MIN = 45;
export const PHANTOM_TASKS = ["review", "regress"];
export const PHANTOM_LIVE = ["queued", "waiting", "running"];

/**
 * Пора снять прогон как фантомный. queued/waiting дольше queueMin — станция держит место без прогона;
 * running дольше runMin без вывода — процесс завис или потерян. → { phantom, why }.
 */
export function phantomJob(j, { now = Date.now(), queueMin = PHANTOM_QUEUE_MIN, runMin = PHANTOM_RUN_MIN } = {}) {
    if (!j || !PHANTOM_TASKS.includes(j.task) || !PHANTOM_LIVE.includes(j.status))
        return { phantom: false, why: "" };
    if (j.status === "running") {
        const since = Math.max(Number(j.startedAt) || 0, Number(j.lastOutAt) || 0), min = Math.round((now - since) / 60000);
        if (!since || min < runMin)
            return { phantom: false, why: "" };
        return { phantom: true, why: "«" + j.task + "» " + j.id + " идёт " + min + " мин без вывода — фантомная станция" };
    }
    const since = Number(j.queuedAt) || Number(j.startedAt) || 0, min = Math.round((now - since) / 60000);
    if (!since || min < queueMin)
        return { phantom: false, why: "" };
    return { phantom: true, why: "«" + j.task + "» " + j.id + " в очереди " + min + " мин без прогона — фантомная станция" };
}
