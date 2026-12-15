// Снимок ограничений при создании плана. Реестр остаётся источником зависимостей и прав.
import { planBlock, planChecks } from "./accept-rules.mjs";
import { enabledSaving } from "./economy-switches.mjs";

export function waveBlock(wave, area, after, presets) {
    const data = { version: 1, area: area || "", after: after || [], checks: presets || [],
        done: ["checks", "review", "staging", "acceptance"], approvals: "project", criteria: "checklist " + wave };
    return ["```dispatcher-wave " + wave, JSON.stringify(data, null, 2), "```"].join("\n");
}

export function waveChecks(text, wave, tasks, presets, area, after, manual = false) {
    if (!text || !wave) return presets;
    wave = wave.toUpperCase();
    let result = presets;
    if (/^```dispatcher-wave/m.test(text)) {
        const body = planBlock(text, "dispatcher-wave", wave);
        if (!body) throw Error("Проверьте номер и единственность dispatcher-wave");
        const m = JSON.parse(body);
        if (m.version !== 1 || !Array.isArray(m.checks) || m.area !== (area || "") ||
            !Array.isArray(m.after) || JSON.stringify([...m.after].sort()) !== JSON.stringify([...(after || [])].sort()) ||
            m.approvals !== "project" || m.criteria !== "checklist " + wave ||
            JSON.stringify(m.done) !== JSON.stringify(["checks", "review", "staging", "acceptance"]))
            throw Error("Сверьте область, зависимости и условия dispatcher-wave с реестром");
        if (m.checks.length) {
            const lines = m.checks.map(p => {
                if (!/^[\w.-]+$/.test(p?.task) || (p.input != null && typeof p.input !== "string") || /[\r\n\0]/.test(p.input || ""))
                    throw Error("Некорректная проверка в dispatcher-wave");
                return p.task + (p.input ? "=" + p.input : "");
            });
            result = planChecks("```dispatcher-checks " + wave + "\n" + lines.join("\n") + "\n```", wave, tasks, result);
        }
    }
    if (/^```dispatcher-checks/m.test(text)) result = planChecks(text, wave, tasks, result);
    if (!manual && !enabledSaving("plan") && result.length > presets.length)
        throw Error("Автоимпорт отключён, добавьте проверки через presets --plan");
    return result;
}
