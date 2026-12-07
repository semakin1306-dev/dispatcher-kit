// wagon-color.js — цвет вагона по его месту в очереди поезда: строгая иерархия, один и тот же цвет у одного
// порядкового номера во всех поездах (владелец 05.12.2026: «первый вагончик зелёный» — и по цвету видно волну).
// Чистый справочник без DOM: его читает рельс (lines.js) и тест. Переставили очередь — цвет едет за местом.

export const WAGON_COLORS = ["#16a34a", "#2563eb", "#9333ea", "#ea580c", "#ca8a04", "#db2777", "#0891b2", "#92400e"];

/** Цвет по порядковому номеру (0 — первый вагон). */
export const wagonColorAt = (i) => WAGON_COLORS[(Math.max(0, Number(i) || 0)) % WAGON_COLORS.length];

/** Цвет вагона wave в очереди list (t.wagons). Нет очереди или вагона в ней — цвет первого места. */
export const wagonColor = (wave, list) => {
    const i = (list || []).findIndex((w) => String((w && w.wave) || w || "") === String(wave));
    return wagonColorAt(i < 0 ? 0 : i);
};
