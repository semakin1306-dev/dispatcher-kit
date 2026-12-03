// decisions.mjs — решения владельца по эпику: один раз записали — второй слот не спрашивает (BL-0053).
// Файл лежит рядом с планом эпика: `<эпик>/.claude/decisions.json`.
import fs from "node:fs";
import path from "node:path";
import { writeJsonSync } from "./store.mjs";

export const decisionsFile = (epicDir) => path.join(String(epicDir || ""), ".claude", "decisions.json");

/** Записи решений эпика: [{scope, allow, by, at, epic, note}] (битый файл — пустой список). */
export function readDecisions(file) {
    try {
        const d = JSON.parse(fs.readFileSync(file, "utf8"));
        return Array.isArray(d) ? d.filter((x) => x && typeof x.scope === "string") : [];
    }
    catch {
        return [];
    }
}

/** Добавить решение; то же (scope, epic) заменяется, а не дублируется. */
export function addDecision(file, entry) {
    const list = readDecisions(file).filter((x) => !(x.scope === entry.scope && (x.epic || "") === (entry.epic || "")));
    list.push({ ...entry, at: entry.at || Date.now() });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonSync(file, list);
    return list;
}

/** Разрешён ли путь: точное совпадение scope или префикс `scripts/**`. */
export function allows(decisions, target) {
    const t = String(target || "");
    return (decisions || []).some((d) => {
        if (d.allow === false) return false;
        const s = String(d.scope || "");
        // Сначала одиночная `*`, потом `**`: иначе `.*` съедается правилом для `*`.
        const esc = s.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0001").replace(/\*/g, "[^/]*").replace(/\u0001/g, ".*");
        const re = new RegExp("^" + esc + "$");
        return re.test(t) || s === t;
    });
}
