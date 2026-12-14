// В журнале храним идентификаторы сеансов и хеши фрагментов, без копий кода и подсказок.
import { createHash } from "node:crypto";

export const digest = s => createHash("sha256").update(s).digest("hex");
export const sessionKey = (t, br, plan, rv, model) =>
    digest(JSON.stringify([t.epic, t.path, t.key, br, t.wagon || t.wave, plan, rv.name, rv.rt.name, model]));

export function fragments(patch) {
    return patch.split(/(?=^diff --git )/m).filter(Boolean).map(block => ({
        file: block.split("\n", 1)[0], hash: digest(block), block,
    }));
}

export function followup(previous, parts, report, prev, max, loose = "") {
    const hashes = new Set(previous.files.map(f => f.hash)), current = new Set(parts.map(p => p.file));
    const changed = parts.filter(p => !hashes.has(p.hash));
    const gone = previous.files.filter(f => !current.has(f.file)).map(f => f.file);
    const patch = changed.map(p => p.block).join("");
    return [
        "Продолжи своё ревью. Сохрани прежние правила и формат ВЕРДИКТ. Проверь исправления и новые риски. Не перечитывай неизменённые файлы без необходимости.",
        prev, loose,
        report ? "Доклад автора (сверь с кодом)\n" + report : "",
        gone.length ? "Из диффа исчезли\n" + gone.join("\n") : "",
        patch ? "Обновлённые файлы диффа\n" + patch.slice(0, max) : "Изменений в отслеживаемом диффе нет.",
        patch.length > max ? "Дифф сокращён, проверь точечно\n" + changed.map(p => p.file).join("\n") : "",
    ].filter(Boolean).join("\n\n");
}

export async function reviewRound({ previous, full, next, run, cancelled }) {
    if (!previous) return run(full);
    const r = await run(next, previous.id);
    if (cancelled()) return r;
    if (r.ok && r.sessionId === previous.id) return { ...r, continued: true };
    if (r.ok ||
        /(?:session|thread|conversation|rollout).*(?:not found|missing|unknown|invalid|expired|does not exist)/i.test(r.err) ||
        /(?:no|unknown|cannot find|failed to resume).*?(?:session|thread|conversation|rollout)/i.test(r.err))
        return { ...await run(full), reset: true };
    return r;
}
