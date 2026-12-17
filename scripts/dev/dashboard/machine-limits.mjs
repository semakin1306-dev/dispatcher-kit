// Настройки меняют только выдачу новых мест. Брони работающих процессов остаются
// у планировщика до release, даже когда новый предел ниже текущей нагрузки.
import { isDeepStrictEqual } from "node:util";
import { readJson, writeAtomicSync } from "./store.mjs";

function values(m) {
    const lanes = {};
    for (const [lane, b] of Object.entries(m.budget || {})) {
        lanes[lane] = { runners: m.laneMax?.[lane] ?? m.workers, total: b.total, per: b.per, max: b.max };
    }
    return { workers: m.workers, lanes };
}

function check(v, defaults) {
    const valid = n => Number.isSafeInteger(n) && n >= 1 && n <= 256;
    if (!valid(v?.workers) || !v.lanes || Array.isArray(v.lanes) || typeof v.lanes !== "object")
        throw new Error("Число мест должно быть целым от 1 до 256.");
    if (Object.keys(v.lanes).length !== Object.keys(defaults.lanes).length)
        throw new Error("Список дорожек изменился. Обновите страницу.");
    const lanes = {};
    for (const lane of Object.keys(defaults.lanes)) {
        const { runners, total, per, max } = v.lanes[lane] || {};
        if (![runners, total, per, max].every(valid) || runners > v.workers || runners > total)
            throw new Error("Раннеров не может быть больше, чем мест или воркеров. Все значения от 1 до 256.");
        if (per > max || max > total)
            throw new Error("Проверьте пределы воркеров: при очереди ≤ одиночный запуск ≤ всего.");
        lanes[lane] = { runners, total, per, max };
    }
    return { workers: v.workers, lanes };
}

export function machineLimits(machines, file, refresh, warn = console.warn) {
    const defaults = Object.fromEntries(Object.entries(machines).map(([id,m]) => [id, values(m)]));
    let saved = Object.create(null);
    function apply(id, v) {
        const m = machines[id];
        m.workers = v.workers;
        for (const [lane, {runners, total, per, max}] of Object.entries(v.lanes)) {
            (m.laneMax ??= {})[lane] = runners;
            Object.assign(m.budget[lane], { total, per, max });
        }
        refresh(id);
    }
    if (file) {
        const data = readJson(file, {}) ?? {};
        for (const [id, raw] of Object.entries(data)) {
            if (!Object.hasOwn(defaults,id)) continue;
            try { saved[id] = check(raw, defaults[id]); }
            catch (e) { warn("Лимиты " + id + ": " + e.message); continue; }
            apply(id, saved[id]);
        }
    }
    function view(id) {
        return { ...values(machines[id]), changed: Object.hasOwn(saved,id) };
    }
    function update({ id, limits, reset, previous }) {
        if (typeof id !== "string" || !Object.hasOwn(defaults,id)) throw new Error("Неизвестная машина");
        if (!isDeepStrictEqual(previous, view(id))) throw new Error("Лимиты уже изменены. Обновите страницу.");
        const v = reset === true ? defaults[id] : check(limits, defaults[id]);
        const next = { ...saved, [id]: v };
        if (reset === true) delete next[id];
        if (file) writeAtomicSync(file, JSON.stringify(next, null, 2) + "\n", {mode:0o600});
        saved = next;
        apply(id,v);
        return view(id);
    }
    return { view, update };
}
