// agent-settings-rules.js — чистые правила окна «Настройки»: какие провайдеры есть у харнеса, какие модели
// предлагать роли и что оставить выбранным после смены харнеса/провайдера. Лист без импортов — его же проверяет
// node --test (agent-settings-rules.test.mjs).

/** Модели к одному виду [{ id, label }]: сервер отдаёт либо объекты, либо строки. */
function normModels(list) {
    if (!Array.isArray(list))
        return [];
    return list
        .filter(Boolean)
        .map((m) => (typeof m === "string" ? { id: m, label: m } : { id: String(m.id ?? ""), label: String(m.label ?? m.id ?? "") }))
        .filter((m) => m.id !== "");
}

/**
 * Провайдеры, между которыми выбирает человек: они есть только у acp (провайдер — часть его конфигурации).
 * У claude и codex провайдера нет: их модели заданы самим харнесом.
 */
export function providersForHarness(providers, harnessId) {
    if (harnessId !== "acp")
        return [];
    return Array.isArray(providers) ? providers.filter(Boolean) : [];
}

/**
 * Что показать в поле модели роли:
 *   acp    — модели выбранного провайдера (селект);
 *   claude — модели из models.claude (селект);
 *   codex  — списка нет, свободный ввод.
 * state — ответ GET /api/agent-settings: { providers, models, … }.
 */
export function modelsFor(state, harnessId, providerId) {
    const st = state || {};
    if (harnessId === "codex")
        return { kind: "input", options: [] };
    if (harnessId === "acp") {
        const p = providersForHarness(st.providers, "acp").find((x) => x.id === providerId);
        return { kind: "select", options: normModels(p && p.models) };
    }
    return { kind: "select", options: normModels((st.models || {})[harnessId]) };
}

/**
 * Модель роли после смены харнеса или провайдера: остаётся выбранное в форме (selected), если оно есть в новом
 * списке; иначе — сохранённое в настройке (prev), если оно там есть; иначе первая модель списка, а пустой список
 * даёт "" (у codex списка нет — человек впишет модель сам). У необязательной роли первую модель не выбираем.
 * next — список [{ id, label }] или строк.
 */
export function mergeModels(prev, next, selected, optional = false) {
    const ids = normModels(next).map((m) => m.id);
    for (const v of [selected, prev])
        if (v != null && v !== "" && ids.includes(String(v)))
            return String(v);
    return optional ? "" : ids[0] || "";
}

/** Свободный ввод Codex сохраняет модель из конфига без сверки с каталогом. */
export function configuredModel(harness, options, value, optional = false) {
    return harness === "codex" ? String(value ?? "") : mergeModels(value, options, value, optional);
}

/** Предупреждение о ключе провайдера: «нужен POLZA_AI_API_KEY», иначе пусто. */
export function warnForProvider(provider) {
    const env = provider && provider.requiresEnv;
    if (!env)
        return "";
    return "нужен " + (Array.isArray(env) ? env.join(", ") : String(env));
}

/** Провайдер, которым идёт маршрут: первый элемент JSON-массива; `deepseek-official` в окне — `deepseek`. */
export function providerOfRoute(routeText) {
    try {
        const v = JSON.parse(String(routeText || ""));
        const id = Array.isArray(v) && typeof v[0] === "string" ? v[0] : "";
        return id === "deepseek-official" ? "deepseek" : id;
    }
    catch {
        return "";
    }
}

/** Провайдер для селекта: названный, если он есть в списке, иначе первый (пустой список — как есть). */
export function pickProvider(providers, id) {
    const list = Array.isArray(providers) ? providers.filter(Boolean) : [];
    return list.some((p) => p.id === id) ? id : list.length ? list[0].id : String(id || "");
}

/** Модели провайдера по его id: [{ id, label }]. */
export function modelsOfProvider(providers, providerId) {
    const p = (Array.isArray(providers) ? providers : []).find((x) => x && x.id === providerId);
    return normModels(p && p.models);
}
