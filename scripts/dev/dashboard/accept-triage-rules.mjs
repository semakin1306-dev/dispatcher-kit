// accept-triage-rules.mjs — разбор красного приёмки: продукт, спека, данные стенда или окружение.
// Чистые правила; на вход текст прогона/пункта, на выход класс и что с ним делать.
//
// Зачем. Ретро 2.0.0: из ~60 красных приёмки дефектом продукта не оказался почти ни один — это были спеки,
// окружение стенда и сама диспетчерская. Без разбора красный уходит агенту слота как «правь продукт», и он
// правит не то. Классификатор нужен, чтобы: env — повторить, data — починить сид/стенд, spec — отдать спеку,
// product — отдать код, unknown — человеку.

/** Классы красного. */
export const TRIAGE_KINDS = ["env", "data", "spec", "product", "unknown"];
/** Что делать с классом: retry — повтор, stand — стенд, spec — спека, code — продукт, human — человек. */
export const TRIAGE_ACTION = { env: "retry", data: "stand", spec: "spec", product: "code", unknown: "human" };

// Окружение раннера и стенда: сеть, TLS, 5xx, лимиты, диск/память, убитый воркер, незапущенная проба.
const ENV_RE = new RegExp([
    "\\bECONNRESET\\b", "\\bECONNREFUSED\\b", "\\bETIMEDOUT\\b", "\\bENOTFOUND\\b", "\\bEAI_AGAIN\\b",
    "ERR_CONNECTION_CLOSED", "ERR_CONNECTION_RESET", "ERR_TIMED_OUT", "ERR_NAME_NOT_RESOLVED",
    "net::ERR_", "socket hang up", "Connection closed", "Connection timed out",
    "\\bTLS\\b", "handshake", "\\b50[234]\\b", "Bad Gateway", "Service Unavailable", "Gateway Timeout",
    "\\b429\\b", "Too Many Requests", "rate limit",
    "\\bENOSPC\\b", "no space left", "JavaScript heap out of memory", "heap limit", "\\bSIGTERM\\b", "\\bSIGKILL\\b",
    "\\bkilled\\b", "timed out", "navigation timeout", "Target closed",
    "browser has disconnected", "stand .*not ready", "стенд не готов", "не ответил",
].join("|"), "i");

// Данные стенда: сиды, маркеры, персоны, вторая витрина/сеть, пустые таблицы, устаревший выкат.
const DATA_RE = new RegExp([
    "seed", "сид", "SEED_", "marker", "маркер", "persona", "персон",
    "вторая витрина", "второй витрин", "вторая сеть", "второй сет",
    "нет данных", "данных нет", "пуст", "нет оффера", "нет вебмастера",
    "stand.*(stale|отстал)", "стенд.*(отстал|старый)", "устаревш", "mockcpa", "onecta-stand",
    "table.*not found", "TableNotFoundException",
].join("|"), "i");

// Спека/раннер: утверждение, локатор, ожидание, метка пункта, импорт.
const SPEC_RE = new RegExp([
    "expect\\s*\\(", "toBe", "toEqual", "toContain", "toHave", "received", "expected",
    "AssertionError", "strict mode violation", "locator", "selector", "getByRole", "getByText",
    "\\[i\\d", "test\\s*\\(|it\\s*\\(", "Cannot find module", "is not a function",
    "Test timeout", "hook", "beforeAll", "afterAll", "serial",
].join("|"), "i");

// Продукт: серверная ошибка на своём коде, падение рендера, нарушение бизнес-правила.
const PRODUCT_RE = new RegExp([
    "\\b500\\b", "Internal Server Error", "Cannot access '.*' before initialization",
    "Cannot read propert", "TypeError", "ReferenceError", "statusCode.*500",
    "__NUXT__", "unhandled", "Unhandled", "panic", "null is not an object",
].join("|"), "i");

/**
 * Разобрать один красный. text — вывод прогона/пункта; items — пункты чек-листа (у них есть where/todo/expect);
 * wave — номер волны для причины. → { kind, action, why, retry }.
 * Порядок важен: окружение и данные — раньше спеки, потому что «expected 0 to be 1» на пустой таблице — это данные.
 */
export function triageAcceptFailure(text = "", { items = [], wave = "" } = {}) {
    const s = String(text || "");
    const where = wave ? " (" + wave + ")" : "";
    if (!s.trim())
        return { kind: "unknown", action: "human", retry: false, why: "пустой вывод прогона" + where };
    const hit = (re) => re.exec(s);
    // Явный сетевой/инфраструктурный сбой — окружение, даже если дальше есть assertion.
    if (hit(ENV_RE))
        return { kind: "env", action: "retry", retry: true, why: "окружение/сеть: " + short(hit(ENV_RE)[0]) + where };
    // Данные стенда: сид/персона/вторая витрина/пустая таблица. Проверяем раньше спеки.
    if (hit(DATA_RE))
        return { kind: "data", action: "stand", retry: false, why: "данные стенда: " + short(hit(DATA_RE)[0]) + where };
    // Продукт: 500/500-подобное падение рендера.
    if (hit(PRODUCT_RE))
        return { kind: "product", action: "code", retry: false, why: "похоже на дефект продукта: " + short(hit(PRODUCT_RE)[0]) + where };
    // Спека: утверждение/локатор/метка.
    if (hit(SPEC_RE))
        return { kind: "spec", action: "spec", retry: false, why: "спека/раннер: " + short(hit(SPEC_RE)[0]) + where };
    // По пунктам: если все ручные — это не авто-красный, а ручная проверка; иначе неизвестно.
    if (items.length && items.every((x) => x && x.how === "manual"))
        return { kind: "unknown", action: "human", retry: false, why: "ручные пункты без авто-итога" + where };
    return { kind: "unknown", action: "human", retry: false, why: "класс не распознан" + where };
}

const short = (x) => String(x || "").replace(/\s+/g, " ").slice(0, 80);

/**
 * Можно ли повторять авто-прогон на том же коде: только окружение, не больше max попыток.
 * attempts — сколько раз уже повторяли этот класс на этом коде; redStreak — сколько красных подряд.
 */
export function autoRetryDecision(kind, { attempts = 0, redStreak = 0, max = 1 } = {}) {
    if (kind !== "env")
        return { ok: false, why: "повторяем только окружение, а не код/спеку/данные" };
    if (attempts >= max)
        return { ok: false, why: "повторов окружения уже " + attempts + " из " + max };
    if (redStreak >= 3)
        return { ok: false, why: "три красных подряд — стоп, причина человеку" };
    return { ok: true, why: "сбой окружения — один повтор без правки кода" };
}

/** Сводка по списку разобранных красных: сколько каждого класса и что делать первым. */
export function triageSummary(rows = []) {
    const by = Object.fromEntries(TRIAGE_KINDS.map((k) => [k, 0]));
    for (const r of rows)
        if (r && by[r.kind] !== undefined)
            by[r.kind]++;
    const total = TRIAGE_KINDS.reduce((n, k) => n + by[k], 0);
    const first = ["env", "data", "spec", "product", "unknown"].find((k) => by[k] > 0) || "";
    return { total, by, first, action: TRIAGE_ACTION[first] || "human" };
}
