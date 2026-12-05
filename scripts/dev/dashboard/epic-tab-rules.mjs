// epic-tab-rules.mjs — что рисует вкладка эпика: подпись, ⏸/▶ и подсказку (04.12.2026).
//
// Модуль общий для сервера и страницы: он отдаётся как /ui/epic-tab-rules.js (ui-shared.mjs) и импортируется
// из ui/tasks.js. Поэтому здесь нет ни одного импорта диспетчерской — только чистые функции, и обе стороны
// (вкладка и тесты) видят одно и то же решение: пауза — это ⏸ и «▶ вернуть», работа — это ▶-кнопки нет.
//
// Тесты: epic-tab-rules.test.mjs.

/** Пауза записи эпика: { paused, since } — читает только поле реестра, без состояния сервера. */
export const tabPaused = (epic) => {
    const since = epic && epic.pausedAt ? String(epic.pausedAt) : "";
    return { paused: !!since, since };
};

/** Короткая подпись вкладки: «Кабинет без вранья» из «Кабинет без вранья: деньги, экраны». */
export const tabLabel = (epic) => String((epic && (epic.title || epic.id)) || "").split(":")[0].trim();

/** Когда поставили на паузу — «04.12, 07:29» (для подсказки). "" — время не разобрать. */
export function tabWhen(since) {
    const d = since ? new Date(since) : null;
    if (!d || Number.isNaN(d.getTime()))
        return "";
    const two = (n) => String(n).padStart(2, "0");
    return two(d.getDate()) + "." + two(d.getMonth() + 1) + ", " + two(d.getHours()) + ":" + two(d.getMinutes());
}

/**
 * Всё, что вкладке нужно знать об эпике:
 *   label — подпись, paused — на паузе, action — что сделает кнопка (pause|resume),
 *   icon — значок кнопки (pause|play) и mark — метка перед подписью (pause у эпика на паузе).
 * Значки рисует CSS (.epp-ic), а не символ из шрифта: ⏸ в шрифтах бывает квадратиком и читается как «сломано».
 */
export function epicTab(epic, now = new Date()) {
    const p = tabPaused(epic), when = tabWhen(p.since), label = tabLabel(epic);
    const head = String((epic && epic.title) || label || "");
    const hint = [head];
    if (p.paused)
        hint.push("⏸ ЭПИК НА ПАУЗЕ" + (when ? " с " + when : "") + ": агенты, прогоны, вливы, спеки и правки стоят");
    hint.push("ветка оркестратора: " + String((epic && epic.orchBranch) || ""));
    hint.push("слотов: " + Number((epic && epic.slots) || 0));
    return {
        id: String((epic && epic.id) || ""),
        label: label || String((epic && epic.id) || ""),
        paused: p.paused,
        since: p.since,
        mark: p.paused ? "pause" : "",
        action: p.paused ? "resume" : "pause",
        icon: p.paused ? "play" : "pause",
        actionTitle: p.paused ? "Снять паузу: эпик снова в работе" : "Пауза: остановить всё по эпику — агентов (оркестратор и слоты), прогоны, вливы, спеки, правки. Вернуть — ▶",
        hint: hint.join("\n"),
        // закрытый эпик паузить нечего: вкладка живёт в архиве и кнопку не рисует
        button: String((epic && epic.status) || "open") !== "closed",
        now: now instanceof Date ? now.getTime() : Number(now) || 0,
    };
}
