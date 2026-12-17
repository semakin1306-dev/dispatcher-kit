// station-rules.mjs — как читается путь вагона по станциям: где он сейчас, что пройдено раньше, что снято вручную
// (04.12.2026, владелец: «странно прописываются станции при возвращении назад, может надо как-то иначе показывать,
// что тест вернулся назад»).
//
// Зачем отдельный модуль: правило «вагон вернулся назад» — это не вёрстка, а смысл. Когда агент правит код после
// пройденных проверок (правки по ревью), указатель возвращается на «Код», а отметки «Тесты», «Ревью», «Коммит»
// остаются зелёными с прошлого круга. Читается это как «всё пройдено, но стоим на Коде» — то есть как поломка.
// Теперь такие станции помечаются «пройдено раньше» (тусклая галочка и ↩), а снятые вручную — «снято вручную» (✕).
//
// Тесты: station-rules.test.mjs.

/** Станции, которые не считаются «текущей точкой» для указателя (план и красный тест — подготовка, не движение). */
export const LEAD_STAGES = ["plan", "red"];

/**
 * Мягкие станции: «правка их не касается — проверять нечего». Позади указателя они тоже не «пройдены раньше»:
 * у них нет проверки на прошлом круге, которую придётся повторять. Без этого списка «Откат» и «Тексты» висели
 * с ↩ у каждого вагона, который просто шёл вперёд.
 */
export const SOFT_STAGES = ["secrets", "copy", "a11y", "perf", "migrations", "rollback"];

/**
 * Разметка станций для страницы.
 * stages — как их отдаёт сервер: [{ id, label, done, source, hint }] в порядке пути.
 * cur — индекс текущей станции (0-based); -1 или >= stages.length — всё пройдено.
 * → [{ ...stage, behind, cancelled, pointer, stale }]:
 *   pointer — здесь стоит вагон сейчас;
 *   behind — станция пройдена, но раньше: вагон уже вернулся назад (правки после проверок);
 *   stale — то же, но только для проверок (то, что придётся прогнать заново);
 *   cancelled — снята вручную (source === "manual" и не done).
 */
export function stationMarks(stages = [], cur = -1) {
    const list = Array.isArray(stages) ? stages : [];
    const at = Number.isInteger(cur) ? cur : -1;
    return list.map((s, i) => {
        const pointer = at >= 0 && i === at && !s.done;
        const behind = !!s.done && !s.currentCheck && at >= 0 && i > at && !SOFT_STAGES.includes(s.id);
        const cancelled = s.source === "manual" && !s.done;
        return { ...s, pointer, behind, stale: behind && !LEAD_STAGES.includes(s.id), cancelled };
    });
}

/**
 * Что сказать про возврат: "" — вагон идёт вперёд, как обычно; иначе короткая фраза для подсказки и шапки.
 * cur — текущая станция (индекс), stages — путь.
 */
export function backText(stages = [], cur = -1) {
    const list = stationMarks(stages, cur);
    const curSt = list.find((x) => x.pointer);
    const behind = list.filter((x) => x.behind);
    if (!curSt || !behind.length)
        return "";
    return "вагон вернулся на «" + curSt.label + "»: станции после неё пройдены раньше, на прошлом круге";
}

/** Сколько станций пройдено раньше (для значка ↩ у вагона). */
export const behindCount = (stages = [], cur = -1) => stationMarks(stages, cur).filter((x) => x.behind).length;

/** Что показать в галочке станции: "✓" пройдено, "↩" пройдено раньше, "✕" снято вручную, "?" вопрос, "·" проверять нечего, "" пусто. */
export function stageGlyph(x) {
    if (!x)
        return "";
    if (x.cancelled)
        return "✕";
    if (x.behind)
        return "↩";
    if (x.done && x.optional)
        return "·";
    if (x.done)
        return "✓";
    if (x.q)
        return "?";
    return "";
}

/** Подсказка станции с учётом возврата и ручного снятия. */
export function stageHint(x, curLabel = "") {
    if (!x)
        return "";
    if (x.cancelled)
        return "снято вручную" + (x.hint ? " · " + x.hint : "");
    if (x.optional)
        return "проверять нечего: " + (x.hint || x.label);
    if (x.behind)
        return "пройдено раньше" + (curLabel ? ", до возврата на «" + curLabel + "»" : "") + ": отметка относится к прошлому кругу — на нынешнем коде проверка ещё не шла";
    return x.hint || "";
}

// Между кодом и сборкой расположены проверки проекта в порядке запуска автопоезда.
export function nextEarlyCheck(t, tasks) {
    if (t.kind !== "slot" || t.readOnly || !t.hasCode || t.verdict?.merged || t.archived) return null;
    const steps = t.stages || [], code = steps.findIndex(s => s.id === "impl"), build = steps.findIndex(s => s.id === "build");
    if (code < 0 || build <= code) return null;
    const next = steps.slice(code + 1, build).find(s => !s.done && !s.optional);
    return next && Object.hasOwn(tasks, next.id) && !tasks[next.id].input ? next : null;
}

// Подсвечиваем каждую занятую станцию по фактической задаче.
export function stationActivity(t, jobs, stages, gates, tests, wave, tasks = {}, early = []) {
    const active = new Map(), ids = new Set(stages.map(x => x.id));
    const parents = new Map(jobs.filter(j => j.splitParent).map(j => [j.id, j]));
    const groups = new Set(gates.map(id => tasks[id]?.group).filter(Boolean));
    for (const j of jobs) {
        if (!["running", "queued", "waiting"].includes(j.status)) continue;
        if (j.splitParent && j.status === "running") continue;
        const source = parents.get(j.splitOf) || j;
        const accept = ["accept-run", "accept-shard"].includes(j.task) &&
            (j.accWaves || []).some(k => k === t.key || k === wave || k.endsWith("#" + wave));
        if (!accept && j.tree !== t.key && j.slot !== t.key) continue;
        const id = accept ? "accept" : j.task === "merge" ? "staging" : ids.has(j.task) || early.includes(j.task) ? j.task :
            gates.includes(j.task) || groups.has(tasks[j.task]?.group) ? "guards" :
            t.regress?.some(r => r.task === source.task && (r.input || "") === (source.input || "")) ? "regress" :
            tests.includes(j.task) || t.presets?.some(r => r.task === j.task) ? "tests" : "";
        if (!id) continue;
        const previous = active.get(id), list = [...(previous?.list || []), j];
        const first = list.find(x => x.status === "running") || list[0];
        active.set(id, { ...first, list, count: list.filter(x => x.status === "running").length });
    }
    return active;
}

// Вагон следует за работой. Порядок обязательных проверок от этого не меняется.
export function wagonPosition(stages, current, active) {
    for (const running of [true, false]) {
        const match = s => s && active.has(s.id) && (active.get(s.id).status === "running") === running;
        if (match(stages[current])) return current;
        const i = stages.findIndex(match);
        if (i >= 0) return i;
    }
    return current;
}

// Внеплановые проверки видны на линии лишь на время запуска. Список обязательных станций не меняем.
export function liveStations(stages, active, early = [], tasks = {}) {
    const order = [...early, "build", "guards", "tests", "review", "regress", "commit", "staging", "stand", "accept", "prod", "site"];
    const labels = { guards:"Гарды", tests:"Тесты", review:"Ревью", regress:"Регресс", build:"Сборка", staging:"В staging", accept:"Приёмка" };
    for (const id of early) labels[id] = tasks[id]?.label || id;
    const out = stages.slice();
    for (const id of order) {
        if (!active.has(id) || !labels[id] || out.some(s => s.id === id)) continue;
        const pos = out.findIndex(s => order.indexOf(s.id) > order.indexOf(id));
        out.splice(pos < 0 ? out.length : pos, 0, { id, label: labels[id], transient: true });
    }
    return out;
}

// Для проверок до сборки сервер выставляет done только на текущем отпечатке.
// Незакрытая станция «Код» не отменяет их результат.
export function currentChecks(t, stages, beforeBuild = [], jobs = []) {
    return stages.map(s => {
        if (!s.done || s.source !== "auto" || !beforeBuild.includes(s.id)) return s;
        const j = jobs.findLast(j => j.tree === t.key && j.task === s.id && j.status === "ok" &&
            t.fp && j.fpStart === t.fp && j.fpEnd === t.fp);
        const summary = j?.summary?.split(" · ").at(-1)?.trim();
        return { ...s, currentCheck: true, hint: summary ? j.id + " · " + summary : s.hint };
    });
}

// Номер на линии появляется раньше выдачи агенту и первого коммита.
export function lineWagon(t) {
    return String(t.wagon || t.wave || "").toUpperCase().replace(/^WV-?(?=\d)/, "WV-");
}

export function waitingCars(t) {
    const current = lineWagon(t);
    return (t.wagonsView || []).filter(w => w.tone !== "done" && w.wave !== t.issued &&
        !w.commits && lineWagon(w) !== current);
}
