// agent-settings.mjs — настройки агента и провайдера для окна настроек: каталог выбора и запись в конфиг проекта.
// Чистый слой: ни HTTP, ни страницы — только данные каталога, проверка присланного и файл конфига.
//
// Кто зовёт: http.mjs — GET /api/agent-settings (каталог для окна) и POST /api/agent-settings (сохранение); тесты —
// agent-settings.test.mjs.
//
// Что можно менять: agent.runtime, agent.bin и agent.models.<роль>. agent.proxy не трогается: это туннель, а не выбор
// из окна. Перед записью — копия файла `<файл>.prev`; после записи результат проверяется тем же loadProject, что и при
// запуске, и плохой конфиг откатывается из копии: окно не должно оставить диспетчерскую без рабочего конфига.
//
// Маршрут ACP — пара «провайдер, модель» в виде JSON-строки (agent.models.<роль>): `["polza","deepseek/…"]`.
// У claude модели — имена, у codex список пуст: там свободный ввод. Провайдер в конфиге не хранится отдельным полем,
// он читается из первого элемента маршрута слота, поэтому current() показывает его окну.
import fs from "node:fs";
import path from "node:path";
import { PROJECT, loadEpics, saveEpics } from "../slots.mjs";
import { RUNTIMES, loadProject, projectFile } from "../project.mjs";
import { writeAtomicSync } from "./store.mjs";

/** Рантаймы агента для окна настроек: id — как в конфиге проекта, подпись — человеку. */
export const HARNESSES = [
    { id: "claude", label: "Claude Code" },
    { id: "codex", label: "Codex CLI" },
    { id: "acp", label: "DeepSeek Harness" },
    { id: "opencode", label: "opencode CLI" },
];

/**
 * Провайдеры ACP: маршрут модели начинается с провайдера. requiresEnv — переменная окружения с ключом; у аккаунта
 * DeepSeek ключ живёт в хранилище DSH, переменной нет.
 */
export const PROVIDERS = {
    acp: [
        { id: "deepseek", label: "DeepSeek API", requiresEnv: "DEEPSEEK_API_KEY" },
        { id: "deepseek-account", label: "DeepSeek (аккаунт)" },
        { id: "polza", label: "Polza AI", requiresEnv: "POLZA_AI_API_KEY" },
        { id: "plusvibe", label: "PlusVibe", requiresEnv: "PLUSVIBE_API_KEY" },
        { id: "opencode", label: "OpenCode (Console)" },
        { id: "opencode-go-key", label: "OpenCode Go (личный ключ)", requiresEnv: "OPENCODE_API_KEY" },
    ],
};

const route = (provider, model, label) => ({ id: JSON.stringify([provider, model]), label, provider });

/** Модели по рантайму. id у acp — маршрут JSON-строкой (ровно то, что лежит в agent.models). */
export const MODELS = {
    claude: [
        { id: "claude-opus-5-5", label: "Opus 5.5" },
        { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
        { id: "claude-fable-5-1", label: "Fable 5.1" },
        { id: "claude-haiku-5-5", label: "Haiku 5.5" },
    ],
    codex: [],
    // opencode: список для окна — его бесплатные модели и модели подписки Go. Список статичный: у рантайма нет каталога,
    // который диспетчерская могла бы спросить, а имя модели в окне всё равно можно вписать вручную.
    opencode: [
        { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash (бесплатная)" },
        { id: "opencode/flint-40b-free", label: "Flint 40B (бесплатная)" },
        { id: "opencode/mimo-v2.6-flash-free", label: "MiMo V2.6 Flash (бесплатная)" },
        { id: "opencode/hy4-flash-free", label: "Hy4 Flash (бесплатная)" },
        { id: "opencode/nemotron-3.5-lightning-free", label: "Nemotron 3.5 Lightning (бесплатная)" },
        { id: "opencode/nemotron-3.5-super-vl-free", label: "Nemotron 3.5 Super VL (бесплатная)" },
        { id: "opencode/iceman-free", label: "Iceman (бесплатная)" },
        { id: "opencode/seaglass-alpha-free", label: "Seaglass Alpha (бесплатная)" },
        { id: "opencode/tidepool-alpha-free", label: "Tidepool Alpha (бесплатная)" },
        { id: "opencode-go/kimi-k3", label: "Kimi K3 (подписка Go)" },
        { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash (подписка Go)" },
        { id: "opencode-go/glm-5.3-flash", label: "GLM-5.3 Flash (подписка Go)" },
    ],
    acp: [
        route("deepseek-official", "deepseek-v4-flash", "DeepSeek V4 Flash"),
        route("deepseek-account", "deepseek-flash", "DeepSeek Flash (аккаунт)"),
        route("deepseek-account", "deepseek-v4-pro", "DeepSeek V4 Pro (аккаунт)"),
        route("polza", "deepseek/deepseek-v4.1-flash", "DeepSeek 4.1 Flash (Polza)"),
        route("polza", "deepseek/deepseek-v4-pro", "DeepSeek V4 Pro (Polza)"),
        route("plusvibe", "deepseek-v4.1-flash-1017", "DeepSeek V4.1 Flash 1017 (PlusVibe)"),
        route("plusvibe", "deepseek-v4-flash-0731:free", "DeepSeek V4 Flash 0731 (PlusVibe, free)"),
        route("plusvibe", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash (PlusVibe)"),
        route("opencode", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash (Console)"),
        route("opencode", "claude-sonnet-5-5", "Claude Sonnet 5.5 (Console)"),
        route("opencode", "kimi-k3", "Kimi K3 (Console)"),
        route("opencode-go-key", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash (Go, ключ)"),
        route("opencode-go-key", "deepseek-v4-pro", "DeepSeek V4 Pro (Go, ключ)"),
        route("opencode-go-key", "claude-haiku-5-5", "Claude Haiku 5.5 (Go, ключ)"),
    ],
};

/** Роли моделей в конфиге: оркестратор, слот, ревью. */
export const ROLES = ["orch", "slot", "review", "reviewB", "visual"];

const text = (v) => (typeof v === "string" ? v : "");
const fail = (m) => { throw new Error(m); };
const DEFAULT_BIN = { claude: "", codex: "", acp: "dsh", opencode: "opencode" };

/** Разобрать маршрут ACP: JSON-массив из двух непустых строк; не маршрут — null. */
function parseRoute(value) {
    if (typeof value !== "string" || !value.trim()) return null;
    let v;
    try {
        v = JSON.parse(value);
    }
    catch {
        return null;
    }
    return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "string" && x.trim()) ? v : null;
}

/** Провайдер из маршрута слота: первый элемент; пусто — маршрута нет или он не разбирается. */
export const providerOf = (routeText) => {
    const r = parseRoute(routeText);
    return r ? r[0] : "";
};

/** Имя провайдера в окне: у DeepSeek API маршрут DSH начинается с `deepseek-official`, провайдер в каталоге — `deepseek`. */
const canonicalProvider = (id) => (id === "deepseek-official" ? "deepseek" : id);

/**
 * Текущие настройки агента: рантайм, провайдер (для acp — из маршрута слота, для совместимости окна), бинарник,
 * прокси, модели ролей и провайдер каждой роли отдельно (`providers`): у ролей бывают разные провайдеры.
 */
export function current(project = PROJECT) {
    const a = (project && project.agent) || {}, m = a.models || {};
    const models = { orch: text(m.orch), slot: text(m.slot), review: text(m.review) };
    // Ревьюер Б и визуальный приёмщик — необязательные роли: в ответе они есть, только когда их настроили.
    if (text(m.reviewB)) models.reviewB = text(m.reviewB);
    if (text(m.visual)) models.visual = text(m.visual);
    // Резерв ролей для балансировщика: показываем только заданные, чтобы старые ответы не менялись.
    const fbRaw = (a.fallbacks && typeof a.fallbacks === "object") ? a.fallbacks : {};
    const fallbacks = {};
    for (const role of ROLES) if (text(fbRaw[role])) fallbacks[role] = text(fbRaw[role]);
    const runtime = text(a.runtime);
    const providers = {};
    if (runtime === "acp") {
        for (const role of ["orch", "slot", "review"]) providers[role] = canonicalProvider(providerOf(models[role]));
        if (models.reviewB) providers.reviewB = canonicalProvider(providerOf(models.reviewB));
        if (models.visual) providers.visual = canonicalProvider(providerOf(models.visual));
    }
    const per = (a.runtimes && typeof a.runtimes === "object" && !Array.isArray(a.runtimes)) ? a.runtimes : {};
    const runtimes = { orch: text(per.orch) || runtime, slot: text(per.slot) || runtime, review: text(per.review) || runtime };
    if (text(per.reviewB)) runtimes.reviewB = text(per.reviewB);
    if (text(per.visual)) runtimes.visual = text(per.visual);
    return {
        runtime,
        runtimes,
        provider: runtime === "acp" ? providers.slot : "",
        providers,
        bin: text(a.bin),
        proxy: text(a.proxy),
        models,
        ...(Object.keys(fallbacks).length ? { fallbacks } : {}),
    };
}

/** Каталог для окна: харнесы, провайдеры (у acp), модели по рантайму и текущее состояние конфига. */
export function catalog(project = PROJECT) {
    // Окну провайдеры нужны списком, и у каждого — свои модели: так форма не склеивает маршруты разных провайдеров.
    const providers = PROVIDERS.acp.map((p) => ({
        ...p,
        models: MODELS.acp.filter((m) => canonicalProvider(m.provider) === p.id).map(({ id, label }) => ({ id, label })),
    }));
    return {
        harnesses: HARNESSES.map((h) => ({ ...h })),
        providers,
        models: {
            claude: MODELS.claude.map((m) => ({ ...m })),
            codex: MODELS.codex.map((m) => ({ ...m })),
            acp: MODELS.acp.map((m) => ({ ...m })),
            opencode: MODELS.opencode.map((m) => ({ ...m })),
        },
        current: current(project),
        // Слоты эпиков: у каждого может быть своя модель (переопределение роли slot) — для сравнения моделей
        // на тестовых слотах. Модель хранится в записи слота реестра.
        slots: slotsWithModels(),
        // Эпики со своими настройками агента: у эпика могут быть свои харнесы и модели ролей.
        epics: epicsWithAgent(),
    };
}

/** Открытые эпики с их настройками агента: [{ id, title, agent: { runtimes?, models? } }]. */
function epicsWithAgent() {
    const reg = loadEpics();
    return (reg.epics || [])
        .filter((e) => e.status !== "closed")
        .map((e) => ({ id: e.id, title: e.title || e.id, agent: e.agent && typeof e.agent === "object" ? e.agent : {} }));
}

/** Слоты реестра эпиков с их моделью: [{ id, title, model }]. */
function slotsWithModels() {
    const reg = loadEpics();
    const out = [];
    for (const e of reg.epics || []) {
        if (e.status === "closed")
            continue;
        for (const s of e.slots || [])
            out.push({ id: s.slot, title: s.title || s.slot, model: text(s.model), runtime: text(s.runtime) });
    }
    return out;
}

/** Проверить и привести модели присланного патча: роли не из конфига не принимаются, каждая — по своему харнесу. */
/** Резервы ролей: значения проверяются тем же способом, что модели, но по харнесу роли. */
function patchFallbacks(runtimes, fallbacks) {
    if (fallbacks === undefined) return {};
    if (fallbacks === null || typeof fallbacks !== "object" || Array.isArray(fallbacks))
        fail("резервы — объект { orch, slot, review }");
    const out = {};
    for (const [role, raw] of Object.entries(fallbacks)) {
        if (!ROLES.includes(role))
            fail("резерв «" + role + "»: роли — " + ROLES.join(", "));
        if (typeof raw !== "string")
            fail("резерв " + role + ": ожидается строка");
        const v = raw.trim();
        if (!v) { out[role] = ""; continue; }
        const runtime = runtimes[role] || runtimes.slot || "acp";
        if (runtime === "acp") {
            const r = parseRoute(v);
            if (!r || !MODELS.acp.some((m) => m.id === JSON.stringify(r)))
                fail("резерв " + role + ": маршрута " + v + " нет в каталоге");
            out[role] = JSON.stringify(r);
            continue;
        }
        if (runtime === "claude" && !MODELS.claude.some((m) => m.id === v))
            fail("резерв " + role + ": выберите из списка Claude или оставьте пустой");
        out[role] = v;
    }
    return out;
}

function patchModels(runtimes, models) {
    if (models === undefined) return {};
    if (models === null || typeof models !== "object" || Array.isArray(models))
        fail("модели — объект { orch, slot, review }");
    const out = {};
    for (const [role, raw] of Object.entries(models)) {
        if (!ROLES.includes(role))
            fail("модель «" + role + "»: роли — " + ROLES.join(", "));
        if (typeof raw !== "string")
            fail("модель " + role + ": ожидается строка");
        const v = raw.trim();
        const runtime = runtimes[role] || runtimes.slot || "acp";
        if (runtime === "acp") {
            if (!v) { out[role] = ""; continue; }
            const r = parseRoute(v);
            if (!r)
                fail("модель " + role + ": ожидается маршрут ACP — JSON-массив из двух строк, например [\"polza\",\"deepseek/deepseek-v4.1-flash\"]");
            // С провайдером из окна маршрут не сверяем: у DeepSeek API провайдер окна — `deepseek`, а первый элемент
            // маршрута в DSH — `deepseek-official`; пара проверяется по каталогу, он же и есть источник выбора.
            const hit = MODELS.acp.find((m) => m.id === JSON.stringify(r));
            if (!hit)
                fail("модель " + role + ": маршрута " + JSON.stringify(r) + " нет в каталоге");
            out[role] = hit.id;
            continue;
        }
        if (runtime === "claude") {
            if (!v) { out[role] = ""; continue; }
            if (!MODELS.claude.some((m) => m.id === v))
                fail("модель " + role + ": выберите из списка Claude или оставьте пустой");
            out[role] = v;
            continue;
        }
        // codex и opencode: готового каталога нет — имя вводит человек, проверять нечем.
        out[role] = v;
    }
    return out;
}

/**
 * Сохранить настройки агента в конфиг проекта.
 * @param {{runtime?:string, provider?:string, bin?:string, models?:{orch?:string,slot?:string,review?:string}}} patch
 * @param {{file?:string, env?:NodeJS.ProcessEnv}} [opts] file/env — для тестов; иначе projectFile(env)
 * @returns {{ok:true, needsRestart:true, current:ReturnType<typeof current>}}
 * @throws {Error} до записи — неверный патч; после записи — конфиг не прошёл loadProject (файл восстановлен)
 */
export function save(patch, { file = "", env = process.env } = {}) {
    const p = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const runtime = p.runtime;
    if (!RUNTIMES.includes(runtime))
        fail("рантайм агента — один из: " + RUNTIMES.join(", "));
    const per = p.runtimes && typeof p.runtimes === "object" && !Array.isArray(p.runtimes) ? p.runtimes : {};
    const runtimes = { orch: runtime, slot: runtime, review: runtime };
    for (const [role, name] of Object.entries(per)) {
        if (!ROLES.includes(role))
            fail("харнес роли «" + role + "»: роли — " + ROLES.join(", "));
        if (!RUNTIMES.includes(name))
            fail("харнес роли " + role + " — один из: " + RUNTIMES.join(", "));
        runtimes[role] = name;
    }
    const provider = text(p.provider).trim();
    if (runtimes.slot === "acp") {
        if (provider && !PROVIDERS.acp.some((x) => x.id === provider))
            fail("провайдер " + provider + " — один из: " + PROVIDERS.acp.map((x) => x.id).join(", "));
    }
    else if (provider)
        fail("провайдер " + provider + " не подходит харнесу слота " + runtimes.slot + ": провайдеры есть только у acp");
    const models = patchModels(runtimes, p.models);
    const fallbacks = patchFallbacks(runtimes, p.fallbacks);
    if (p.bin !== undefined && typeof p.bin !== "string")
        fail("бинарник агента — строка (пустая = искать в PATH)");
    const bin = p.bin !== undefined ? p.bin.trim() : DEFAULT_BIN[runtime];

    const f = path.resolve(file || projectFile(env));
    let before;
    try {
        before = fs.readFileSync(f, "utf8");
    }
    catch {
        fail("нет файла конфига проекта: " + f);
    }
    let raw;
    try {
        raw = JSON.parse(before.replace(/^\uFEFF/, ""));
    }
    catch (e) {
        fail("конфиг проекта не читается как JSON: " + e.message);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        fail("конфиг проекта должен быть объектом JSON");

    // Копия до правки: ею же откатываем запись, если проверка после неё не пройдёт. Запись атомарная (store.mjs):
    // конфиг не должен остаться наполовину записанным, если процесс упадёт посреди сохранения.
    writeAtomicSync(f + ".prev", before);

    const agent = raw.agent && typeof raw.agent === "object" && !Array.isArray(raw.agent) ? raw.agent : (raw.agent = {});
    agent.runtime = runtime;
    agent.bin = bin;
    const old = agent.models && typeof agent.models === "object" && !Array.isArray(agent.models) ? agent.models : {};
    agent.models = { ...old, ...models };
    // Резерв ролей: пустая строка снимает резерв, отсутствие ключа его не трогает.
    const oldFb = agent.fallbacks && typeof agent.fallbacks === "object" && !Array.isArray(agent.fallbacks) ? agent.fallbacks : {};
    agent.fallbacks = { ...oldFb, ...fallbacks };
    for (const [role, v] of Object.entries(agent.fallbacks)) if (!v) delete agent.fallbacks[role];
    agent.runtimes = runtimes;
    agent.runtime = runtimes.slot; // общий рантайм — харнес слотов: на него смотрят места, где роль неизвестна

    writeAtomicSync(f, JSON.stringify(raw, null, 2) + "\n");

    let project;
    try {
        project = loadProject({ file: f, fresh: true, env });
    }
    catch (e) {
        writeAtomicSync(f, before);
        fail("конфиг отклонён проверкой, файл восстановлен: " + e.message);
    }
    return { ok: true, needsRestart: true, current: current(project) };
}

/**
 * Модель конкретного слота (переопределение роли slot): `["провайдер","модель"]` JSON-строкой, пусто — снять.
 * Нужно, чтобы на тестовых слотах сравнить качество разных моделей, не меняя модель всей роли.
 * @returns {{ok:true, slot:string, epic:string, model:string}}
 */
export function setSlotModel(slot, model, runtime = undefined) {
    const id = text(slot).trim();
    if (!id)
        fail("не назван слот");
    const rt = runtime === undefined ? undefined : text(runtime).trim();
    if (rt && !RUNTIMES.includes(rt))
        fail("харнес слота — один из: " + RUNTIMES.join(", "));

    const reg = loadEpics();
    let rec = null, epic = null;
    for (const e of reg.epics || []) {
        const s = (e.slots || []).find((z) => z.slot === id);
        if (s) { rec = s; epic = e; break; }
    }
    if (!rec)
        fail("слот " + id + " не найден в реестре эпиков");

    // Каким харнесом слот пойдёт после этой правки: назначенный ему, иначе харнес роли слотов.
    const effective = rt || text(rec.runtime) || (PROJECT.agent.runtimes && PROJECT.agent.runtimes.slot) || PROJECT.agent.runtime;
    const v = text(model).trim();
    let route = null;
    if (v && effective !== "acp" && /^\s*\[/.test(v))
        fail("модель слота: маршрут [\"провайдер\",\"модель\"] — только у харнеса acp; у " + effective + " модель пишется строкой");
    if (v) {
        if (effective === "acp") {
            route = parseRoute(v);
            if (!route)
                fail("модель слота: ожидается маршрут — JSON-массив из двух строк, например [\"plusvibe\",\"deepseek-v4.1-flash-1017\"]");
            if (!MODELS.acp.some((m) => m.id === JSON.stringify(route)))
                fail("модель слота: маршрута " + JSON.stringify(route) + " нет в каталоге");
        }
        else if (effective === "claude" && !MODELS.claude.some((m) => m.id === v)) {
            fail("модель слота: выберите из списка Claude или оставьте пустой");
        }
    }
    if (rt) rec.runtime = rt;
    else if (runtime === "") delete rec.runtime;
    if (v) rec.model = effective === "acp" ? JSON.stringify(route) : v;
    else delete rec.model;
    saveEpics(reg);
    return { ok: true, slot: id, epic: epic.id, runtime: rec.runtime || "", model: rec.model || "" };
}

/**
 * Настройки агента конкретного эпика (`epic.agent`): свои харнесы и модели ролей поверх конфига проекта.
 * Пустая настройка роли — наследуется из конфига проекта. Нужно, чтобы смена моделей одного эпика не задевала
 * остальные: у каждого эпика своя рабочая копия и свои агенты.
 * @returns {{ok:true, epic:string, agent:object}}
 */
export function setEpicAgent(epicId, patch = {}) {
    const id = text(epicId).trim();
    if (!id)
        fail("не назван эпик");
    const reg = loadEpics();
    const e = (reg.epics || []).find((x) => x.id === id);
    if (!e)
        fail("эпик " + id + " не найден в реестре");
    const p = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const cur = e.agent && typeof e.agent === "object" ? e.agent : {};
    const runtimes = { ...(cur.runtimes || {}) };
    for (const [role, name] of Object.entries(p.runtimes || {})) {
        if (!ROLES.includes(role))
            fail("харнес роли «" + role + "»: роли — " + ROLES.join(", "));
        if (name === "")
            delete runtimes[role];
        else if (!RUNTIMES.includes(name))
            fail("харнес роли " + role + " — один из: " + RUNTIMES.join(", "));
        else
            runtimes[role] = name;
    }
    const fallbacks = { ...(cur.fallbacks || {}) };
    for (const [role, raw] of Object.entries(p.fallbacks || {})) {
        if (!ROLES.includes(role))
            fail("резерв «" + role + "»: роли — " + ROLES.join(", "));
        if (typeof raw !== "string")
            fail("резерв " + role + ": ожидается строка");
        const v = raw.trim();
        if (!v) { delete fallbacks[role]; continue; }
        const rt = runtimes[role] || (PROJECT.agent.runtimes || {})[role] || PROJECT.agent.runtime;
        if (rt === "acp") {
            const r = parseRoute(v);
            if (!r || !MODELS.acp.some((m) => m.id === JSON.stringify(r)))
                fail("резерв " + role + ": маршрута " + v + " нет в каталоге");
            fallbacks[role] = JSON.stringify(r);
            continue;
        }
        if (rt === "claude" && !MODELS.claude.some((m) => m.id === v))
            fail("резерв " + role + ": выберите из списка Claude или оставьте пустой");
        fallbacks[role] = v;
    }
    const models = { ...(cur.models || {}) };
    for (const [role, raw] of Object.entries(p.models || {})) {
        if (!ROLES.includes(role))
            fail("модель «" + role + "»: роли — " + ROLES.join(", "));
        if (typeof raw !== "string")
            fail("модель " + role + ": ожидается строка");
        const v = raw.trim();
        if (!v) { delete models[role]; continue; }
        const rt = runtimes[role] || (PROJECT.agent.runtimes || {})[role] || PROJECT.agent.runtime;
        if (rt === "acp") {
            const r = parseRoute(v);
            if (!r || !MODELS.acp.some((m) => m.id === JSON.stringify(r)))
                fail("модель " + role + ": маршрута " + v + " нет в каталоге");
            models[role] = JSON.stringify(r);
        }
        else if (rt === "claude" && !MODELS.claude.some((m) => m.id === v)) {
            fail("модель " + role + ": выберите из списка Claude или оставьте пустой");
        }
        else {
            models[role] = v;
        }
    }
    const agent = {}
    if (Object.keys(runtimes).length) agent.runtimes = runtimes
    if (Object.keys(models).length) agent.models = models
    if (Object.keys(fallbacks).length) agent.fallbacks = fallbacks
    if (Object.keys(agent).length) e.agent = agent
    else delete e.agent
    saveEpics(reg)
    return { ok: true, epic: id, agent: e.agent || {} }
}
