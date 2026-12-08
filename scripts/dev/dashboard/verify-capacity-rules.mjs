// verify-capacity-rules.mjs — предел не агентов, а проверки: когда новый слот только добавит очередь в приёмку.
// Чистые правила; значения приходят из снимка (слоты, приёмка, выкат).
//
// Зачем. 08.12: 8 слотов производят волны, а стенд и приёмка — один общий последовательный ресурс. Ещё слоты
// увеличивают WIP и очередь приёмки, а не число релизов. Правило отвечает: пускать ли новый слот сейчас.

/** Порог очереди приёмки, после которого новый слот ждёт (волн, ещё не получивших вердикт). */
export const ACCEPT_BACKLOG_MAX = 8;
/** Порог ручных пунктов, после которого новый слот ждёт (сумма по волнам). */
export const MANUAL_BACKLOG_MAX = 20;

/**
 * Можно ли поднимать новый слот.
 * activeSlots — сколько агентов слотов уже работает; slotLimit — предел проекта/дома;
 * accepting/deploying — занят ли единственный канал проверки;
 * waitingAcceptance — волн без вердикта; waitingManual — ручных пунктов в очереди;
 * urgent — срочная волна (экспресс), ей разрешаем одну вне очереди.
 * → { ok, why, level, load } — level: free | busy | queue.
 */
export function slotStartCapacity({
    activeSlots = 0,
    slotLimit = Infinity,
    accepting = false,
    deploying = false,
    waitingAcceptance = 0,
    waitingManual = 0,
    maxAcceptance = ACCEPT_BACKLOG_MAX,
    maxManual = MANUAL_BACKLOG_MAX,
    urgent = false,
} = {}) {
    const active = Number(activeSlots) || 0, limit = Number(slotLimit) || Infinity;
    const load = Math.max(
        Math.min(1, (Number(waitingAcceptance) || 0) / Math.max(1, maxAcceptance)),
        Math.min(1, (Number(waitingManual) || 0) / Math.max(1, maxManual)),
    );
    if (active >= limit)
        return { ok: false, level: "queue", load, why: "предел агентов слотов: " + active + " из " + limit };
    if (deploying && !urgent)
        return { ok: false, level: "busy", load, why: "идёт выкат стенда — новый слот подождёт" };
    if ((Number(waitingAcceptance) || 0) >= maxAcceptance && !urgent)
        return { ok: false, level: "queue", load, why: "очередь приёмки " + waitingAcceptance + " волн (порог " + maxAcceptance + ")" };
    if ((Number(waitingManual) || 0) >= maxManual && !urgent)
        return { ok: false, level: "queue", load, why: "ручных пунктов в очереди " + waitingManual + " (порог " + maxManual + ")" };
    if (urgent && (accepting || deploying))
        return { ok: true, level: "busy", load, why: "срочная волна: одна вне очереди, проверка продолжается" };
    if (accepting)
        return { ok: true, level: "busy", load, why: "приёмка идёт, но очередь не перегружена — работать можно" };
    return { ok: true, level: "free", load, why: "проверка не перегружена" };
}

/** Подпись для страницы: «проверка загружена на N%». */
export const capacityText = (r) => "проверка " + Math.round((r && r.load ? r.load : 0) * 100) + "% · " + ((r && r.why) || "");
