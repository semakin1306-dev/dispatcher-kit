// workflow-rules.mjs — шаблон работы эпика: у каждой волны есть исполнитель, проверяющий и управляющий.
// Идея bb: шаблон задаёт роли, а не надежда, что их кто-то вспомнит. Чистые правила, без S и процессов.
export const ROLES = ["manager", "worker", "checker", "tests"];

/** Шаблоны эпика. Ключ — template в строке волны; сейчас выбирается по виду слота. */
export const TEMPLATES = {
    "worker+checker": {
        title: "Исполнитель + проверяющий",
        about: "волна пишет код, ревью и приёмка проверяют независимо, оркестратор ведёт эпик",
    },
    recon: {
        title: "Только разведка",
        about: "волна только читает код: тестов и влива у неё нет, проверяющий — ревью",
    },
};

/** Шаблон слота: разведка — recon, остальные — worker+checker. */
export const templateOf = (slot = {}) => (slot.readOnly === true ? "recon" : "worker+checker");

/**
 * Матрица ролей по волнам эпика.
 * epic — {id,title}; slots — [{slot,tag,readOnly,branch}]; presets — {slot:[{task,input}]}; hasOrch — есть ли оркестратор.
 * → [{slot,tag,template,checks:[{role,ok,text}],holes}]. holes — сколько ролей не закрыто.
 */
export function workflowRows({ epic = {}, slots = [], presets = {}, hasOrch = true } = {}) {
    // У поезда нет общих пресетов. Один вагон с тестами не закрывает соседний.
    const waves = (slots || []).flatMap(s => Array.isArray(s.wagons)
        ? s.wagons.map(w => ({...s, tag: s.tag + " · " + w.wave, title:w.title, wagon:w}))
        : [s]);
    return waves.map((s) => {
        const tpl = templateOf(s), tests = s.readOnly ? [] : (s.wagon ? s.wagon.presets : presets[s.slot]) || [];
        const source = s.wagon || s;
        const counts = "задач " + tests.length + (source.fromPlan ? " · из плана " + source.fromPlan : "");
        const checks = [
            { role: "manager", ok: !!hasOrch, text: hasOrch ? "оркестратор эпика" : "оркестратора нет" },
            { role: "worker", ok: !!(s.slot && (s.branch || s.readOnly)), text: s.slot ? "слот " + s.slot + (s.readOnly ? " (только чтение)" : "") : "волна не названа" },
            { role: "checker", ok: true, text: s.readOnly ? "ревью" : "ревью + приёмка" },
            { role: "tests", ok: !!s.readOnly || (!source.planIssue && tests.length > 0),
              text: s.readOnly ? "не нужны (разведка)" : source.planIssue || (tests.length ? counts : "нет пресетов в реестре или доступном плане") },
        ];
        return { slot: s.slot || "", tag: s.tag || "", title: s.title || "", template: tpl, checks, holes: checks.filter((c) => !c.ok).length };
    });
}

/** Итог по эпику: волн, шаблонов, дыр. */
export function workflowSummary(rows = []) {
    const by = {};
    for (const r of rows)
        by[r.template] = (by[r.template] || 0) + 1;
    return { slots: rows.length, templates: by, holes: rows.reduce((n, r) => n + r.holes, 0), bad: rows.filter((r) => r.holes > 0).map((r) => r.tag || r.slot) };
}
