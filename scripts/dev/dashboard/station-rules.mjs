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
        const behind = !!s.done && at >= 0 && i > at && !SOFT_STAGES.includes(s.id);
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
