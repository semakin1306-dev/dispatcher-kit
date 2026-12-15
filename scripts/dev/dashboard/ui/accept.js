// ui/accept.js — колонка «Приёмка»: чек-листы волн на стенде, отметки, вердикты (вынесено из ui/side.js).
// Колонка на десятки волн была экранами развёрнутых карточек — кейсы приёмки долго искать. Теперь: инструменты — строками сверху;
// липкая панель фильтров (Все / Ждут меня / Красные / Только ручные / Только авто / Принятые), поиск по номеру и тексту пункта,
// вид «этот эпик / все эпики» и группы по поезду или эпику; волны свёрнуты одной строкой со счётчиками и вердиктом (вердикт —
// из строки, если авто зелёные); в раскрытой волне ручные пункты первыми, авто — свёрнутой строкой; комментарий — по клику;
// волны без чек-листа — отдельной свёрнутой группой. Несколько эпиков: метки слотов П1/П2 не уникальны — волна подписана номером
// WV и метка показана вторично, группы и ключи — по эпику и ключу дерева. Правила — ui/accept-view.js.
import { PENDING, S, TOKEN } from "./state.js";
import { esc, ls, SPIN } from "./core.js";
import { loadAccept, treeOf } from "./data.js";
import { renderSide } from "./side.js";
import { standRoute, standLink, waveCounts, waveInScope, FILTERS, acceptTotals, acceptView, itemShown, isManual, quickVerdict, waveNo } from "./accept-view.js";
import { progBar } from "./tasks.js";

// Свитчер «с записью»: включён — все прогоны приёмки пишут видео/скриншоты/трассы, выключен — обычный прогон.
export const accRec = () => {
    try {
        return localStorage.getItem("dash.accrec") === "1";
    }
    catch {
        return false;
    }
};

// Адрес стенда — из конфига приёмки (accept.standUrl); путь в пункте чек-листа открывается на нём.
const standBase = () => String((S && S.accept && S.accept.standUrl) || "").replace(/\/+$/, "");
const accHref = w => standLink(w, standBase());
const fmt = (t) => (t ? new Date(t).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const videoHref = (rel) => `/api/accept-video?t=${encodeURIComponent(TOKEN)}&p=${encodeURIComponent(rel)}`;
const live = (j) => j && ["queued", "waiting", "running"].includes(j.status);

// Класс красного приёмки: что это было и кто это чинит. Правила класса — accept-triage-rules.mjs на сервере.
const TRIAGE_LABEL = { env: "окружение", data: "данные стенда", spec: "спека", product: "продукт", unknown: "не разобрано" };
const TRIAGE_ACTION = { env: "повторить", data: "чинить стенд", spec: "править спеку", product: "править продукт", human: "человеку" };
const triageText = (t) => {
    if (!t || !t.total)
        return "";
    const parts = Object.entries(t.by || {}).filter(([, n]) => n > 0).map(([k, n]) => (TRIAGE_LABEL[k] || k) + " " + n);
    return parts.join(" · ") + (t.action ? " → " + (TRIAGE_ACTION[t.action] || t.action) : "");
};

// Что раскрыто — помнится в браузере: ключ волны, «ключ|auto» (авто-пункты волны), «__empty» (волны без чек-листа). По умолчанию свёрнуто.
export const ACC_OPEN = new Set(
    (() => {
        try {
            return JSON.parse(localStorage.getItem("dash.accopen") || "[]");
        } catch {
            return [];
        }
    })(),
);
const saveOpen = () => ls("dash.accopen", [...ACC_OPEN].slice(-300));
// фильтр, поиск, группировка и вид («этот эпик» — только волны эпика вкладки, «все эпики» — сгруппировано по эпику)
export const ACCF = (() => {
    const d = { mode: "all", q: "", group: "train", scope: "epic" };
    try {
        return { ...d, ...JSON.parse(localStorage.getItem("dash.accf") || "{}") };
    } catch {
        return d;
    }
})();
const saveF = () => ls("dash.accf", ACCF);
const CM_OPEN = new Set(); // поля комментария, открытые кликом (до перезагрузки)
// Поезд волны-вагона: ключ дерева поезда — часть ключа до «#». Волна слота — без поезда (null).
const trainOf = (w) => {
    const k = String(w.key || "");
    if (!k.includes("#")) return null;
    const tk = k.split("#")[0], t = treeOf(tk);
    return { key: tk, tag: (t && t.tag) || "", title: (t && t.title) || "", color: (t && t.color) || w.color };
};
const viewOpts = () => ({ mode: ACCF.mode, q: ACCF.q, group: ACCF.group, scope: ACCF.scope, epic: S.activeEpic || "", trainOf });
const accReopenText = (r) =>
    r.why
        ? r.why + " — вердикт «принято» снят"
        : "После " +
          (r.prev === "accepted" ? "вердикта «принято»" : r.prev === "rejected" ? "вердикта «не принято»" : "отметок пунктов") +
          " влит новый код продукта (" +
          String(r.sha || "").slice(0, 10) +
          (r.n ? ", файлов " + r.n + ": " + (r.files || []).join(", ") : "") +
          ")" +
          (r.prev ? ": вердикт снят, волна на разборе" : "") +
          (r.marked ? "; отметки " + r.marked + " пункт(ов) — до этого кода" : "");
// название без повтора номера: «WV-9001 Оракул…» → «Оракул…» (номер уже в строке)
const shortTitle = (w) => {
    const n = waveNo(w), t = String(w.title || "");
    return (n && t.toUpperCase().startsWith(n) ? t.slice(n.length).replace(/^[\s:·—-]+/, "") : t) || t;
};
// подпись волны: номер WV (уникален между эпиками), если его нет — метка слота
const waveLabel = (w) => waveNo(w) || w.tag || w.key;

// ── инструменты приёмки: строки со статусом и кнопками ──
function accBar(p, waves) {
    const {scope, epic} = viewOpts();
    const selected = waves.filter(w => waveInScope(w, scope, epic));
    const counts = selected.map(w => waveCounts(w));
    const sum = name => counts.reduce((total,c) => total + c[name], 0);
    if (selected.length) p = { ...p, wavesAccepted:selected.filter(w => w.verdict === "accepted").length, wavesTotal:selected.length,
        ok:sum("autoOk"), total:sum("auto"), fail:sum("autoBad"), manualTotal:sum("manual"), manualDone:sum("manualDone") };
    const progress = ["Принято " + p.wavesAccepted + "/" + p.wavesTotal];
    if (p.total) progress.push("Авто " + p.ok + "/" + p.total);
    if (p.manualTotal) progress.push("Вручную " + p.manualDone + "/" + p.manualTotal);
    if (p.running) progress.push("Идёт " + p.running);
    if (p.fail) progress.push("Ошибок " + p.fail);
    return `<span class="sub">${esc(progress.join(" · "))}</span>`;
}

function toolsHTML(A) {
    const st = A.stand, sm = A.shard, rn = A.run;
    const stand = `<div class="acc-tl"><b>🖥 Стенд</b><span class="sub" title="${esc(st ? "выкат " + st.job : "")}">${st ? "выкачен " + fmt(st.at) : "не выкатывали из дашборда"}${sm ? " · полный прогон: " + (sm.status === "done" && !sm.fail && !sm.notrun ? "✓ зелёный" : sm.status === "running" ? "идёт" : "✗ " + sm.fail + " красных") : ""}</span><span class="sp"></span>
    <button class="sm ${PENDING.has("accask") ? "busy" : ""}" data-act="accask" title="Попросить чек-листы у агентов всех волн, у которых его ещё нет. После выката на стенд это происходит само">${PENDING.has("accask") ? SPIN : "📋"} Опросить</button><button class="sm ${PENDING.has("accspecall") ? "busy" : ""}" data-act="accspecall" title="Всем волнам, которые ждут вердикта и у которых есть чек-лист: агент волны заново пишет спеку приёмки. Ветки без своих коммитов перематываются на staging">🧪 Спеки всем</button><button class="sm ghost" data-act="accresetall" title="Сбросить все вердикты приёмки: волны снова ждут решения. Удобно перед перезаказом спек по новым правилам и полным перепрогоном">↺ вердикты</button><button class="sm ${PENDING.has("accsend") ? "busy" : ""}" data-act="accsend" title="Отправить вердикты: «не принято» — агенту его пункты на доделку, «принято» — короткое подтверждение; оркестратору — сводка">${PENDING.has("accsend") ? SPIN : "📨"} Итоги</button></div>`;
    const auto = `<div class="acc-tl"><b>🤖 Автоприёмка</b><span class="sub" title="${esc(A.runnable ? "команда приёмки из конфига" + (A.specGlob ? " · спеки " + A.specGlob : "") + (A.standUrl ? " · против " + A.standUrl : "") : "команда приёмки не задана (accept.run) — пункты проверяются руками")}">${live(rn) ? SPIN + " " + (rn.live ? "тест " + rn.live.n + " из " + rn.live.of + " · " + esc(rn.live.wave || "") + (rn.live.title ? " · " + esc(rn.live.title) : "") : "готовлю прогон…") : A.runnable ? "команда из конфига" + (A.standUrl ? " · " + esc(A.standUrl) : "") : "команда не задана (accept.run)"}</span><span class="sp"></span>
    <button class="sm ${live(rn) || PENDING.has("accrun|") ? "busy" : ""}" data-act="accrun" ${A.runnable ? "" : "disabled"} title="Прогнать приёмку всех ждущих волн. Итог ляжет на пункты чек-листа как «авто ✓/✗» по меткам [iN]; вердикт — ваш">${live(rn) ? SPIN : "🖧"} Прогнать шардами</button><button class="sm" data-act="accrun" data-onlyred="1" ${A.runnable ? "" : "disabled"} title="Перезапустить только красные авто-пункты — по волнам, последовательно (как ретрай красного), чтобы шум стенда не мешал">🎯 Только красные</button><label class="acc-sw ${accRec() ? "on" : ""}" title="Запись приёмки: видео, скриншоты и трассы. Включено — каждый прогон (и общий, и один тест) пишет запись; выключено — обычный прогон"><input type="checkbox" data-accrec ${accRec() ? "checked" : ""}><span>⏺ запись</span></label><span class="acc-logslot">${rn ? `<button class="sm ghost" data-act="log" data-id="${esc(rn.id)}" title="${esc(rn.summary || "")}">${rn.status === "ok" ? "✓" : rn.status === "fail" ? "✗" : "…"} ${fmt(rn.at)}</button>` : ""}</span></div>`;
    // Полоса прогресса приёмки — как у прогонов по машинам: сколько пунктов/тестов уже прошло и сколько осталось.
    // Полоса как на /shard: сегменты «зелёно / красное / идёт / пропущено» и машины с текущим тестом.
    const cur = live(rn) && rn.live ? `<div class="acc-cur">сейчас: ${esc(rn.live.wave || "")}${rn.live.of ? " · " + rn.live.n + " из " + rn.live.of : ""}</div>` : "";
    const bar = A.progress ? accBar(A.progress, A.waves || []) : live(rn) ? `<div class="acc-prog">${cur}${progBar(rn)}</div>` : "";
    // Стенд отстал: после последнего выката были вливы — приёмка проверит не тот код (03.12 дала красные «не от кода»).
    const stale = st && st.stale
        ? `<div class="acc-tl"><span class="chip bad" title="сначала выкатите стенд: приёмка на нём проверит не тот код">⚠ стенд отстал: после выката влито ${st.merges}</span></div>`
        : "";
    return `<div class="acc-tools">${stale}<details><summary>${bar} · Управление</summary>${stand}${auto}</details></div>`;
}

function playerLink(list) {
    const rec = list.find(r => r.kind === "video") || list.find(r => r.kind === "screenshot") || list.find(r => r.kind === "trace");
    return rec ? `<a class="sm acc-recall" target="_blank" rel="noopener" href="${videoHref(rec.rel)}">▶ Плеер</a>` : "";
}

function recLink(w, x) {
    const all = (S.accept && S.accept.records) || {};
    const list = all[waveLabel(w)] || all[String(waveLabel(w)).replace(/[^\w.-]+/g, "_")] || [];
    return playerLink(list.filter(r => r.id === x.id));
}

// Подробности и отклонение доступны после раскрытия волны.
// ── липкая панель: фильтр, поиск, вид эпиков, группировка ──
function barHTML(ws) {
    const o = viewOpts(), T = acceptTotals(ws, { scope: o.scope, epic: o.epic }), n = { all: T.waves - T.empty, me: T.need, red: T.red, accepted: T.accepted };
    const epics = new Set(ws.map((w) => w.epic || "")).size, other = ws.filter((w) => o.epic && w.epic !== o.epic).length;
    const tri = Object.entries(T.triage || {}).filter(([, n]) => n > 0).map(([k, n]) => (TRIAGE_LABEL[k] || k) + " " + n).join(" · ");
    const rdy = S.accept && S.accept.readiness;
    const rdyHtml = rdy
        ? rdy.ready
            ? `<span class="chip ok" title="Паспорт стенда: блокеров нет${rdy.source ? " · " + esc(rdy.source) : ""}">стенд готов</span>`
            : `<span class="chip fail" title="Паспорт стенда: ${esc((rdy.blockers || []).join("; "))}">стенд не готов: ${esc((rdy.blockers || []).join("; ").slice(0, 120))}</span>`
        : "";
    const scope =
        epics > 1 || other
            ? `<span class="seg acc-gr"><button class="${ACCF.scope === "epic" ? "on" : ""}" data-act="accscope" data-s="epic" title="Только волны эпика этой вкладки">этот эпик</button><button class="${ACCF.scope === "all" ? "on" : ""}" data-act="accscope" data-s="all" title="Волны всех эпиков — сгруппированы по эпику">все эпики${other && ACCF.scope === "epic" ? " +" + other : ""}</button></span>`
            : "";
    return `<div class="acc-bar"><div class="acc-fs">${FILTERS.map(([m, l]) => `<button class="sm ${ACCF.mode === m ? "on" : ""}" data-act="accf" data-m="${m}">${esc(l)}${n[m] != null ? ` <i>${n[m]}</i>` : ""}</button>`).join("")}</div>${rdyHtml}${tri ? `<span class="mute acc-tri" title="Класс красного по всем волнам: что чинить — окружение, данные стенда, спеку или продукт">🔎 ${esc(tri)}</span>` : ""}
    <div class="acc-sr"><input type="search" data-accq placeholder="Поиск: номер волны или текст пункта" value="${esc(ACCF.q)}" spellcheck="false">${scope}<span class="seg acc-gr"><button class="${ACCF.group === "train" ? "on" : ""}" data-act="accgroup" data-g="train" title="Группы по поездам внутри эпика">поезда</button><button class="${ACCF.group === "epic" ? "on" : ""}" data-act="accgroup" data-g="epic" title="Группы по эпикам">эпики</button></span>${[...ACC_OPEN].some((k) => !k.startsWith("__")) ? `<button class="sm ghost" data-act="accall" title="Свернуть все волны">свернуть</button>` : ""}</div></div>`;
}

// Итог автоприёмки по пункту: метка [iN] в выводе команды приёмки → ✓/✗.
function accAuto(a, w, x) {
    const one = w && x && (w.specs || []).length
        ? `<button class="lnk" data-act="accrun1" data-key="${esc(w.key)}" data-id="${esc(x.id)}" title="Перепрогнать только этот пункт (${esc(x.id)}) — тест [${esc(x.id)}] спеки волны">↻ ${esc(x.id)}</button>` +
          `<button class="lnk" data-act="accrun1" data-key="${esc(w.key)}" data-id="${esc(x.id)}" data-record="1" title="Запустить только этот тест с видеозаписью — потом можно открыть запись">⏺</button>`
        : "";
    if (!a) return one && x.how === "auto" ? `<div class="acc-auto">${one}</div>` : "";
    const chip = a.st === "ok" ? '<span class="chip ok">авто ✓</span>' : a.st === "skip" ? '<span class="chip">авто: пропущен</span>' : a.st === "flaky" ? '<span class="chip queued" title="со второй попытки">авто ✓²</span>' : '<span class="chip fail">авто ✗</span>';
    return `<div class="acc-auto">${chip}<span class="mute">${esc(a.job || "")}${a.ms ? " · " + (a.ms / 1000).toFixed(1) + " с" : ""}</span>${one}${a.err ? `<div class="err">${esc(a.err)}</div>` : ""}</div>`;
}
function itemHTML(w, x) {
    const h = accHref(x.where), ck = w.key + "|" + x.id, cmOpen = !!x.comment || CM_OPEN.has(ck);
    const where = standRoute(h, S.accept?.standRoutes) ? `<button class="lnk" data-act="accstandopen" data-to="${esc(h)}">Открыть на стенде ↗</button>` : h ? `<a href="${esc(h)}" target="_blank" rel="noreferrer" title="${esc(x.where)}">Открыть на стенде ↗</a>` : esc(x.where || "");
    return `<div class="acc-it ${x.state}"><div class="acc-btns"><button class="sm ${x.state === "ok" ? "good" : ""}" data-act="accitem" data-key="${esc(w.key)}" data-id="${x.id}" data-st="${x.state === "ok" ? "todo" : "ok"}" title="Работает">✓</button><button class="sm ${x.state === "bad" ? "badb" : ""}" data-act="accitem" data-key="${esc(w.key)}" data-id="${x.id}" data-st="${x.state === "bad" ? "todo" : "bad"}" title="Не работает">✗</button></div>
    <div class="acc-tx"><div class="acc-ih"><span class="accid" title="номер пункта чек-листа">${esc(x.id || "")}</span>${x.before && x.state !== "todo" ? `<span class="chip" title="Отмечено до влива ${esc(String(x.before).slice(0, 10))} с новым кодом продукта: проверьте заново и отметьте">до нового кода</span>` : ""}${x.role ? `<span class="chip">${esc(x.role)}</span>` : ""}<span class="acc-wh2">${where}</span>${cmOpen ? "" : `<button class="lnk acc-cmb" data-act="acccmo" data-k="${esc(ck)}" title="Комментарий к пункту">💬</button>`}</div>
      <div>${esc(x.todo || "")}</div><div class="mute">→ ${esc(x.expect || "")}</div>${x.how === "auto" && !(w.specs || []).length ? '<div class="sub"><span class="chip fail" title="Пункт помечен «авто», но спеки приёмки у волны нет — тест его не проверит. Нужна спека с меткой [' + esc(x.id) + '] или пункт «руками»">⚠ авто без спеки</span></div>' : ""}${accAuto(x.auto, w, x)}
      ${cmOpen ? `<input type="text" class="acc-cm" data-acccm="${esc(ck)}" value="${esc(x.comment || "")}" placeholder="комментарий">` : ""}${recLink(w, x)}</div></div>`;
}
function waveBody(A, w, c) {
    const items = w.items || [], mode = ACCF.mode, rr = A.run;
    // Колёсико — только у волны, которую прогон действительно проходит сейчас: при шардинге прогонов несколько.
    const runs = A.runs && A.runs.length ? A.runs : rr && live(rr) ? [rr] : [];
    const my = runs.filter((r) => (r.waves || []).includes(w.key));
    const spinners = my.filter((r) => (r.live && r.live.wave ? String(r.live.wave).includes(waveLabel(w)) : true));
    const running = spinners.length > 0;
    const spec = (w.specs || []).length
        ? `<div class="acc-auto"><span class="chip queued" title="${w.specsLocal ? "Спека взята из папки слота: в staging её ещё нет или в слоте она изменена позже. Прогон возьмёт её оттуда; чтобы она жила как регрессия — коммит и влив." : "Спека в staging"}">🤖 ${esc(w.specs.join(", "))}${w.specsLocal ? " · из папки слота" : ""}</span>${w.autoRun ? `<span class="mute">прогон ${esc(w.autoRun.job || "")}</span>` : ""}<button class="sm" data-act="accaskspec" data-key="${esc(w.key)}" title="Перезаказать спеку приёмки только этой волны: агент перепишет тесты [iN] по её чек-листу в своей ветке. Другие волны не тронутся">🧪 спека заново</button>${running ? `<span class="chip queued">${SPIN} идёт прогон ${esc(spinners[0].id)}${spinners[0].live && spinners[0].live.n ? " · тест " + spinners[0].live.n + "/" + spinners[0].live.of : ""}${my.length > 1 ? " · ещё " + (my.length - 1) : ""}</span>` : `<button class="sm" data-act="accrun" data-key="${esc(w.key)}" title="Прогнать спеку приёмки только этой волны">🤖 прогнать</button>`}</div>`
        : !w.autoClosed && items.length
          ? `<div class="acc-auto"><span class="mute">спеки приёмки нет${w.specDueAt ? " · дописать к " + fmt(w.specDueAt) : ""}${w.specAskedAt ? " · заказана " + fmt(w.specAskedAt) : ""}</span><button class="sm" data-act="accaskspec" data-key="${esc(w.key)}" title="Агент волны напишет спеку приёмки в своей ветке: тесты [iN] по пунктам этого чек-листа. После коммита и влива «🤖 прогнать» закроет «авто»-пункты">🧪 ${w.specAskedAt ? "заказать снова" : "заказать спеку"}</button></div>`
          : "";
    const stray = (w.autoStray || []).length ? `<div class="sub">Тесты спеки без пункта в чек-листе: ${w.autoStray.map((a) => (a.st === "ok" ? "✓ " : "✗ ") + esc(a.title)).join("; ")}</div>` : "";
    const wait = w.asking ? `<div class="sub">${SPIN} агент составляет чек-лист…</div>` : "";
    const man = items.filter(isManual).filter((x) => itemShown(x, mode)), au = items.filter((x) => !isManual(x)).filter((x) => itemShown(x, mode));
    // авто-пункты — свёрнутой строкой; есть красные — раскрыты, пока их не свернули (ключ «|auto» переключает от умолчания)
    const autoOpen = ACC_OPEN.has(w.key + "|auto") !== c.autoBad > 0;
    const autoLine = au.length ? `<button class="acc-al ${c.autoBad ? "bad" : c.autoNone ? "" : "ok"}" data-act="accopenk" data-k="${esc(w.key + "|auto")}" title="Пункты, которые проверяет спека приёмки">${autoOpen ? "▾" : "▸"} 🤖 авто ✓ ${c.autoOk} · ✗ ${c.autoBad}${c.autoNone ? " · не проверено " + c.autoNone : ""}</button>${autoOpen ? au.map((x) => itemHTML(w, x)).join("") : ""}` : "";
    const vcOpen = !!w.comment || CM_OPEN.has(w.key + "|__vc");
    const m = w.metrics;
    const cost = !m?.calls || m.unknown ? "нет оценки цены" : "~$" + (m.usd || 0).toFixed(4);
    const elapsed = Math.round(((m?.ms || 0) + (m?.visualMs || 0)) / 1000);
    const usage = m ? `<div class="sub">Прогоны ${elapsed} с${m.shared ? " (общий запуск)" : ""} · UI ${m.calls ? (m.tokens || 0) + " ток." : "нет замера"} · ${cost}</div>` : "";
    return `<div class="acc-wb">${w.reopened ? `<div class="sub">⚠ ${esc(accReopenText(w.reopened))}</div>` : ""}${w.incomplete ? `<div class="sub">⚠ прогон неполный: ${esc(w.incomplete.why || "пропущенные пункты не проверены")} — вердикт не ставится, пока они не прогнаны</div>` : ""}${w.triage && w.triage.total ? `<div class="sub">🔎 красный: ${esc(triageText(w.triage))}</div>` : ""}${w.redStreak >= 2 ? `<div class="sub">⚠ красных прогонов подряд: ${w.redStreak}${w.redStreak >= 3 ? " — перепрогон остановлен, ждём правку слота" : ""}</div>` : ""}<details><summary>Прогон и спеки</summary>${usage}<div class="mute" style="font-size:11px">${esc(w.epicTitle || w.epic || "")}${w.tag ? " · " + esc(w.tag) : ""} · влив ${esc(w.mergeSha || "")}${w.merges > 1 ? " · вливов волны: " + w.merges + " (приёмка одна на волну)" : ""}${w.onStand ? " · на стенде" : " · ещё НЕ выкачено на стенд"}${w.archived ? " · слот в архиве" : ""}${w.gotAt ? " · чек-лист " + fmt(w.gotAt) : ""}</div>
    ${w.autoClosed ? `<div class="sub">🤖 ${esc(w.autoClosed)}</div>` : ""}${spec}${stray}</details>${wait}
    ${man.length ? `<div class="acc-sec">✋ Ручные · ${c.manualDone}/${c.manual} отмечено</div>` + man.map((x) => itemHTML(w, x)).join("") : ""}${autoLine}
    ${w.ui || (w.specs || []).length ? `<div class="acc-auto"><span class="mute">UI-аудит${w.ui ? ": " + esc(w.ui.verdict) + " · скриншотов " + (w.ui.shots || 0) + " · " + esc(w.ui.model || "") + (w.ui.sent == null ? "" : " · новых кадров " + w.ui.sent) : " — скриншоты смотрит vision-модель"}</span><button class="sm" data-act="accui" data-key="${esc(w.key)}" title="Прогнать UI-аудит скриншотов этой волны: наложения, кривые таблицы, обрезанный текст">👁 ${w.ui ? "проверить снова" : "UI-аудит"}</button>${w.ui && w.ui.text ? `<div class="sub" style="white-space:pre-wrap;font-size:11.5px;margin-top:4px">${esc(w.ui.text.slice(0, 1200))}</div>` : ""}</div>` : ""}
    ${vcOpen ? `<textarea class="acc-vc" data-accvc="${esc(w.key)}" rows="2" placeholder="Общий комментарий по волне">${esc(w.comment || "")}</textarea>` : ""}
    <div class="acc-acts">${items.length ? `<button class="sm" data-annot="checklist" data-tree="${esc(w.key)}" title="Разметить чек-лист по пунктам: замечания агенту волны одним сообщением">✎ Разметить</button>` : ""}<button class="sm ${w.verdict === "accepted" ? "good" : ""}" data-act="accverdict" data-key="${esc(w.key)}" data-v="accepted">✓ Принято</button><button class="sm ${w.verdict === "rejected" ? "badb" : ""}" data-act="accverdict" data-key="${esc(w.key)}" data-v="rejected">✗ Не принято</button>${vcOpen ? "" : `<button class="sm ghost" data-act="acccmo" data-k="${esc(w.key + "|__vc")}" title="Общий комментарий по волне">💬</button>`}${items.length ? `<button class="sm ghost" data-act="accaskone" data-key="${esc(w.key)}" title="Спросить чек-лист заново (отметки сбросятся)">↻ чек-лист заново</button>` : ""}${w.sendNote ? `<span class="sub">${esc(w.sendNote)}</span>` : ""}</div></div>`;
}
function waveHTML(A, w, c) {
    const open = ACC_OPEN.has(w.key);
    const recs = A.records?.[waveLabel(w)] || [];
    const busy = (A.progress?.currents || []).some(x => String(x.wave || "").includes(waveLabel(w)));
    const bad = c.autoBad || c.marksBad || w.ui?.verdict === "ПРОТИВ" || w.verdict === "rejected";
    const counts = [c.auto && `Авто ${c.autoOk}/${c.auto}`, c.manual && `Вручную ${c.manualDone}/${c.manual}`].filter(Boolean).join(" · ");
    const status = busy ? "Идёт" : bad ? "Проверить" : w.verdict === "accepted" ? "✓ ОК" : !w.onStand ? "Не на стенде" : counts || "Ждёт";
    const canAccept = !busy && w.onStand && !w.verdict && quickVerdict(w, c);
    const accept = canAccept ? `<button class="sm" data-act="accverdict" data-key="${esc(w.key)}" data-v="accepted">Принять</button>` : "";
    return `<div class="acc-w ${open ? "open" : ""}" data-acckey="${esc(w.key)}" style="--c:${esc(w.color || "var(--line)")}">
    <div class="acc-wh">
      <button class="lnk acc-fold" data-act="accfold" aria-expanded="${open}" data-key="${esc(w.key)}">
        <span class="acc-car">${open ? "▾" : "▸"}</span><b class="acc-n">${esc(waveLabel(w))}</b>
        <span class="acc-t" title="${esc(w.title || "")}">${esc(shortTitle(w))}</span>
      </button>
      <span class="sub" style="color:${bad ? "var(--bad)" : status === "✓ ОК" ? "var(--good)" : "inherit"}" title="${esc(counts)}">${esc(status)}</span>
      ${playerLink(recs)}${accept}
    </div>
    ${open ? waveBody(A, w, c) : ""}</div>`;
}
function emptyHTML(list) {
    if (!list.length) return "";
    const open = ACC_OPEN.has("__empty");
    return (
        `<div class="acc-g acc-ge"><button class="lnk acc-tg" data-act="accopenk" data-k="__empty">${open ? "▾" : "▸"} <b>Без чек-листа</b></button><span class="sub">${list.length}</span></div>` +
        (open
            ? list
                  .map(({ w }) => `<div class="acc-er" style="--c:${esc(w.color || "var(--line)")}"><b class="acc-n">${esc(waveLabel(w))}</b><span class="acc-t">${esc((w.epicTitle ? w.epicTitle + " · " : "") + shortTitle(w))}</span><span class="sp"></span>${w.asking ? `<span class="sub">${SPIN} составляет…</span>` : `<button class="sm" data-act="accaskone" data-key="${esc(w.key)}">📋 Спросить</button>`}</div>`)
                  .join("")
            : "")
    );
}
/** Список волн (без шапки и панели): его же перерисовывает поиск, не трогая поле ввода. */
export function accListHTML() {
    const A = S.accept || {}, ws = A.waves || [];
    const v = acceptView(ws, viewOpts());
    // заголовки: несколько эпиков — заголовок эпика над его группами; поезда внутри — подзаголовками
    let lastEpic = null;
    const body = v.groups
        .map((g) => {
            const epHead = v.epics > 1 && g.epic !== lastEpic ? `<div class="acc-g ep"><b>📁 ${esc((g.waves[0] && (g.waves[0].w.epicTitle || g.waves[0].w.epic)) || "без эпика")}</b>${g.epic === (S.activeEpic || "") ? '<span class="chip">эта вкладка</span>' : ""}</div>` : "";
            lastEpic = g.epic;
            // подзаголовок — у поезда (его метка и название; эпик уже в заголовке выше); волны слотов эпика — без подзаголовка
            const tr = g.train ? trainOf(g.waves[0].w) : null;
            const sub = tr ? `<div class="acc-g" style="--c:${esc(g.color || "var(--line)")}"><span class="dotc" style="background:${esc(g.color || "var(--line)")}"></span><b>${esc(tr.tag + (tr.title ? " · " + tr.title : ""))}</b><span class="sub">${g.waves.length}${g.need ? " · ждут " + g.need : ""}</span></div>` : "";
            return epHead + sub + g.waves.map(({ w, c }) => waveHTML(A, w, c)).join("");
        })
        .join("");
    const hidden = ACCF.scope === "epic" && S.activeEpic ? ws.filter((w) => w.epic !== S.activeEpic).length : 0;
    const more = hidden ? `<div class="sub" style="margin:10px 2px">Ещё ${hidden} волн(ы) других эпиков — «все эпики» в панели сверху.</div>` : "";
    return (body || `<div class="sub" style="margin:10px 2px">${ACCF.q ? "Ничего не нашлось по «" + esc(ACCF.q) + "»." : "Под этот фильтр волн нет."}</div>`) + emptyHTML(v.empty) + more;
}
export function acceptPanel() {
    const A = S.accept;
    if (!A) return '<div class="sub">Нет данных о приёмке.</div>';
    if (A.brief) {
        loadAccept();
        return '<div class="sub">Загружаю чек-листы приёмки…</div>';
    }
    const ws = A.waves || [];
    if (A.syncing)
        return `<div class="calm acc-sync">${SPIN} Сводятся записи приёмки… После запуска сервера git считает файлы вливов волн (обычно 1–3 мин): до этого чек-листы и вердикты не показываются, отметки ставить нельзя.</div>` + toolsHTML(A);
    if (!ws.length) return toolsHTML(A) + '<div class="sub" style="margin-top:8px">Волн, которые ждут приёмки, нет: всё, что в staging, уже в проде.</div>';
    return toolsHTML(A) + barHTML(ws) + `<div id="acclist">${accListHTML()}</div>`;
}
// ── действия колонки (main.js) ──
export const ACC_ACTS = new Set(["accf", "accgroup", "accscope", "accfold", "accopenk", "accall", "acccmo"]);
export function accAct(a, el) {
    if (a === "accf") {
        ACCF.mode = el.dataset.m;
        saveF();
    } else if (a === "accgroup") {
        ACCF.group = el.dataset.g;
        saveF();
    } else if (a === "accscope") {
        ACCF.scope = el.dataset.s === "all" ? "all" : "epic";
        saveF();
    } else if (a === "accfold" || a === "accopenk") {
        const k = el.dataset.key || el.dataset.k;
        ACC_OPEN.has(k) ? ACC_OPEN.delete(k) : ACC_OPEN.add(k);
        saveOpen();
    } else if (a === "accall") {
        for (const k of [...ACC_OPEN]) if (!k.startsWith("__")) ACC_OPEN.delete(k);
        saveOpen();
    } else if (a === "acccmo") {
        const k = el.dataset.k;
        CM_OPEN.add(k);
        renderSide();
        requestAnimationFrame(() => {
            const f = document.querySelector(k.endsWith("|__vc") ? `[data-accvc="${CSS.escape(k.slice(0, -5))}"]` : `[data-acccm="${CSS.escape(k)}"]`);
            if (f) f.focus();
        });
        return;
    }
    renderSide();
}
/** Поиск по мере набора: перерисовывается только список, поле ввода и фокус остаются. */
export function accSearch(q) {
    ACCF.q = q;
    saveF();
    const el = document.getElementById("acclist");
    if (el) el.innerHTML = accListHTML();
}
// «Приёмка» в ленте задач ведёт к своей волне — раскрыть её карточку, плавно докрутить и подсветить. Фильтр, поиск и вид эпика,
// под которые волна не попала бы, сбрасываются.
export function accJump(key) {
    ACC_OPEN.add(key);
    saveOpen();
    const w = ((S.accept && S.accept.waves) || []).find((x) => x.key === key);
    if (ACCF.mode !== "all" || ACCF.q || (w && ACCF.scope === "epic" && S.activeEpic && w.epic !== S.activeEpic)) {
        ACCF.mode = "all";
        ACCF.q = "";
        if (w && S.activeEpic && w.epic !== S.activeEpic) ACCF.scope = "all";
        saveF();
    }
    renderSide();
    requestAnimationFrame(() => {
        const el = document.querySelector(`.acc-w[data-acckey="${CSS.escape(key)}"]`);
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        el.classList.remove("accflash");
        void el.offsetWidth;
        el.classList.add("accflash");
    });
}
