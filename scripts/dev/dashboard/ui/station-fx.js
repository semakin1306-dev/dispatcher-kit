// station-fx.js — тема станции: чем занят вагон на этой станции. Чистый справочник без DOM: его читает рельс
// (lines.js) и тесты. Ключ — id станции из stations.mjs, значение: глиф, класс анимации и подпись действия.

/** Станции, у которых есть своя сцена: ремонт, сканер, колба, лупа, петля, коробка, контейнер, экран, штамп, ракета, глобус. */
export const STATION_FX = {
    plan: { cls: "map", glyph: "📋", what: "план: раскладка станций" },
    impl: { cls: "repair", glyph: "⌨️", what: "код: правки в ветке" },
    red: { cls: "eye", glyph: "🔴", what: "красный тест: разбор падения" },
    build: { cls: "repair", glyph: "🛠️", what: "сборка: идёт ремонт" },
    guards: { cls: "scan", glyph: "🛡️", what: "гарды: сканер проверяет код" },
    tests: { cls: "flask", glyph: "🧪", what: "тесты: колба кипит" },
    review: { cls: "eye", glyph: "🔍", what: "ревью: смотрят дифф" },
    regress: { cls: "loop", glyph: "🔁", what: "регресс: соседи по путям" },
    secrets: { cls: "scan", glyph: "🕵️", what: "секреты: смотрят ключи и токены" },
    copy: { cls: "eye", glyph: "✍️", what: "тексты: вычитка" },
    a11y: { cls: "eye", glyph: "♿", what: "доступность: контраст и таб-порядок" },
    perf: { cls: "rocket", glyph: "⚡", what: "перф: бюджет страницы" },
    migrations: { cls: "drop", glyph: "🗄️", what: "миграции: обратимость и данные" },
    rollback: { cls: "loop", glyph: "↩️", what: "откат: план до прода" },
    commit: { cls: "box", glyph: "📦", what: "коммит: упаковка" },
    staging: { cls: "drop", glyph: "📥", what: "staging: влив" },
    stand: { cls: "screen", glyph: "🖥️", what: "стенд: выкат" },
    accept: { cls: "stamp", glyph: "✅", what: "приёмка: чек-лист" },
    prod: { cls: "rocket", glyph: "🚀", what: "прод: выкат" },
    site: { cls: "globe", glyph: "🌐", what: "сайт: проверка вживую" },
};

/** Сцена станции: неизвестная станция получает нейтральную точку и не ломает рельс. */
export const stationFx = (id) => STATION_FX[id] || { cls: "plain", glyph: "•", what: "" };

/** Глиф станции для подписи: «🛠️ сборка». Пусто — подписи нет. */
export const stationHint = (id, label) => {
    const fx = STATION_FX[id];
    return fx && label ? fx.glyph + " " + label : "";
};
