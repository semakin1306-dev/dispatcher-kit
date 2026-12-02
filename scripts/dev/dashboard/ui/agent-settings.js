// agent-settings.js — окно «Настройки»: харнес агента, провайдер (он есть только у acp) и модели ролей.
// При открытии читает GET /api/agent-settings, «Сохранить» шлёт POST; если сервер ответил needsRestart — это
// показывается честно: новые значения заработают после перезапуска диспетчерской, а не сразу.
import { $, call, esc, SPIN, toast } from "./core.js";
import { refresh } from "./data.js";
import { mergeModels, modelsFor, providersForHarness, warnForProvider } from "./agent-settings-rules.js";

// Роли и подписи: ключи — как в контракте API (models: { orch, slot, review }).
const ROLES = [["orch", "Оркестратор"], ["slot", "Слоты"], ["review", "Ревью"]];

// Состояние открытого окна: ответ сервера и выбор человека. Смена харнеса перерисовывает форму, поэтому выбор
// живёт здесь, а не в DOM.
const FORM = { cfg: null, runtime: "", provider: "", models: { orch: "", slot: "", review: "" }, busy: false, note: "", saved: null };

export function openSettings() {
    FORM.cfg = null;
    FORM.saved = null;
    FORM.busy = false;
    FORM.note = "";
    $("mb").innerHTML = '<div class="wph"><h3>Настройки</h3><button class="ghost" data-act="mclose">Закрыть ✕</button></div><div class="sub">' + SPIN + " читаю настройки агента…</div>";
    $("modal").classList.add("on");
    load();
}

async function load() {
    let cfg;
    try {
        cfg = await call("/api/agent-settings");
    }
    catch (e) {
        return fail("Не удалось прочитать настройки: " + (e.message || String(e)));
    }
    if (!cfg || !Array.isArray(cfg.harnesses) || !cfg.harnesses.length)
        return fail("Сервер не прислал список харнесов — показывать нечего.");
    FORM.cfg = cfg;
    const cur = cfg.current || {}, saved = cur.models || {};
    FORM.runtime = cfg.harnesses.some((h) => h.id === cur.runtime) ? cur.runtime : cfg.harnesses[0].id;
    const provs = providersForHarness(cfg.providers, FORM.runtime);
    FORM.provider = cur.provider && provs.some((p) => p.id === cur.provider) ? cur.provider : provs[0] ? provs[0].id : cur.provider || "";
    const m = modelsFor(cfg, FORM.runtime, FORM.provider);
    for (const [role] of ROLES)
        FORM.models[role] = mergeModels(saved[role], m.options, saved[role]);
    paint();
}

function whatSaved(cur) {
    const h = (FORM.cfg.harnesses || []).find((x) => x.id === cur.runtime) || { id: cur.runtime };
    const p = cur.runtime === "acp" ? (FORM.cfg.providers || []).find((x) => x.id === cur.provider) : null;
    return "Харнес: " + (h.label || h.id || "—") + (p ? " · провайдер: " + (p.label || p.id) : "");
}

function paint() {
    if (!FORM.cfg)
        return;
    const mb = $("mb");
    if (FORM.saved) {
        const cur = FORM.saved.current || { runtime: FORM.runtime, provider: FORM.provider }, needs = FORM.saved.needsRestart;
        mb.innerHTML = `<div class="wph"><h3>Настройки сохранены</h3><button class="ghost" data-act="mclose">Закрыть ✕</button></div>
<div class="setok">${needs ? "Сохранено. Нужен перезапуск диспетчерской" : "Сохранено. Перезапуск не нужен"}</div>
<div class="sub">${esc(whatSaved(cur))}</div>
${needs ? '<div class="sub">Новые значения заработают только после перезапуска. До него диспетчерская и агенты работают на прежних настройках.</div>' : ""}
<div class="setfoot"><button class="ghost" data-act="mclose">Позже</button>${needs ? '<button class="primary" id="setRestart">Перезапустить</button>' : '<button class="primary" data-act="mclose">Понятно</button>'}</div>`;
        const b = $("setRestart");
        if (b)
            b.onclick = restart;
        return;
    }
    mb.innerHTML = formHtml();
    bindForm();
}

function formHtml() {
    const cfg = FORM.cfg, provs = providersForHarness(cfg.providers, FORM.runtime), prov = provs.find((p) => p.id === FORM.provider) || null;
    const warn = warnForProvider(prov);
    const harnesses = (cfg.harnesses || []).map((h) => `<option value="${esc(h.id)}"${h.id === FORM.runtime ? " selected" : ""}>${esc(h.label || h.id)}</option>`).join("");
    const provRow = FORM.runtime === "acp"
        ? `<div class="setrow"><label for="setProv">Провайдер</label><select id="setProv">${provs.map((p) => `<option value="${esc(p.id)}"${p.id === FORM.provider ? " selected" : ""}>${esc(p.label || p.id)}</option>`).join("") || '<option value="">— нет провайдеров —</option>'}</select></div>${warn ? `<div class="setwarn">${esc(warn)}</div>` : ""}`
        : "";
    const m = modelsFor(cfg, FORM.runtime, FORM.provider);
    const rows = ROLES.map(([role, label]) => {
        const cur = FORM.models[role] || "";
        const ctl = m.kind === "input"
            ? `<input type="text" id="setM_${role}" value="${esc(cur)}" placeholder="имя модели" autocomplete="off" spellcheck="false">`
            : `<select id="setM_${role}">${m.options.map((o) => `<option value="${esc(o.id)}"${o.id === cur ? " selected" : ""}>${esc(o.label)}</option>`).join("") || '<option value="">— нет моделей —</option>'}</select>`;
        return `<div class="setrow"><label for="setM_${role}">${esc(label)}</label>${ctl}</div>`;
    }).join("");
    return `<div class="wph"><h3>Настройки · провайдер</h3><button class="ghost" data-act="mclose">Закрыть ✕</button></div>
<div class="sub">Харнес — чем диспетчерская запускает агентов; модели ролей действуют на новые запуски. Для claude и codex провайдера нет: его модели задаёт сам харнес.</div>
<div class="setsec"><div class="set-h">Харнес агента</div><div class="setrow"><label for="setHarness">Харнес</label><select id="setHarness">${harnesses}</select></div>${provRow}</div>
<div class="setsec"><div class="set-h">Модели ролей</div><div class="setgrid">${rows}</div>${m.kind === "input" ? '<div class="sub">У codex готового списка моделей нет — имя впишите вручную.</div>' : ""}</div>
<div class="seterr" id="setErr"${FORM.note ? "" : " hidden"}>${esc(FORM.note)}</div>
<div class="setfoot"><button class="ghost" data-act="mclose">Отмена</button><button class="primary" id="setSave"${FORM.busy ? " disabled" : ""}>${FORM.busy ? SPIN + " сохраняю…" : "Сохранить"}</button></div>`;
}

function mergeRoles() {
    const saved = (FORM.cfg.current && FORM.cfg.current.models) || {}, m = modelsFor(FORM.cfg, FORM.runtime, FORM.provider);
    for (const [role] of ROLES)
        FORM.models[role] = mergeModels(saved[role], m.options, FORM.models[role]);
}

function bindForm() {
    const h = $("setHarness"), p = $("setProv");
    if (h)
        h.onchange = () => {
            FORM.runtime = h.value;
            const provs = providersForHarness(FORM.cfg.providers, FORM.runtime);
            if (provs.length && !provs.some((x) => x.id === FORM.provider))
                FORM.provider = provs[0].id;
            FORM.note = "";
            mergeRoles();
            paint();
        };
    if (p)
        p.onchange = () => {
            FORM.provider = p.value;
            FORM.note = "";
            mergeRoles();
            paint();
        };
    for (const [role] of ROLES) {
        const el = $("setM_" + role);
        if (!el)
            continue;
        const put = () => {
            FORM.models[role] = el.value;
        };
        el.oninput = put;
        el.onchange = put;
    }
    const b = $("setSave");
    if (b)
        b.onclick = save;
}

async function save() {
    if (FORM.busy)
        return;
    FORM.busy = true;
    FORM.note = "";
    const b = $("setSave");
    if (b) {
        b.disabled = true;
        b.innerHTML = SPIN + " сохраняю…";
    }
    try {
        const r = await call("/api/agent-settings", { runtime: FORM.runtime, provider: FORM.provider, models: { slot: FORM.models.slot, orch: FORM.models.orch, review: FORM.models.review } });
        if (!r || r.ok === false || r.error)
            throw new Error((r && r.error) || "сервер не подтвердил сохранение");
        FORM.busy = false;
        FORM.saved = { needsRestart: r.needsRestart !== false, current: r.current || null };
        paint();
    }
    catch (e) {
        // ошибку показываем в окне и не закрываем его: человек может поправить выбор и повторить
        FORM.busy = false;
        FORM.note = "Не сохранено: " + (e.message || String(e));
        const err = $("setErr");
        if (err) {
            err.textContent = FORM.note;
            err.hidden = false;
        }
        if (b) {
            b.disabled = false;
            b.textContent = "Сохранить";
        }
    }
}

async function restart() {
    const b = $("setRestart");
    if (b) {
        b.disabled = true;
        b.innerHTML = SPIN + " перезапускаю…";
    }
    try {
        await call("/api/restart", { by: "настройки" });
    }
    catch {
        // служба уходит в перезапуск и может оборвать ответ — это не ошибка сохранения
    }
    $("modal").classList.remove("on");
    await refresh(true);
    toast("Диспетчерская перезапускается: страница переподключится сама.", true);
}

function fail(text) {
    $("mb").innerHTML = `<div class="wph"><h3>Настройки</h3><button class="ghost" data-act="mclose">Закрыть ✕</button></div><div class="seterr">${esc(text)}</div>
<div class="setfoot"><button class="ghost" data-act="mclose">Закрыть</button><button class="primary" id="setRetry">Повторить</button></div>`;
    const b = $("setRetry");
    if (b)
        b.onclick = () => {
            b.disabled = true;
            b.innerHTML = SPIN + " читаю…";
            load();
        };
}
