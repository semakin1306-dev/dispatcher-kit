import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { tokenParts } from "./token-stats.mjs";

export const digest = value => createHash("sha256").update(value).digest("hex");

// Повторно используем только положительную оценку каждого кадра.
export function compareFrames(files, context, previous = {}, read = readFileSync) {
    const unique = new Map(), frames = [];
    for (const file of files) {
        const hash = digest(read(file));
        frames.push(hash);
        if (!unique.has(hash)) unique.set(hash, file);
    }
    const hashes = [...unique.keys()], scope = digest(context);
    const known = new Set(previous.scope === scope && previous.verdict === "ЗА" ? previous.hashes : []);
    const changed = hashes.filter(h => !known.has(h)).map(h => unique.get(h));
    return { scope, hashes, frames, changed, duplicates: files.length - hashes.length };
}

export function visualCriteria(items, job) {
    return items.flatMap(it => {
        const id = /^\[визуал (i\d+[a-z]?)\]/i.exec(it.todo)?.[1];
        const src = items.find(x => x.id === id && x.how === "auto");
        if (!id || it.role === "owner" || it.how !== "manual" || it.state !== "todo" ||
            src?.auto?.job !== job || src.auto.st !== "ok" || !src.auto.title.includes("[кадр " + it.id + "]")) return [];
        return [{ id: it.id, source: id, expect: it.expect, where: it.where }];
    });
}

export function addUsage(metrics, { runtime, model, usage }, rates = {}) {
    metrics.calls = (metrics.calls || 0) + 1;
    if (!usage) { metrics.unknown = true; return; }
    const parts = tokenParts({ ...usage, runtime });
    metrics.tokens = (metrics.tokens || 0) + parts.tokens;
    for (const k of ["in", "out", "cr", "cw"]) {
        if (!parts[k]) continue;
        const price = rates[model]?.[k];
        if (!Number.isFinite(price) || price < 0) metrics.unknown = true;
        else metrics.usd = (metrics.usd || 0) + price * parts[k] / 1e6;
    }
}

export function routes(rows, slot, orch, retry) {
    const groups = new Map();
    for (const row of rows) {
        if (row.kind === "env" && retry) continue;
        const target = ["env", "data"].includes(row.kind) ? orch : ["spec", "product"].includes(row.kind) ? slot : null;
        if (!target) continue;
        if (!groups.has(target)) groups.set(target, []);
        groups.get(target).push(row.id + " (" + row.kind + ")");
    }
    return [...groups];
}

// Автоматический вердикт возможен только по полному прогону с привязанными визуальными пунктами.
export function visualComplete(entry, job) {
    return !entry.verdict && !entry.incomplete && !entry.reopened && !entry.comment && !entry.autoStray?.length &&
        entry.lastRun?.job === job && !entry.lastRun.bad && !entry.lastRun.skip && !entry.lastRun.incomplete &&
        entry.items?.some(i => i.visualJob === job) && entry.items.some(i => i.how === "auto") &&
        entry.items.every(i => i.role !== "owner" && !i.before && i.state !== "bad" &&
            (i.how === "auto" ? i.auto?.job === job && i.auto.st === "ok" : i.state === "ok" && i.visualJob === job));
}
