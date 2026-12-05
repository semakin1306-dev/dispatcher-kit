// epic-pause-rules.mjs — правила паузы эпика, чистые функции без состояния (04.12.2026).
//
// Пауза — это не «вкладка не выбрана», а полный запрет работы: ни агентов, ни прогонов, ни вливов, ни спек,
// ни подготовки папок. Поле в реестре эпиков — pausedAt (ISO-время постановки); снятие паузы поле убирает.
// Здесь только то, что можно проверить тестом без файлов и процессов: признак паузы, запись реестра, текст отказа
// и разбор «что именно надо остановить» при постановке. Само исполнение — epic-pause.mjs и epic-freeze.mjs.
//
// Тесты: epic-pause-rules.test.mjs.

/** Признак паузы у записи эпика: { paused, since, by } (since — ISO, "" если не на паузе). */
export function pauseOf(epic) {
    const since = epic && epic.pausedAt ? String(epic.pausedAt) : "";
    return { paused: !!since, since, by: (epic && epic.pausedBy) || "" };
}

/**
 * Запись эпика после постановки на паузу (on) или снятия. Возвращает копию — реестр меняет вызывающий.
 * at — момент постановки (ISO), by — кто поставил (подпись для журнала и вкладки).
 */
export function pausePatch(epic, on, { at = new Date().toISOString(), by = "" } = {}) {
    const e = { ...(epic || {}) };
    if (on) {
        e.pausedAt = at;
        if (by)
            e.pausedBy = by;
    }
    else {
        delete e.pausedAt;
        delete e.pausedBy;
    }
    return e;
}

/** Короткое имя эпика для текстов: «Кабинет без вранья» из «Кабинет без вранья: деньги, экраны». */
export const shortEpicName = (epic) => String((epic && (epic.title || epic.id)) || "").split(":")[0].trim();

/** «04.12, 07:29» — когда поставили на паузу (для подсказки и сообщений). */
export function pauseWhen(since, now = new Date()) {
    const d = new Date(since);
    if (!since || Number.isNaN(d.getTime()))
        return "";
    const two = (n) => String(n).padStart(2, "0");
    const day = two(d.getDate()) + "." + two(d.getMonth() + 1);
    const time = two(d.getHours()) + ":" + two(d.getMinutes());
    // сегодня — без даты, иначе с датой: «сегодня 07:29», «03.12, 21:10»
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return sameDay ? "сегодня " + time : day + ", " + time;
}

/**
 * Текст отказа для человека. what — что именно не запускается: «прогон», «агент», «влив», «спека».
 * Один и тот же текст идут в HTTP-ответ, в журнал и в консоль: причина не должна зависеть от места.
 */
export function pauseRefusal(epic, what = "действие", now = new Date()) {
    const p = pauseOf(epic);
    if (!p.paused)
        return ""; // не на паузе — отказа нет; вызывающему не надо помнить про это отдельно
    const name = shortEpicName(epic) || "эпик";
    const when = p.since ? " с " + pauseWhen(p.since, now) : "";
    return "эпик «" + name + "» на паузе" + when + ": " + what + " не запускается, пока паузу не снимут (▶ на вкладке эпика)";
}

/** Строка для вкладки: «на паузе с сегодня 07:29». Пусто — эпик в работе. */
export function pauseBadge(epic, now = new Date()) {
    const p = pauseOf(epic);
    if (!p.paused)
        return "";
    return "на паузе" + (p.since ? " с " + pauseWhen(p.since, now) : "");
}

const LIVE = new Set(["queued", "waiting", "running"]);

/**
 * Что остановить при постановке на паузу: живых агентов эпика и его незаконченные прогоны.
 * agents: [{ key, epic, running }] — карта агентов сервера; jobs: [{ id, epic, tree, status }].
 * Живой агент — running и не мёртвый (dead). Прогон — queued / waiting / running.
 */
export function pauseAudit({ paused = [], agents = [], jobs = [] } = {}) {
    const ids = new Set((paused || []).filter(Boolean));
    const stopAgents = [], cancelJobs = [];
    for (const a of agents || []) {
        if (!a || !a.running || !a.key || !ids.has(a.epic))
            continue;
        stopAgents.push(a.key);
    }
    for (const j of jobs || []) {
        // уже снятый прогон второй раз не снимаем: сторож паузы ходит каждые 15 с и не должен писать событие заново
        if (!j || !j.id || !LIVE.has(j.status) || j.cancelled)
            continue;
        // эпик прогона — поле записи; у старых записей его нет, тогда решает эпик дерева (его подставляет вызывающий)
        if (!ids.has(j.epic))
            continue;
        cancelJobs.push(j.id);
    }
    return { stopAgents: stopAgents.sort(), cancelJobs: cancelJobs.sort() };
}

/** Человеческий итог постановки на паузу: «остановлено агентов: 3, снято прогонов: 1». */
export function freezeSummary({ agents = 0, jobs = 0, cards = 0 } = {}) {
    const parts = [];
    if (agents)
        parts.push("остановлено агентов: " + agents);
    if (jobs)
        parts.push("снято прогонов: " + jobs);
    if (cards)
        parts.push("снято карточек работы: " + cards);
    return parts.length ? parts.join(", ") : "работы не было — останавливать нечего";
}

/** Что можно делать с эпиком в этом состоянии: закрытый — только смотреть, на паузе — снимать паузу. */
export function pauseAllowed({ status = "open", paused = false } = {}) {
    if (status === "closed")
        return { pause: false, resume: false, why: "эпик закрыт" };
    return { pause: !paused, resume: !!paused, why: "" };
}
