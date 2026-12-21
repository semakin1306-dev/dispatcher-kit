// Один адресат и один пакет на эпик за обход. Состояние хранит только хеши поводов.
import { createHash } from "node:crypto";
import { advice, cycles, overBudget, repeated, WEEK } from "./triz-rules.mjs";

export function trizWatch({ localOnly=false, state, readEvents, checks, ensure, send, record, save, seen = {}, now = Date.now }) {
    let running = false;
    const hash = (epic, id) => createHash("sha256").update(JSON.stringify([epic, id])).digest("hex");
    return async function scan() {
        if (running) return;
        running = true;
        try {
            const start = state();
            if (!start.length) return;
            const events = await readEvents(now() - WEEK);
            for (const { epic } of start) {
                try {
                    const current = () => state().find(x => x.epic === epic);
                    const pending = x => {
                        if (!x || x.busy) return [];
                        const jobs = x.jobs.filter(j => j.epic === epic);
                        const turns = events.filter(e => e.epic === epic);
                        return [...cycles(x.trees), ...repeated(x.trees, jobs, checks, now()), ...overBudget(x.trees, turns, now())]
                            .filter(s => !seen[hash(epic, s.id)]).slice(0, 4);
                    };
                    // Расход выше среднего сам по себе не оправдывает новый расход на анализ.
                    const actionable = batch => batch.some(s => s.kind !== "tokens");
                    if (!actionable(pending(current()))) continue;
                    const agent = localOnly ? {key:"orchestrator@"+epic} : await ensure(epic);
                    // Пока поднималась сессия, мог начаться другой ход, влив или пауза.
                    const batch = pending(current());
                    if (!actionable(batch) || !agent || agent.dead || agent.busy || agent.stopping || agent.pending?.size) continue;
                    if (!localOnly) send(agent, advice(batch));
                    for (const s of batch) seen[hash(epic, s.id)] = now();
                    for (const [k, at] of Object.entries(seen)) if (at < now() - 8 * WEEK) delete seen[k];
                    await save(seen);
                    record(localOnly ? "triz.local" : "triz.sent", { epic, key: agent.key, reasons: batch.map(s => s.kind) });
                } catch (e) {
                    record("triz.error", { epic, error: String(e.message).slice(0, 180) });
                }
            }
        } finally { running = false; }
    };
}
