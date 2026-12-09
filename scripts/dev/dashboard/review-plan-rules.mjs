// review-plan-rules.mjs — сколько и как ревьюить: бюджет по размеру, второй голос только по делу, vision только с экранами.
// Чистые правила без файлов, сети и моделей — чтобы поведение ревью было проверяемым.
//
// Разбор 241 ревью 09.12: медиана 5,5 мин, p90 18,1; Claude 0,4 мин, DeepSeek 11,9–15,8; B воздержался 100/116,
// V — 0/116. Поэтому маленький дифф — короткий бюджет, второй голос — только на «ВОПРОСЫ/ПРОТИВ» или риск,
// vision — только если в патче есть экранные маршруты и первый голос не «ЗА».

/** До какого размера диффа (знаков) ревью считается малым. */
export const FAST_DIFF_MAX = 1500;
/** Потолки времени: малый — 10 минут, большой — 20 (вместо одного 30-минутного). */
export const FAST_TIMEOUT_MS = 10 * 60e3;
export const DEEP_TIMEOUT_MS = 20 * 60e3;
/** Сколько ходов давать ревьюеру: 30 достаточно для точечных чтений, 60 — повод ходить по дереву. */
export const REVIEW_MAX_TURNS = 30;

/** Риск, при котором второй голос нужен даже на «ЗА»: деньги, права, схема, секреты, арендаторы. */
export const REVIEW_RISKY_RE = new RegExp([
    "(^|/)(migrations?|migrations)/", "\\.sql\\b", "payment", "payout", "billing", "money", "wallet",
    "auth", "permission", "access", "secret", "crypto", "token", "tenant", "owner_id", "organization_id",
].join("|"), "i");

/** Бюджет одного ревью: { tier, maxTurns, timeoutMs, fast }. */
export function reviewBudget(size = 0, { fastMax = FAST_DIFF_MAX, fastMs = FAST_TIMEOUT_MS, deepMs = DEEP_TIMEOUT_MS, turns = REVIEW_MAX_TURNS } = {}) {
    const n = Math.max(0, Number(size) || 0);
    return n <= fastMax
        ? { tier: "small", fast: true, maxTurns: turns, timeoutMs: fastMs }
        : { tier: "large", fast: false, maxTurns: turns, timeoutMs: deepMs };
}

/** Рискованный ли дифф: смотрим на пути/текст, а не на имя волны. */
export function reviewRisky(patch = "") {
    return REVIEW_RISKY_RE.test(String(patch || ""));
}

/** Вердикт из ответа ревьюера (последний в тексте), иначе пусто. */
export function reviewVerdict(text = "") {
    const ms = [...String(text || "").matchAll(/ВЕРДИКТ:\s*\**\s*(ЗА|ВОПРОСЫ|ПРОТИВ)/g)];
    return ms.length ? ms[ms.length - 1][1] : "";
}

/**
 * Нужен ли второй голос после ответа A. По умолчанию — только если A не «ЗА» или дифф рискованный.
 * secondOnGreen — исключение для проектов, где хотят два мнения всегда.
 */
export function secondOpinion({ firstVerdict = "", risky = false, secondOnGreen = false } = {}) {
    if (!firstVerdict)
        return true; // A не дал вердикта — второй голос нужен
    return secondOnGreen || risky || firstVerdict !== "ЗА";
}

/** Нужен ли vision: только если есть изменённые маршруты и первый голос не «ЗА». */
export function visualNeeded({ routes = [], firstVerdict = "" } = {}) {
    return Array.isArray(routes) && routes.length > 0 && firstVerdict !== "ЗА";
}

/** Оценка времени по истории того же размера/модели: медиана, но не меньше нижней границы. */
export function reviewEtaMs(history = [], size = 0, { minMs = 60e3 } = {}) {
    const pool = (history || []).filter((x) => x && x.dur > 0).map((x) => x.dur).sort((a, b) => a - b);
    if (!pool.length)
        return 0;
    const median = pool[Math.floor(pool.length / 2)];
    return Math.max(minMs, Math.round(median));
}
