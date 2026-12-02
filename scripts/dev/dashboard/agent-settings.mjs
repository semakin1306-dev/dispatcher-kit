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
import { PROJECT } from "../slots.mjs";
import { RUNTIMES, loadProject, projectFile } from "../project.mjs";
import { writeAtomicSync } from "./store.mjs";

/** Рантаймы агента для окна настроек: id — как в конфиге проекта, подпись — человеку. */
export const HARNESSES = [
    { id: "claude", label: "Claude Code" },
    { id: "codex", label: "Codex CLI" },
    { id: "acp", label: "DeepSeek Harness" },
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
    acp: [
        route("deepseek-official", "deepseek-v4-flash", "DeepSeek V4 Flash"),
        route("deepseek-account", "deepseek-flash", "DeepSeek Flash (аккаунт)"),
        route("deepseek-account", "deepseek-v4-pro", "DeepSeek V4 Pro (аккаунт)"),
        route("polza", "deepseek/deepseek-v4.1-flash", "DeepSeek 4.1 Flash (Polza)"),
        route("polza", "deepseek/deepseek-v4-pro", "DeepSeek V4 Pro (Polza)"),
    ],
};

/** Роли моделей в конфиге: оркестратор, слот, ревью. */
export const ROLES = ["orch", "slot", "review"];

const text = (v) => (typeof v === "string" ? v : "");
const fail = (m) => { throw new Error(m); };
const DEFAULT_BIN = { claude: "", codex: "", acp: "dsh" };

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

/** Текущие настройки агента: рантайм, провайдер (только для acp, из маршрута слота), бинарник, прокси, модели. */
export function current(project = PROJECT) {
    const a = (project && project.agent) || {}, m = a.models || {};
    const models = { orch: text(m.orch), slot: text(m.slot), review: text(m.review) };
    const runtime = text(a.runtime);
    return { runtime, provider: runtime === "acp" ? canonicalProvider(providerOf(models.slot)) : "", bin: text(a.bin), proxy: text(a.proxy), models };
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
        },
        current: current(project),
    };
}

/** Проверить и привести модели присланного патча: роли не из конфига не принимаются. */
function patchModels(runtime, models, provider) {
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
        // codex: список моделей пуст — имя вводит человек, проверять нечем.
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
    const provider = text(p.provider).trim();
    if (runtime === "acp") {
        if (provider && !PROVIDERS.acp.some((x) => x.id === provider))
            fail("провайдер " + provider + " — один из: " + PROVIDERS.acp.map((x) => x.id).join(", "));
    }
    else if (provider)
        fail("провайдер " + provider + " не подходит рантайму " + runtime + ": провайдеры есть только у acp");
    const models = patchModels(runtime, p.models, provider);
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
