// epic-pause.mjs — пауза эпика: признак в реестре и запрет работы (04.12.2026, владелец: «если нажата пауза,
// то там стоит запрет на запуск агентов, на написание кода, вообще на любые операции этого эпика»).
//
// Где живёт признак: поле pausedAt в записи эпика реестра (epics.json). Его пишут кнопка на вкладке (http.mjs),
// команда epic.mjs pause|resume и сам этот модуль. Читается он здесь, из файла с кешем по времени правки: проверка
// стоит на каждом прогоне, старте агента и сообщении, а реестр читать целиком на каждый — лишний диск.
//
// Кто спрашивает: agents.mjs (startAgent/ensureAgent/agentSend/deliver), runner.mjs (holdOk/runJob), trains.mjs
// (issueWagon), epics.mjs (подготовка, перемотка, папка оркестратора), http.mjs (кнопки), boot.mjs (карточки старта).
// Остановка уже идущего (агенты, прогоны) — epic-freeze.mjs: этот модуль только про «нельзя» и про запись реестра.
//
// Инвариант: пауза сильнее любых настроек и автопоезда. Пока эпик на паузе, ни один его агент не запускается,
// ни один прогон не начинается, ни одно сообщение агенту не уходит — независимо от того, кто попросил.

import fs from "node:fs";
import {prepareResume} from "../deferred-orch.mjs";
import { EPIC_FILE, isForeignEpic, loadEpics, saveEpics } from "../slots.mjs";
import { DRY, logEvent } from "./config.mjs";
import { applyEpics, epicOfKey } from "./trees.mjs";
import { pauseAllowed, pauseOf, pausePatch, pauseRefusal, shortEpicName } from "./epic-pause-rules.mjs";

// Кеш «кто на паузе» по времени правки реестра: признак читается на каждом прогоне и каждом старте агента.
let cache = { stamp: "", ids: new Set(), byId: new Map() };

function pausedNow() {
    let st;
    try {
        st = fs.statSync(EPIC_FILE);
    }
    catch {
        return cache; // реестра нет — никто не на паузе
    }
    const stamp = st.mtimeMs + ":" + st.size;
    if (stamp === cache.stamp)
        return cache;
    const reg = loadEpics(), ids = new Set(), byId = new Map();
    for (const e of reg.epics || []) {
        // закрытый эпик сервер и так не ведёт: его пауза ничего не меняет, но и не мешает
        if (!e || !e.pausedAt || isForeignEpic(e))
            continue;
        ids.add(e.id);
        byId.set(e.id, { id: e.id, title: e.title, pausedAt: e.pausedAt, pausedBy: e.pausedBy || "" });
    }
    cache = { stamp, ids, byId };
    return cache;
}

/** Эпики на паузе — множество id. */
export const pausedEpicIds = () => pausedNow().ids;

/** Эпик id на паузе? */
export const epicPaused = (id) => !!id && pausedNow().ids.has(id);

/** Запись эпика на паузе ({ id, title, pausedAt, pausedBy }) или null. */
export const pausedEpic = (id) => (id && pausedNow().byId.get(id)) || null;

/** Эпик, к которому относится ключ слота/оркестратора, — если он на паузе; иначе null. */
export function pausedEpicOfKey(key) {
    if (!key)
        return null;
    const id = epicOfKey(key);
    return id ? pausedEpic(id) : null;
}

/**
 * Почему действие по ключу запрещено. "" — можно. Текст один для HTTP-ответа, журнала и консоли.
 * what — «прогон», «агент», «влив», «спека», «подготовка папки»…
 */
export function pauseRefusalFor(key, what = "действие") {
    const e = pausedEpicOfKey(key);
    return e ? pauseRefusal(e, what) : "";
}

/**
 * Страж для внутренних путей: бросает отказ, если эпик ключа на паузе, и пишет событие в журнал.
 * Бросать — правильно там, где вызывающий и так ждёт ошибку (старт агента, отправка сообщения): она дойдёт до
 * человека. Где ошибка уронила бы таймер, вызывающий сначала спрашивает pauseRefusalFor (см. runner/epics).
 */
export function guardEpic(key, what = "действие") {
    const e = pausedEpicOfKey(key);
    if (!e)
        return;
    const why = pauseRefusal(e, what);
    logEvent("epic.pause.refuse", { epic: e.id, key, what });
    throw new Error(why);
}

/** Снять кеш — после записи реестра (здесь же) и в тестах. */
export const dropPauseCache = () => {
    cache = { stamp: "", ids: new Set(), byId: new Map() };
};

/**
 * Поставить эпик на паузу (on) или снять её. Только реестр: остановку идущей работы делает epic-freeze.mjs
 * (его зовёт http.mjs после этой записи; команда epic.mjs — через сервер или следующим кругом сторожа).
 * → { code, body: { ok, id, paused, since, message } } — как у остальных действий с эпиком.
 */
export function setEpicPaused(id, on, { by = "", now = new Date() } = {}) {
    const reg = loadEpics(), e = reg.epics.find((x) => x.id === id);
    if (!e)
        return { code: 404, body: { error: "нет такого эпика" } };
    if (isForeignEpic(e))
        return { code: 409, body: { error: "эпик в чужом репозитории — только запись в истории: пауза к нему не относится" } };
    const cur = pauseOf(e), allow = pauseAllowed({ status: e.status, paused: cur.paused });
    if (on && !allow.pause)
        return { code: 409, body: { error: allow.why === "эпик закрыт" ? "эпик закрыт — он и так не работает" : "эпик уже на паузе" } };
    if (!on && !allow.resume)
        return { code: 409, body: { error: allow.why === "эпик закрыт" ? "эпик закрыт — снимать паузу не с чего" : "эпик не на паузе" } };
    if (DRY)
        return { code: 403, body: { error: "сухой режим: реестр не меняю" } };
    const patch = pausePatch(e, on, { at: now.toISOString(), by });
    if (patch.pausedAt)
        e.pausedAt = patch.pausedAt;
    else
        delete e.pausedAt;
    if (patch.pausedBy)
        e.pausedBy = patch.pausedBy;
    else
        delete e.pausedBy;
    try { saveEpics(reg,on ? {} : prepareResume(e)); }
    catch (err) { return {code:409,body:{error:err.message}}; }
    dropPauseCache();
    applyEpics(); // S.EPICS и TREES видят новое поле сразу — вкладка и подсказки не ждут сторожа
    logEvent(on ? "epic.pause" : "epic.resume", { epic: e.id, by: by || "" });
    const name = shortEpicName(e);
    return {
        code: 200,
        body: {
            ok: true,
            id: e.id,
            paused: on,
            since: on ? e.pausedAt : "",
            message: on ? "Эпик «" + name + "» на паузе: агенты, прогоны и правки стоят до снятия" : "Эпик «" + name + "» снова в работе",
        },
    };
}
