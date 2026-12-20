// balancer.mjs — балансировщик ролей: у каждой роли есть основная модель (обычно бесплатная) и резервная
// (платная). Пока бесплатная работает — платим ноль; упёрлись в лимит — та же работа повторяется на резерве,
// и в лог пишется, что сработал резерв. Связка задаётся в конфиге проекта: `agent.fallbacks[роль]`.
import { PROJECT } from "../slots.mjs";

/** Признаки того, что модель отказала не по существу задачи, а по квоте/тарифу: тогда есть смысл повторить на резерве. */
export const LIMIT_RE = /free[- ]?limit|FreeUsageLimit|usage limit|insufficient[_ ]?balance|\bHTTP(?:\/\d[.\d]*)?\s+(?:402|429)\b|quota[_ ]+exceeded|rate[_ -]limit/i;

/** Когда в этом процессе последний раз видели отказ по лимиту: чтобы не начинать заведомо провальный заход. */
let LIMIT_AT = 0;
export const markFreeLimit = (now = Date.now()) => { LIMIT_AT = now; };
/** Лимит был недавно (за `ms`) — бесплатную модель лучше не трогать, сразу резерв. */
export const freeLimitRecent = (ms = 30 * 60e3, now = Date.now()) => LIMIT_AT > 0 && now - LIMIT_AT < ms;
/** Модель тарифного слоя «бесплатно» — по имени провайдера/модели. */
export const isFreeModel = (m) => /-free$|\/.*-free\b/.test(String(m || ""));

/** Ответ/ошибка говорят о лимите, а не о качестве работы. */
export function isLimitError(text) {
    return LIMIT_RE.test(String(text || ""));
}

/** Резерв роли: сначала у эпика, потом общий. Пусто — резерва нет. */
export function fallbackModel(role, epic = {}) {
    const f = (epic && epic.fallbacks) || {};
    const g = (PROJECT.agent && PROJECT.agent.fallbacks) || {};
    const v = typeof f[role] === "string" && f[role].trim() ? f[role].trim() : "";
    return v || (typeof g[role] === "string" ? g[role].trim() : "");
}

/** Цепочка кандидатов роли: основная модель и, если задан, резерв. Пустые выкидываются. */
export function chainFor(role, primary, epic = {}) {
    const out = [];
    for (const m of [primary, fallbackModel(role, epic)]) if (m && !out.includes(m)) out.push(m);
    return out;
}

/**
 * Повторить разовый запуск на резерве, если основная модель упёрлась в лимит.
 * `run(model)` возвращает `{ ok, text, err }`, как runOnce/runVisual. Первый же успех или отказ
 * «по существу» (не лимит) останавливает цепочку: резерв — страховка от квоты, а не от плохого ответа.
 * @returns {Promise<{ result: object, model: string, usedFallback: boolean, tried: string[] }>}
 */
export async function runWithFallback({ role, primary, epic = {}, run, useDefault = false }) {
    const chain = chainFor(role, primary, epic);
    if (useDefault && !primary) chain.unshift("");
    const tried = [];
    let last = { ok: false, text: "", err: "нет модели" };
    for (const model of chain) {
        tried.push(model);
        const result = await run(model);
        last = result || last;
        if (result && result.ok) return { result, model, usedFallback: tried.length > 1, tried };
        if (result?.acted || !isLimitError(result?.err)) break; // отказ по делу — резерв не нужен
    }
    return { result: last, model: tried[tried.length - 1] || primary, usedFallback: tried.length > 1, tried };
}

// Окна подписки независимы. Остаток недельного окна не снимает исчерпанный часовой лимит.
export function limitUntil(windows, now = Date.now()) {
    let until = 0;
    for (const w of windows?.values() || []) {
        if (["limited", "rejected"].includes(w.status) && Number.isFinite(w.resetsAt) && w.resetsAt > now)
            until = Math.max(until, w.resetsAt);
    }
    return until;
}
