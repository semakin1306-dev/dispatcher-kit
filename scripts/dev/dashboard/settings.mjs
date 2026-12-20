import fs from "node:fs"

// Схема общая для настройки, doctor и запуска сервера.
export const DEFAULT_SETTINGS = Object.freeze({
    autoResults: true, autoTrain: false, autoCommit: false, autoMerge: false, autoSyncConflict: false,
    fullPermissions: false, selfCommit: "word", retroAuto: false, tgBot: false, commitTrailer: "",
});

const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const number = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
// Исторически digestConf принимает числа и их строковые записи, сохраняя прежнее округление и ограничения.
const digestNumber = (v) => Number.isFinite(typeof v === "string" && v.trim() ? Number(v) : v);
const bool = (v) => typeof v === "boolean";
const string = (v) => typeof v === "string";
const types = new Map([
    ...Object.entries(DEFAULT_SETTINGS).map(([k, v]) => [k, typeof v === "boolean" ? bool : string]),
    ...["autoResume", "orchKickoff", "idleWatch", "digest", "mergeWait", "orchRotate", "relayAgents", "slotRotate", "trainFreshSession"].map((k) => [k, bool]),
    ...["modelOrch", "modelSlot", "modelBacklog", "modelRetro", "tgSummaryAt", "tgSummaryTz"].map((k) => [k, string]),
    ...["digestBudget", "digestDiffBudget", "digestReviewBudget", "digestHoldout"].map((k) => [k, digestNumber]),
    ["autoOwnerUntil", number],
    // Имена папок слотов; потерять список означает потерять ручные исключения из уборки.
    ["keepWorktrees", (v) => Array.isArray(v) && v.every(string)],
    ["selfCommit", (v) => ["word", "station", "free"].includes(v)],
    ["autoTrainOff", (v) => object(v) && Object.values(v).every(number)],
]);

export function validateSettings(raw) {
    if (!object(raw)) return { issues: ["ожидается объект JSON"], unknown: [], values: {} };
    const issues = [], unknown = [], values = {};
    for (const [k, v] of Object.entries(raw)) {
        if (["__proto__", "constructor", "prototype"].includes(k)) { issues.push("недопустимый ключ: " + k); continue; }
        const type = types.get(k);
        if (!type) unknown.push(k);
        else if (!type(v)) issues.push("неверное значение: " + k);
        else values[k] = v;
    }
    return { issues, unknown, values };
}

export function readSettings(file) {
    let text;
    try { text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""); }
    catch (e) {
        if (e.code === "ENOENT") return { status: "missing", issues: [], unknown: [], values: {} };
        return { status: "invalid", issues: ["не удалось прочитать settings.json (" + (e.code || "ошибка") + ")"], unknown: [], values: {} };
    }
    let raw;
    try { raw = JSON.parse(text); }
    catch { return { status: "invalid", issues: ["синтаксическая ошибка JSON"], unknown: [], values: {} }; }
    const checked = validateSettings(raw);
    return { status: checked.issues.length ? "invalid" : "ok", ...checked };
}
