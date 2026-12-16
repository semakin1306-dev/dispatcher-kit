// turn-rules.mjs — чистые правила повтора оборванного хода агента (agents.mjs).
//
// Класс ошибки решает, чего ждать: сеть — короткая пауза, лимит провайдера — длинная (иначе шесть слотов
// бьются в 429 одновременно), баланс — не повторять вовсе, а звать владельца: 03.12 19:02–19:14 и 04.12 09:23–09:28
// обвал 429/402 положил все слоты и оркестратора, а повторы только повторяли шторм.

export const FAIL_KINDS = ["cancel", "balance", "rate", "network", "other"];

/** Класс ошибки рантайма: отмена — не сбой, баланс — не повторять, лимит — ждать, сеть — короткая пауза. */
export function failKind(why) {
    const s = String(why || "");
    if (/cancel|interrupt|abort|отмен|прерв|останов/i.test(s))
        return "cancel";
    if (/INSUFFICIENT_BALANCE|insufficient[_ ]?balance|\bHTTP\s+402\b|нет средств|баланс/i.test(s))
        return "balance";
    if (/\bHTTP\s+429\b|rate[_ -]?limit|concurrency limit|too many requests|лимит запросов/i.test(s))
        return "rate";
    if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|TLS|socket|network|сеть|соединени/i.test(s))
        return "network";
    return "other";
}

/** Паузы по классу: у лимита они длиннее сетевых — провайдер просит подождать, а не долбить. */
export const FAIL_PAUSES = {
    network: [30e3, 2 * 60e3],
    rate: [60e3, 5 * 60e3, 15 * 60e3],
    other: [30e3, 2 * 60e3],
    balance: [],
    cancel: [],
};

/**
 * Что делать после оборванного хода: повтор с номером попытки, длинная пауза (баланс) или тревога.
 * → { try, retryIn? , escalate?, pause?, kind }.
 */
export function turnFailPlan(fails, kind = "other") {
    const n = Math.max(1, Number(fails) || 1), k = FAIL_KINDS.includes(kind) ? kind : "other";
    if (k === "balance")
        return { try: n, pause: true, escalate: true, kind: k };
    if (k === "cancel")
        return { try: n, kind: k };
    const pauses = FAIL_PAUSES[k] || FAIL_PAUSES.other;
    if (n <= pauses.length)
        return { try: n, retryIn: pauses[n - 1], kind: k };
    return { try: n, escalate: true, kind: k };
}

/** Разброс повтора: шесть слотов после общего обвала не должны стартовать в одну секунду. */
export function retryJitter(key, ms, rand = Math.random) {
    const base = Math.max(0, Number(ms) || 0);
    if (!base)
        return 0;
    return Math.round(base + Math.min(15e3, base / 4) * rand()) + (String(key || "").length * 137 % 1000);
}
