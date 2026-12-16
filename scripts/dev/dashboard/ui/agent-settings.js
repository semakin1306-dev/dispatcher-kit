// agent-settings.js — окно «Настройки»: харнес, провайдер и модель КАЖДОЙ роли (оркестратор, слоты, ревью) и
// переопределение харнеса/модели для отдельного слота (тестовые слоты для сравнения моделей).
// Роль может идти своим харнесом: например, слоты — opencode CLI на бесплатных моделях, оркестратор — DeepSeek
// Harness на PlusVibe. Модель слота и его харнес сохраняются сразу (POST /api/slot-model) и не требуют перезапуска:
// их читают при следующем запуске агента. Настройки ролей пишутся в конфиг проекта и требуют перезапуска службы.
import { $, call, esc, SPIN, toast } from "./core.js";
import { refresh } from "./data.js";
import { VIEW_EPIC } from "./state.js";
import { configuredModel, mergeModels, modelsFor, modelsOfProvider, pickProvider, providerOfRoute, providersForHarness, warnForProvider } from "./agent-settings-rules.js";

// Роли и подписи: ключи — как в контракте API (models: { orch, slot, review }).
const ROLES = [["orch", "Оркестратор"], ["slot", "Слоты"], ["review", "Ревью A"], ["reviewB", "Ревью Б"], ["visual", "UI-аудит"]];
const optionalRole = (role) => role === "reviewB" || role === "visual";
const inheritedModel = "— наследовать модель роли —";

// Состояние открытого окна: ответ сервера и выбор человека. Смена харнеса/провайдера перерисовывает форму,
// поэтому выбор живёт здесь, а не в DOM.
const FORM = {
    cfg: null,
    roleRt: { orch: "", slot: "", review: "", reviewB: "", visual: "" },
    roleProv: { orch: "", slot: "", review: "", reviewB: "", visual: "" },
    models: { orch: "", slot: "", review: "", reviewB: "", visual: "" },
    fallbacks: { orch: "", slot: "", review: "", reviewB: "", visual: "" },
    busy: false,
    note: "",
    saved: null,
    epic: "",
    epicRt: { orch: "", slot: "", review: "", reviewB: "", visual: "" },
    epicProv: { orch: "", slot: "", review: "", reviewB: "", visual: "" },
    epicModels: { orch: "", slot: "", review: "", reviewB: "", visual: "" },
};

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
    loadRoles();
    setupEpic(VIEW_EPIC);
    paint();
}

/** Резерв роли: платная модель на случай, когда бесплатная упёрлась в лимит. Пусто — резерва нет. */
function fallbackControl(role, rt, cur) {
    const cfg = FORM.cfg;
    let opts;
    if (rt === "acp") opts = (cfg.providers || []).flatMap((p) => p.models || []);
    else {
        const m = modelsFor(cfg, rt, "");
        if (m.kind === "input")
            return `<input type="text" id="setFB_${role}" value="${esc(cur)}" placeholder="резерв (пусто — без резерва)" autocomplete="off" spellcheck="false">`;
        opts = m.options;
    }
    return `<select id="setFB_${role}" title="Платная модель-резерв: включается, когда основная упёрлась в лимит">` +
        `<option value="">— резерв: нет —</option>` +
        (cur && !opts.some((o) => o.id === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : "") +
        opts.map((o) => `<option value="${esc(o.id)}"${o.id === cur ? " selected" : ""}>${esc(o.label || o.id)}</option>`).join("") +
        `</select>`;
}

/** Модели, которые предлагает харнес: у acp — по провайдеру, у codex — свободный ввод. */
function modelControl(role, rt, cur) {
    const cfg = FORM.cfg, provs = providersForHarness(cfg.providers, rt);
    const empty = optionalRole(role) ? "— модель не задана —" : "";
    if (rt === "acp") {
        const prov = pickProvider(provs, FORM.roleProv[role]);
        FORM.roleProv[role] = prov;
        const p = provSelect("setP_" + role, provs, prov), m = modelSelect("setM_" + role, modelsOfProvider(provs, prov), cur, empty);
        const warn = warnForProvider(provs.find((x) => x.id === prov));
        return `<div class="setpair">${p}${m}</div>${warn ? `<div class="setwarn">${esc(warn)}</div>` : ""}`;
    }
    const m = modelsFor(cfg, rt, "");
    return m.kind === "input"
        ? `<input type="text" id="setM_${role}" value="${esc(cur)}" placeholder="имя модели" autocomplete="off" spellcheck="false">`
        : modelSelect("setM_" + role, m.options, cur, empty);
}

function formHtml() {
    const cfg = FORM.cfg;
    const harnesses = (cfg.harnesses || [])
        .map((h) => `<option value="${esc(h.id)}"${h.id === FORM.roleRt.slot ? " selected" : ""}>${esc(h.label || h.id)}</option>`)
        .join("");
    const rows = ROLES.map(([role, label]) => {
        const rt = FORM.roleRt[role] || cfg.harnesses[0].id;
        const hsel = `<select id="setRT_${role}">${(cfg.harnesses || []).map((h) =>
            `<option value="${esc(h.id)}"${h.id === rt ? " selected" : ""}>${esc(h.label || h.id)}</option>`).join("")}</select>`;
        return `<div class="setrow"><label for="setRT_${role}">${esc(label)}</label>
<div class="settriple">${hsel}${modelControl(role, rt, FORM.models[role] || "")}${fallbackControl(role, rt, FORM.fallbacks[role] || "")}</div></div>`;
    }).join("");
    const slots = (cfg.slots || []).length ? slotsHtml(cfg) : "";
    return `<div class="wph"><h3>Настройки · провайдер</h3><button class="ghost" data-act="mclose">Закрыть ✕</button></div>
<div class="sub">У каждой роли свой харнес, провайдер и модель: слоты можно держать на opencode CLI с бесплатными моделями,
оркестратора — на DeepSeek Harness. Модели действуют на новые запуски.</div>
<div class="setsec"><div class="set-h">Харнес по умолчанию</div><div class="setrow"><label for="setHarness">Все роли</label>
<select id="setHarness">${harnesses}</select></div>
<div class="sub">Меняет харнес всех ролей. Ниже можно настроить каждую роль отдельно.</div></div>
<div class="setsec"><div class="set-h">Роли: харнес, провайдер, модель</div><div class="setgrid">${rows}</div></div>
<details class="setsec" id="reliability"><summary>Надёжность агентов · модели, процессы и приёмка</summary><div class="sub"></div></details>
${epicSection()}
${slots}
<div class="seterr" id="setErr"${FORM.note ? "" : " hidden"}>${esc(FORM.note)}</div>
<div class="setfoot"><button class="ghost" data-act="mclose">Отмена</button>
<button class="primary" id="setSave"${FORM.busy ? " disabled" : ""}>${FORM.busy ? SPIN + " сохраняю…" : "Сохранить"}</button></div>`;
}

/** Раздел «слот»: свой харнес и своя модель — для сравнения моделей на тестовых слотах. */
function slotsHtml(cfg) {
    const rows = (cfg.slots || []).map((s) => {
        const rt = s.runtime || FORM.roleRt.slot || cfg.harnesses[0].id;
        const hsel = `<select id="setSR_${s.id}">${(cfg.harnesses || []).map((h) =>
            `<option value="${esc(h.id)}"${h.id === rt ? " selected" : ""}>${esc(h.label || h.id)}</option>`).join("")}</select>`;
        return `<div class="setrow"><label for="setSR_${esc(s.id)}" title="${esc(s.id)}">${esc(s.title || s.id)}</label>
<div class="setpair">${hsel}${slotModelControl(s, rt)}</div></div>`;
    }).join("");
    return `<div class="setsec"><div class="set-h">Харнес и модель конкретного слота</div>
<div class="sub">Пусто — слот идёт на харнесе и модели роли «Слоты». Выбор сохраняется сразу и действует со следующего
запуска агента: так удобно завести тестовые слоты и сравнить качество разных моделей.</div>
<div class="setgrid">${rows}</div></div>`;
}

/** Модель слота под его харнес. */
function slotModelControl(s, rt) {
    const cfg = FORM.cfg, provs = providersForHarness(cfg.providers, rt);
    if (rt === "acp") {
        const prov = pickProvider(provs, providerOfRoute(s.model));
        const opts = modelsOfProvider(provs, prov);
        const cur = opts.some((o) => o.id === s.model) ? s.model : "";
        return `<div class="setpair">${provSelect("setSP_" + s.id, provs, prov)}${modelSelect("setSM_" + s.id, opts, cur, inheritedModel)}</div>`;
    }
    const m = modelsFor(cfg, rt, "");
    const cur = m.kind === "input" ? s.model || "" : (m.options.some((o) => o.id === s.model) ? s.model : "");
    return m.kind === "input"
        ? `<input type="text" id="setSM_${s.id}" value="${esc(cur)}" placeholder="имя модели" autocomplete="off" spellcheck="false">`
        : modelSelect("setSM_" + s.id, m.options, cur, inheritedModel);
}

/** Селект провайдера роли. */
function provSelect(id, provs, cur) {
    const opts = provs.map((p) => `<option value="${esc(p.id)}"${p.id === cur ? " selected" : ""}>${esc(p.label || p.id)}</option>`).join("");
    return `<select id="${id}">${opts || '<option value="">— нет провайдеров —</option>'}</select>`;
}

/** Селект модели роли по списку провайдера. */
function modelSelect(id, opts, cur, empty = "") {
    const html = opts.map((o) => `<option value="${esc(o.id)}"${o.id === cur ? " selected" : ""}>${esc(o.label)}</option>`).join("");
    const blank = empty || (!html ? "— нет моделей —" : "");
    return `<select id="${id}">${blank ? `<option value="">${esc(blank)}</option>` : ""}${html}</select>`;
}

/** Пересчитать харнес, провайдера и модель каждой роли по текущему конфигу. */
function loadRoles() {
    const cfg = FORM.cfg, cur = cfg.current || {}, saved = cur.models || {}, curProv = cur.providers || {};
    const curRt = cur.runtimes || {};
    for (const [role] of ROLES) {
        const rt = curRt[role] || cur.runtime || cfg.harnesses[0].id;
        FORM.fallbacks[role] = cur.fallbacks?.[role] || "";
        FORM.roleRt[role] = rt;
        const provs = providersForHarness(cfg.providers, rt);
        FORM.roleProv[role] = pickProvider(provs, curProv[role] || providerOfRoute(saved[role]));
        const opts = rt === "acp" ? modelsOfProvider(provs, FORM.roleProv[role]) : modelsFor(cfg, rt, "").options;
        FORM.models[role] = configuredModel(rt, opts, saved[role], optionalRole(role));
    }
}


/** Раздел «настройки эпика»: у эпика свои харнесы и модели ролей, конфиг проекта и другие эпики не задеваются. */
function epicSection() {
    const cfg = FORM.cfg;
    const epics = cfg.epics || [];
    if (!epics.length)
        return "";
    const opts = epics.map((e) => `<option value="${esc(e.id)}"${e.id === FORM.epic ? " selected" : ""}>${esc(e.title || e.id)}</option>`).join("");
    const rows = ROLES.map(([role, label]) => {
        const rt = FORM.epicRt[role] || cfg.harnesses[0].id;
        const hsel = `<select id="setERT_${role}">${(cfg.harnesses || []).map((h) =>
            `<option value="${esc(h.id)}"${h.id === rt ? " selected" : ""}>${esc(h.label || h.id)}</option>`).join("")}</select>`;
        return `<div class="setrow"><label for="setERT_${role}">${esc(label)}</label>
<div class="setpair">${hsel}${epicModelControl(role, rt, FORM.epicModels[role] || "")}</div></div>`;
    }).join("");
    return `<div class="setsec"><div class="set-h">Настройки эпика</div>
<div class="setrow"><label for="setEpic">Эпик</label><select id="setEpic">${opts}</select></div>
<div class="sub">Свои харнесы и модели ролей для агентов этого эпика. Действуют на их новые запуски; другие эпики и
общий конфиг проекта не меняются. Пустая роль — значение из общего конфига.</div>
<div class="setgrid">${rows}</div>
<div class="setfoot"><button class="primary" id="setEpicSave">Сохранить эпик</button></div></div>`;
}

/** Модель роли эпика: как у ролей, но со своими id и состоянием. */
function epicModelControl(role, rt, cur) {
    const cfg = FORM.cfg, provs = providersForHarness(cfg.providers, rt);
    const empty = optionalRole(role) ? inheritedModel : "";
    if (rt === "acp") {
        const prov = pickProvider(provs, FORM.epicProv[role]);
        FORM.epicProv[role] = prov;
        const p = `<select id="setEP_${role}">${provs.map((x) =>
            `<option value="${esc(x.id)}"${x.id === prov ? " selected" : ""}>${esc(x.label || x.id)}</option>`).join("")}</select>`;
        const m = modelSelect("setEM_" + role, modelsOfProvider(provs, prov), cur, empty);
        return `<div class="setpair">${p}${m}</div>`;
    }
    const m = modelsFor(cfg, rt, "");
    return m.kind === "input"
        ? `<input type="text" id="setEM_${role}" value="${esc(cur)}" placeholder="имя модели" autocomplete="off" spellcheck="false">`
        : modelSelect("setEM_" + role, m.options, cur, empty);
}

/** Заполнить состояние эпика из его записи (или из общего конфига, если у эпика своих настроек нет). */
function setupEpic(prefer = "") {
    const cfg = FORM.cfg, epics = cfg.epics || [];
    if (!epics.length)
        return;
    const id = epics.some((e) => e.id === prefer) ? prefer : (FORM.epic && epics.some((e) => e.id === FORM.epic) ? FORM.epic : epics[0].id);
    FORM.epic = id;
    const rec = epics.find((e) => e.id === id) || { agent: {} };
    const a = rec.agent || {}, aRt = a.runtimes || {}, aM = a.models || {};
    const cur = cfg.current || {}, curRt = cur.runtimes || {}, curM = cur.models || {};
    for (const [role] of ROLES) {
        const baseRuntime = curRt[role] || cur.runtime || cfg.harnesses[0].id;
        const rt = aRt[role] || baseRuntime;
        const model = aM[role] || (!optionalRole(role) && rt === baseRuntime ? curM[role] : "");
        FORM.epicRt[role] = rt;
        const provs = providersForHarness(cfg.providers, rt);
        FORM.epicProv[role] = pickProvider(provs, providerOfRoute(model));
        const opts = rt === "acp" ? modelsOfProvider(provs, FORM.epicProv[role]) : modelsFor(cfg, rt, "").options;
        FORM.epicModels[role] = configuredModel(rt, opts, model, optionalRole(role));
    }
}

function bindForm() {
    const all = $("setHarness");
    if (all)
        all.onchange = () => {
            for (const [role] of ROLES)
                switchHarness(role, all.value);
            FORM.note = "";
            paint();
        };
    for (const [role] of ROLES) {
        const h = $("setRT_" + role), p = $("setP_" + role), m = $("setM_" + role), fallback = $("setFB_" + role);
        if (h)
            h.onchange = () => {
                switchHarness(role, h.value);
                FORM.note = "";
                paint();
            };
        if (p)
            p.onchange = () => {
                FORM.roleProv[role] = p.value;
                const opts = modelsOfProvider(providersForHarness(FORM.cfg.providers, FORM.roleRt[role]), p.value);
                FORM.models[role] = mergeModels("", opts, "", optionalRole(role));
                FORM.note = "";
                paint();
            };
        if (m) {
            const put = () => {
                FORM.models[role] = m.value;
            };
            m.oninput = put;
            m.onchange = put;
        }
        if (fallback)
            fallback.oninput = () => { FORM.fallbacks[role] = fallback.value; };
    }
    for (const s of FORM.cfg.slots || []) {
        const h = $("setSR_" + s.id), p = $("setSP_" + s.id), m = $("setSM_" + s.id);
        if (h)
            h.onchange = () => {
                h.disabled = true;
                void saveSlot(s, "", h.value).then(() => { if (h.isConnected) paint(); });
            };
        if (p)
            p.onchange = () => {
                const opts = modelsOfProvider(providersForHarness(FORM.cfg.providers, s.runtime || FORM.roleRt.slot), p.value);
                saveSlot(s, opts[0] ? opts[0].id : "");
            };
        if (m)
            m.onchange = () => saveSlot(s, m.value);
    }
    const ep = $("setEpic");
    if (ep)
        ep.onchange = () => {
            FORM.epic = ep.value;
            setupEpic(ep.value);
            FORM.note = "";
            paint();
        };
    for (const [role] of ROLES) {
        const h = $("setERT_" + role), p = $("setEP_" + role), m = $("setEM_" + role);
        if (h)
            h.onchange = () => {
                FORM.epicRt[role] = h.value;
                const provs = providersForHarness(FORM.cfg.providers, h.value);
                FORM.epicProv[role] = pickProvider(provs, FORM.epicProv[role]);
                const opts = h.value === "acp" ? modelsOfProvider(provs, FORM.epicProv[role]) : modelsFor(FORM.cfg, h.value, "").options;
                FORM.epicModels[role] = mergeModels("", opts, FORM.epicModels[role], optionalRole(role));
                paint();
            };
        if (p)
            p.onchange = () => {
                FORM.epicProv[role] = p.value;
                const opts = modelsOfProvider(providersForHarness(FORM.cfg.providers, FORM.epicRt[role]), p.value);
                FORM.epicModels[role] = mergeModels("", opts, "", optionalRole(role));
                paint();
            };
        if (m) {
            const put = () => {
                FORM.epicModels[role] = m.value;
            };
            m.oninput = put;
            m.onchange = put;
        }
    }
    const es = $("setEpicSave");
    if (es)
        es.onclick = saveEpic;
    const b = $("setSave");
    if (b)
        b.onclick = save;
}

/** Сохранить настройки эпика: без перезапуска, их читает запуск агента. */
async function saveEpic() {
    try {
        const r = await call("/api/epic-agent", {
            epic: FORM.epic,
            runtimes: { ...FORM.epicRt },
            models: { ...FORM.epicModels },
        });
        if (!r || r.ok === false)
            throw new Error((r && r.error) || "сервер не подтвердил");
        const rec = (FORM.cfg.epics || []).find((e) => e.id === FORM.epic);
        if (rec)
            rec.agent = r.agent || {};
        toast("Настройки эпика " + FORM.epic + " сохранены", true);
    }
    catch (e) {
        FORM.note = "Эпик не сохранён: " + (e.message || String(e));
        const err = $("setErr");
        if (err) {
            err.textContent = FORM.note;
            err.hidden = false;
        }
    }
}

/** Сменить харнес роли: провайдер и модель берём из списка нового харнеса. */
function switchHarness(role, rt) {
    if (rt !== FORM.roleRt[role])
        FORM.fallbacks[role] = "";
    FORM.roleRt[role] = rt;
    const provs = providersForHarness(FORM.cfg.providers, rt);
    FORM.roleProv[role] = pickProvider(provs, FORM.roleProv[role]);
    const opts = rt === "acp" ? modelsOfProvider(provs, FORM.roleProv[role]) : modelsFor(FORM.cfg, rt, "").options;
    FORM.models[role] = mergeModels("", opts, FORM.models[role], optionalRole(role));
}

/** Сохранить харнес и модель слота сразу: перезапуск не нужен. */
async function saveSlot(s, model, runtime = s.runtime || "") {
    try {
        const r = await call("/api/slot-model", { slot: s.id, runtime, model: model || "" });
        if (!r || r.ok === false)
            throw new Error((r && r.error) || "сервер не подтвердил");
        s.runtime = r.runtime || "";
        s.model = r.model || "";
        toast("Слот " + s.id + ": харнес и модель сохранены", true);
    }
    catch (e) {
        FORM.note = "Слот не сохранён: " + (e.message || String(e));
        const err = $("setErr");
        if (err) {
            err.textContent = FORM.note;
            err.hidden = false;
        }
    }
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
        // provider — для совместимости: провайдер слота (нужен только когда слоты идут на acp).
        const provider = FORM.roleRt.slot === "acp" ? providerOfRoute(FORM.models.slot) : "";
        const fallbacks = Object.fromEntries(ROLES.map(([role]) => [role, FORM.fallbacks[role].trim()])
            .filter(([role, value]) => value !== (FORM.cfg.current?.fallbacks?.[role] || "")));
        const r = await call("/api/agent-settings", {
            runtime: FORM.roleRt.slot,
            runtimes: { ...FORM.roleRt },
            provider,
            models: Object.fromEntries(ROLES.map(([role]) => [role, FORM.models[role]])),
            fallbacks,
        });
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

function whatSaved(cur) {
    const names = (FORM.cfg.harnesses || []).map((h) => [h.id, h.label || h.id]);
    const label = (id) => (names.find((x) => x[0] === id) || [id, id])[1];
    const per = ROLES.map(([role, title]) => title + ": " + label((cur.runtimes || {})[role] || cur.runtime)).join(" · ");
    return cur.runtime === "acp" ? "ACP · " + per : per;
}

function paint() {
    if (!FORM.cfg)
        return;
    const mb = $("mb");
    if (FORM.saved) {
        const cur = FORM.saved.current || { runtime: FORM.roleRt.slot, runtimes: FORM.roleRt }, needs = FORM.saved.needsRestart;
        mb.innerHTML = `<div class="wph"><h3>Настройки сохранены</h3><button class="ghost" data-act="mclose">Закрыть ✕</button></div>
<div class="setok">${needs ? "Сохранено. Нужен перезапуск диспетчерской" : "Сохранено. Перезапуск не нужен"}</div>
<div class="sub">${esc(whatSaved(cur))}</div>
${needs ? '<div class="sub">Новые значения заработают только после перезапуска. До него диспетчерская ' +
        'и агенты работают на прежних настройках.</div>' : ""}
<div class="setfoot"><button class="ghost" data-act="mclose">Позже</button>${
    needs ? '<button class="primary" id="setRestart">Перезапустить</button>'
        : '<button class="primary" data-act="mclose">Понятно</button>'}</div>`;
        const b = $("setRestart");
        if (b)
            b.onclick = restart;
        return;
    }
    mb.innerHTML = formHtml();
    const box = $("reliability");
    box.ontoggle = async () => {
        if (!box.open) return;
        const out = box.querySelector("div");
        out.textContent = "Сверяем профили…";
        try {
            const data = await call("/api/reliability");
            const lines = [];
            const health = data.factory;
            if (health) {
                lines.push("Режимы фабрики · "+(health.enabled.join(", ") || "выключены"));
                for (const [label,d] of [["Данные",health.data],["Проект",health.repo]])
                    lines.push(label+" · свободно "+(d.free ?? "?")+" МиБ · порог "+(d.required ?? "?")+" МиБ"+(d.ok ? "" : " · проверьте диск"));
                const cage = health.sandbox;
                lines.push("Песочница · "+(!cage.enabled ? "выключена" : cage.installed ? "Bubblewrap установлен" : "недоступна"));
                if (health.provider) lines.push("Каталог Codex · "+health.provider.health+" · "+health.provider.models.join(", "));
                lines.push("Агенты · "+health.agents.length+" · задания · "+health.jobs.length+" · процессы песочницы · "+health.workers.length);
                for (const x of health.agents) lines.push([x.key,x.runtime,x.model,x.blocked ? "заблокирован" : x.busy ? "занят" : "свободен"].join(" · "));
                for (const x of health.jobs) lines.push([x.tree,x.task,x.state].join(" · "));
                for (const x of health.workers) lines.push([x.key,"PID "+(x.pid || "…"),x.readOnly ? "чтение" : "рабочий процесс"].join(" · "));
            }
            for (const x of data.models || []) lines.push([x.runtime,x.model || "умолчание","вызовов "+x.calls,"ошибок "+x.failed,"неясных "+x.unknown,
                "резервов "+x.reserves,"повторов "+x.repeated,"токенов повторно "+x.retryTokens,"из кеша "+x.cacheRead,"фрагментов повторно использовано "+x.reused].join(" · "));
            for (const x of data.factoryEvents || []) if (x.type !== "factory.process.end")
                lines.push([x.key || x.tree,x.type,x.wanted,x.model,x.why || x.proof].filter(Boolean).join(" · "));
            if (data.quota) lines.push("Квота Codex · "+data.quota);
            for (const x of data.quarantine || []) lines.push("Карантин · "+x.key+" · "+(x.dir || x.error));
            for (const x of data.audits || []) lines.push("Аудит · "+x.tree+" · "+x.reviewer+" · "+x.done+"/"+x.total+(x.reused ? " из сохранённых" : ""));
            const names = { changed:"изменён", missing:"отсутствует", kept:"чужой", skipped:"пропущен" };
            for (const {label,skills} of data.profiles) {
                const diff = skills.filter(x => x.status !== "same");
                lines.push(label+" · совпадают "+(skills.length-diff.length)+" из "+skills.length);
                for (const x of diff) lines.push(x.name+" — "+names[x.status]+(x.line ? ", строка "+x.line : ""));
            }
            lines.push("Незакрытые операции · "+data.active.length);
            for (const x of data.active) lines.push([x.key,x.wave,x.state,x.attempt].join(" · "));
            lines.push("Расход по последним 8 МБ журнала");
            for (const x of data.usage) lines.push([x.slot,x.wave,x.tokens+" токенов",x.rereads+"/"+x.reads+" повторных чтений",
                "восстановление "+x.recovery,"ревью "+x.review,"без замера "+x.unmeasured].join(" · "));
            for (const x of data.checks) if (x.warnings.length) lines.push(x.key+" "+x.wave+" — "+x.warnings.join(", "));
            lines.push("Ручные сценарии · "+data.cases+" в базе, "+data.related.length+" для повторной проверки");
            for (const x of data.related) lines.push([x.first.wave,x.where,x.todo,x.expect,x.owner?"только владелец":""].join(" · "));
            out.style.whiteSpace = "pre-wrap";
            out.textContent = lines.join("\n");
        } catch (e) { out.textContent = e.message; }
    };
    bindForm();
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
