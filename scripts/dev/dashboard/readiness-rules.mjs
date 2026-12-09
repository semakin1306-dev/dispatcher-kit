// readiness-rules.mjs — паспорт готовности стенда к приёмке: что должно быть на месте до первого пункта.
// Чистые правила; факты собирает оркестратор/ops (проба хоста, env, nginx, сиды, персоны), здесь — один ответ.
//
// Зачем. 08.12 стенд был «жив», но приёмка не могла пройти: демо-хост ловил wildcard nginx, вторая витрина/сеть
// не посеяны, персоны не вошли, сид падал по OOM. Волна упиралась в это по одному пункту. Паспорт называет все
// дыры сразу и отделяет блокеры от предупреждений.

/** Проверки паспорта: id, подпись, блокер ли (без него приёмка не имеет смысла). */
export const STAND_CHECKS = [
    { id: "stand-url", title: "Стенд отвечает (не 5xx)", blocker: true },
    { id: "accept-run", title: "Команда приёмки настроена", blocker: true },
    { id: "personas", title: "Персоны стенда записаны и входят", blocker: true },
    { id: "seed-idempotent", title: "Сиды идемпотентны: повтор не добавляет строк", blocker: true },
    { id: "second-shop", title: "Вторая витрина на стенде", blocker: false },
    { id: "second-network", title: "Вторая CPA-сеть на стенде", blocker: false },
    { id: "demo-host", title: "Демо-хост стенда отдаёт витрину", blocker: false },
    { id: "demo-env", title: "NUXT_PUBLIC_DEMO_HOST задан на стенде", blocker: false },
    { id: "specs", title: "У волн есть спеки приёмки", blocker: false },
];

const bool = (x) => x === true;

/**
 * Паспорт по фактам: { standUrl, acceptRun, personas, seedIdempotent, secondShop, secondNetwork,
 * demoHost, demoEnv, missingSpecs, staleSeeds }.
 * → { ready, blockers, warnings, checks, text }.
 * ready — все блокеры на месте; warnings не мешают, но называют, чего не хватит отдельным пунктам.
 */
export function standReadiness(facts = {}) {
    const val = {
        "stand-url": bool(facts.standUrl),
        "accept-run": bool(facts.acceptRun),
        personas: bool(facts.personas),
        "seed-idempotent": bool(facts.seedIdempotent),
        "second-shop": bool(facts.secondShop),
        "second-network": bool(facts.secondNetwork),
        "demo-host": bool(facts.demoHost),
        "demo-env": bool(facts.demoEnv),
        specs: Number(facts.missingSpecs || 0) === 0,
    };
    const checks = STAND_CHECKS.map((c) => ({
        ...c,
        ok: !!val[c.id],
        ...(c.id === "specs" && !val[c.id] ? { why: "нет спек у " + Number(facts.missingSpecs || 0) + " волн" } : {}),
    }));
    const blockers = checks.filter((c) => !c.ok && c.blocker).map(label);
    const warnings = checks.filter((c) => !c.ok && !c.blocker).map(label);
    const text = blockers.length
        ? "стенд не готов: " + blockers.join("; ")
        : warnings.length
            ? "стенд готов, но часть пунктов будет «не проверено»: " + warnings.join("; ")
            : "стенд готов к приёмке";
    return { ready: blockers.length === 0, blockers, warnings, checks, text };
}

const label = (c) => c.title + (c.why ? " (" + c.why + ")" : "");

/**
 * Чего не хватает конкретной волне по её чек-листу: manual-пункты про деньги/почту и пункты, которым нужна
 * вторая витрина/сеть/демо. Возвращает список обещаний, которые стенд не может выполнить.
 */
export function waveReadinessGaps(items = [], facts = {}) {
    const gaps = [];
    for (const it of items || []) {
        const s = [it && it.where, it && it.todo, it && it.expect].join(" ").toLowerCase();
        if (it && it.role === "owner")
            gaps.push({ id: it.id, why: "руками владельца: деньги/почта/платёж" });
        else if (/втор(ая|ой) (витрин|сет)|чуж(ая|ой) (витрин|сет|оффер)/.test(s) && !(facts.secondShop && facts.secondNetwork))
            gaps.push({ id: it.id, why: "нужна вторая витрина/сеть" });
        else if (/демо/.test(s) && !(facts.demoHost && facts.demoEnv))
            gaps.push({ id: it.id, why: "нужен демо-хост стенда" });
    }
    return gaps;
}
