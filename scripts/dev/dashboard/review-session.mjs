// В журнале храним идентификаторы сеансов и хеши фрагментов, без копий кода и подсказок.
import { prompt } from "../prompts.mjs";
import { createHash } from "node:crypto";

export const digest = s => createHash("sha256").update(s).digest("hex");
export const sessionKey = (t, br, plan, rv, model) =>
    digest(JSON.stringify([t.epic, t.path, t.key, br, t.wagon || t.wave, plan, rv.name, rv.rt.name, model]));

// Позиции входят в хеш. Если участок сдвинулся, показываем его заново.
const splitPatch = block => block.split(/(?=^@@ -\d)/m);
export function fragments(patch) {
    return patch.split(/(?=^diff --git )/m).filter(Boolean).map(block => ({
        file: block.split("\n", 1)[0], hash: digest(block), block, hunks: splitPatch(block).slice(1).map(digest),
    }));
}

export function followup(previous, parts, report, prev, max, loose = "") {
    const hashes = new Set(previous.files.map(f => f.hash)), current = new Set(parts.map(p => p.file));
    const changed = parts.filter(p => !hashes.has(p.hash));
    const gone = previous.files.filter(f => !current.has(f.file)).map(f => f.file);
    const old = new Map(previous.files.map(f => [f.file, f]));
    const patch = changed.map(p => {
        const before = old.get(p.file)?.hunks;
        if (!before?.length || !p.hunks.length) return p.block;
        const [header, ...blocks] = splitPatch(p.block);
        const known = new Set(before), currentHashes = new Set(p.hunks);
        const delta = blocks.filter((_, i) => !known.has(p.hunks[i]));
        // Исчезнувший участок мог отменить исправление. В этом случае нужен весь новый дифф файла.
        if (before.some(h => !currentHashes.has(h)) || !delta.length) return p.block;
        return header + delta.join("");
    }).join("");
    return [
        "Продолжи своё ревью. Сохрани прежние правила и формат ВЕРДИКТ. Проверь исправления и новые риски. Не перечитывай неизменённые файлы без необходимости.",
        prompt("review-class"), prompt("review-group"), prev, loose,
        report ? "Доклад автора (сверь с кодом)\n" + report : "",
        gone.length ? "Из диффа исчезли\n" + gone.join("\n") : "",
        patch ? "Новые и изменённые участки диффа (прежние неизменённые участки могут быть опущены)\n" + patch.slice(0, max) : "Изменений в отслеживаемом диффе нет.",
        patch.length > max ? "Дифф сокращён, проверь точечно\n" + changed.map(p => p.file).join("\n") : "",
    ].filter(Boolean).join("\n\n");
}

export async function reviewRound({ previous, full, next, run, cancelled, allowReset = true }) {
    if (!previous) return run(full);
    const r = await run(next, previous.id);
    if (cancelled()) return r;
    if (r.ok && r.sessionId === previous.id) return { ...r, continued: true };
    if (!allowReset) return r.ok ? {ok:false,text:"",err:"Не подтверждена прежняя сессия ревью"} : r;
    if (r.ok ||
        /(?:session|thread|conversation|rollout).*(?:not found|missing|unknown|invalid|expired|does not exist)/i.test(r.err) ||
        /(?:no|unknown|cannot find|failed to resume).*?(?:session|thread|conversation|rollout)/i.test(r.err))
        return { ...await run(full), reset: true };
    return r;
}

// Документы входят в проверяемый снимок и в его разницу, а не в границу сеанса.
// Для ранее созданного профиля сверяем старый ключ с документами его собственного прогона.
export function auditSession(t, br, scope, strict, base, rv, model, prior) {
    const key = sessionKey(t, br, digest(JSON.stringify([scope,strict,base])), rv, model);
    const old = prior?.reviewSessions?.[rv.name];
    // При изменении плана передадим его и правила целиком. База и привязка роли обязательны.
    const replan = !!prior?.reviewScope && prior.reviewScope !== scope && prior.audit?.base === base;
    const original = replan ? prior.reviewScope : scope;
    const before = sessionKey(t, br, digest(JSON.stringify([original,strict,base])), rv, model);
    const legacy = old && sessionKey(t, br, digest(JSON.stringify([original,prior.reviewDocs,strict,base])), rv, model);
    const candidate = old && (old.key === before || old.key === legacy) ? old : null;
    return { key, candidate, replan, profile: candidate?.profile || candidate?.key || key };
}

// У Codex вход включает кеш. Сравниваем только измеренный новый вход одного голоса на той же волне.
export function expensiveResume(events, {tree, wave, role, model, jobId}) {
    const calls = events.filter(e => e.type === "agent.service" && e.key === tree && e.wave === wave &&
        e.accounting?.basis !== "unverified" && e.purpose === "review-" + role && e.runtime === "codex" && e.model === model && e.ok && e.measured &&
        Number.isSafeInteger(e.in) && Number.isSafeInteger(e.cr) && e.in >= e.cr && e.cr >= 0);
    const i = calls.findLastIndex(e => e.jobId === jobId);
    if (i < 0 || !calls[i].continued) return false;
    const full = calls.slice(0,i).findLast(e => e.continued === false);
    return !!full && full.in > full.cr && calls[i].in - calls[i].cr > full.in - full.cr;
}
