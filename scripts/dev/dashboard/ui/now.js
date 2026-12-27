// now.js — панель «Сейчас»: режим, здоровье, очередь решений, смена и безопасное состояние.
//
// Первый экран пульта. Не перечисляет подсистемы, а отвечает на пять вопросов: что идёт, что стоит, что требует меня,
// что сделает автоматика, что было без меня. Чат и ветки — drill-down ниже.
//
// Модуль только рисует: правила — в now-rules.js, данные — в S. Ничего не запускает и не меняет.
import { S } from "./state.js";
import { esc, modOn } from "./core.js";
import { ageText, groupItems, healthView, inFlight, modeView, operatorInbox, rankItems, shiftDigest } from "./now-rules.js";

const SHIFT_KEY = "dash.shiftAt";
const SHIFT_DEFAULT_MS = 12 * 3600e3;

/** Начало окна «смены»: отметка прошлого визита или 12 часов для первого раза. */
export function shiftSince() {
    try {
        const v = Number(localStorage.getItem(SHIFT_KEY) || 0);
        return v > 0 ? v : Date.now() - SHIFT_DEFAULT_MS;
    }
    catch {
        return Date.now() - SHIFT_DEFAULT_MS;
    }
}

/** Отметить смену прочитанной: следующий отчёт начнётся с этого момента. */
export function markShiftRead() {
    try {
        localStorage.setItem(SHIFT_KEY, String(Date.now()));
    }
    catch { /* приватный режим */ }
}

const when = (at) => {
    if (!at)
        return "";
    const d = new Date(Number(at));
    return d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

function itemHtml(x, i) {
    const age = x.ageMs != null ? ageText(x.ageMs) : "";
    return `<div class="now-item ${esc(x.k || "info")} ${i === 0 ? "first" : ""}">
        <div class="ni-t">${x.t || esc(x.text || "")}</div>
        ${x.owner || age ? `<div class="ni-m">${x.owner ? `<span>владелец: <b>${esc(x.owner)}</b></span>` : ""}${age ? `<span>${esc(age)}</span>` : ""}</div>` : ""}
        ${x.b ? `<div class="ni-b">${x.b}</div>` : ""}
    </div>`;
}

/** Пункты по смысловым группам: «Вопросы», «Слоты», «staging» — чтобы стена не была плоской. */
function renderGroups(list) {
    let i = 0;
    return Object.entries(groupItems(list))
        .map(([g, arr]) => `<div class="now-group">${esc(g)}</div>` + arr.map((x) => itemHtml(x, i++)).join(""))
        .join("");
}

function shiftRow(label, n, text, tone = "") {
    if (!n)
        return "";
    return `<div class="now-shift-row ${tone}"><span class="k">${esc(label)}</span><b>${n}</b><span class="d">${esc(text || "")}</span></div>`;
}

function shiftHtml(d) {
    if (!d.counts.total)
        return '<div class="now-empty">С прошлого визита ничего заметного: ни вливов, ни падений, ни новых вопросов.</div>';
    const merged = d.merged.concat(d.deployed);
    const oldestQ = d.questions.slice().sort((a, b) => (a.at || 0) - (b.at || 0))[0];
    const waitingText = oldestQ ? "старейший вопрос ждёт " + ageText(oldestQ.ageMs) : (d.waitingJobs[0] ? d.waitingJobs[0].text : "");
    const failedText = d.failed[0] ? d.failed[0].text : "";
    const changedText = d.changed.map((x) => x.label + ": " + x.value).join(" · ");
    const suspText = d.suspicious[0] ? d.suspicious[0].text : "";
    return `<div class="now-shift">
        ${shiftRow("Влилось", d.counts.merged, merged.slice(-2).map((x) => x.text).join(" · "), "ok")}
        ${shiftRow("Упало", d.counts.failed, failedText, d.failed.some((x) => !x.infra) ? "bad" : "warn")}
        ${shiftRow("Ждёт", d.counts.waiting, waitingText, "warn")}
        ${shiftRow("Изменилось", d.counts.changed, changedText, "warn")}
        ${shiftRow("Подозрительно", d.counts.suspicious, suspText, "warn")}
    </div>`;
}

/** Сколько пунктов действительно требует действия — для бейджа раздела «Сейчас». */
export function nowCount(items = []) {
    return rankItems(items, Date.now()).filter((x) => x.k === "bad" || x.k === "go" || x.k === "warn").length;
}

/** Панель «Сейчас». items — attentionItems() из lines.js: с k/group/at/owner. */
export function nowPanel(items = []) {
    if (!S)
        return "";
    const now = Date.now();
    const m = modeView(S.settings || {}, { drain: S.drain });
    const h = healthView(S);
    const ranked = rankItems(items, now);
    const light = S.project?.mode === "light";
    const inbox = light ? operatorInbox(ranked, S.trees) : null;
    const needs = ranked.filter((x) => x.k === "bad" || x.k === "go");
    const waits = ranked.filter((x) => x.k === "warn" && !inbox?.decisions.includes(x));
    const next = (S.trees || [])
        .filter((t) => t.kind === "slot" && t.exists && t.next && ["bad", "go", "warn"].includes(t.next.kind))
        .slice(0, 4);
    const shift = shiftDigest(S, { since: shiftSince(), now });
    const fl = inFlight(S);

    const health = h.items
        .map((x) => `<span class="now-h ${x.tone}" title="${esc(x.hint || "")}"><span class="dot ${x.tone}"></span>${esc(x.label)} <b>${esc(x.value)}</b></span>`)
        .join("");

    const subsystems = [
        ["slots", "Ветки", true],
        ["runs", "Запуски", true],
        ["review", "Ревью", modOn("review")],
        ["ship", "Выкат", modOn("release")],
        ["health", "Здоровье", true],
        ["accept", "Приёмка", modOn("accept")],
        ["orch", "Оркестратор", true],
    ]
        .filter(([, , on]) => on)
        .map(([id, label]) => `<button class="sm" data-act="rail" data-m="${id}">${label}</button>`)
        .join("");

    const lightVerdicts = inbox && modOn("review") ? inbox.verdicts.slice(0, 3).map((v) =>
        `<div class="now-item"><b>${esc(v.title)}</b> · ${esc(v.verdict)}${v.current ? "" : " (код изменился)"}</div>`).join("") : "";
    return `<div class="now">
        ${inbox ? `<div class="now-sec">
            <div class="ns-head"><b>Что требует моего решения</b><span class="chip">${inbox.decisions.length}</span></div>
            ${inbox.decisions.length ? inbox.decisions.slice(0, 4).map(itemHtml).join("") : '<div class="now-empty">Ничего не требует решения.</div>'}
            ${inbox.decisions.length > 4 ? '<button class="sm" data-act="rail" data-m="runs">Все задачи</button>' : ""}
        </div>
        ${modOn("review") ? `<div class="now-sec">
            <div class="ns-head"><b>Вердикты ревью</b><span class="sp"></span><button class="sm" data-act="rail" data-m="review">Подробности</button></div>
            ${lightVerdicts || '<div class="now-empty">Пока нет вердиктов.</div>'}
        </div>` : ""}` : ""}
        <div class="now-mode ${m.tone}">
            <div class="now-mode-head">
                <span class="k">Режим</span><b>${esc(m.label)}</b><span class="sp"></span>
                <button class="sm ghost" data-act="settings" title="Настройки: автокоммит, автовлив, автопоезд">настроить</button>
            </div>
            <div class="now-mode-next">${esc(m.next)}</div>
            <div class="now-flags">${m.flags.map((f) => `<span class="chip">${esc(f)}</span>`).join("")}</div>
        </div>

        <div class="now-health">${health}</div>

        <div class="now-stop ${S.drain ? "on" : ""}">
            <div class="now-stop-txt">
                <b>${S.drain?.standby ? "Ожидание" : S.drain ? "Движение остановлено" : "Безопасное состояние"}</b>
                <span>${S.drain ? `с ${esc(when(S.drain.since))} · ${esc(fl.text)}` : `Стоп всё: новое не стартует, идущее доигрывает. ${esc(fl.text)}`}</span>
            </div>
            <button class="sm ${S.drain ? "" : "danger"}" data-act="${S.drain ? "drainoff" : "drainon"}">${S.drain ? "▶ Снять" : "■ Стоп всё"}</button>
        </div>

        ${!inbox ? `<div class="now-sec">
            <div class="ns-head"><b>Требует меня</b><span class="chip ${needs.length ? "bad" : ""}">${needs.length}</span><span class="sp"></span><button class="sm ghost" data-act="rail" data-m="runs">Задачи</button></div>
            ${needs.length ? renderGroups(needs.slice(0, 4)) : '<div class="now-empty">Ничего не требует решения. Это хороший знак.</div>'}
            ${needs.length > 4 ? `<div class="now-more">ещё ${needs.length - 4} — в «Задачах» и «Запусках»</div>` : ""}
        </div>` : ""}

        <div class="now-sec">
            <div class="ns-head"><b>Стоит</b><span class="chip ${waits.length ? "warn" : ""}">${waits.length}</span><span class="sp"></span></div>
            ${waits.length ? renderGroups(waits.slice(0, 3)) : '<div class="now-empty">Ничего не стоит без причины.</div>'}
            ${waits.length > 3 ? `<div class="now-more">ещё ${waits.length - 3}</div>` : ""}
        </div>

        ${next.length ? `<div class="now-sec">
            <div class="ns-head"><b>Дальше</b><span class="sp"></span><button class="sm ghost" data-act="rail" data-m="slots">Ветки</button></div>
            ${next.map((t) => `<div class="now-next"><span class="tag">${esc(t.tag)}</span><span class="tx">${esc(t.next.text || "")}</span><button class="sm ghost" data-act="slotgo" data-tree="${esc(t.key)}" title="Открыть ветку в фокусе">→</button></div>`).join("")}
        </div>` : ""}

        <div class="now-sec">
            <div class="ns-head"><b>Смена</b><span class="chip">${shift.counts.total}</span><span class="sp"></span><button class="sm ghost" data-act="shiftmark" title="Следующий отчёт начнётся с этого момента">прочитано</button></div>
            <div class="ns-sub">с ${esc(when(shift.since))}</div>
            ${shiftHtml(shift)}
        </div>

        <div class="now-sec">
            <div class="ns-head"><b>Подсистемы</b></div>
            <div class="now-links">${subsystems}</div>
        </div>
    </div>`;
}
