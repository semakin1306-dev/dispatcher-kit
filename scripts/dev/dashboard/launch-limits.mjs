// Проверки перед выдачей места. Бронь действует до завершения всей задачи,
// в том числе пока раннер ещё готовит окружение и не виден в списке процессов.
import { execFile } from "node:child_process";

export function launchLimits(machines, { freeGB, now = Date.now, probe = execFile }) {
    const local = machines.local, checks = new Map(), active = new Map();
    let low = false;
    function wait(lane, { isolatedRemote = false } = {}) {
        if (local.memory) {
            const free = freeGB(), { stop, resume } = local.memory;
            low = !Number.isFinite(free) || free < (low ? resume : stop);
            if (low) return "жду память: доступно " + free.toFixed(1) + " ГБ, продолжу при " + resume + " ГБ";
        }
        // Отправка снимка требует памяти, но удалённая база независима от локальной.
        if (isolatedRemote) return "";
        const check = local.ready?.[lane];
        if (!check) return "";
        let state = checks.get(lane);
        if (!state || now() >= state.until) {
            state = { ok: false, until: Infinity };
            checks.set(lane, state);
            probe(check.argv[0], check.argv.slice(1), { timeout: 3000, windowsHide: true }, (err) => {
                state.ok = !err;
                state.until = now() + (err ? 3000 : 10000);
            });
        }
        return state.ok ? "" : "жду готовности: " + check.name;
    }
    function available(mk, lane) {
        const m = machines[mk], budget = m?.budget?.[lane];
        if (!budget) return Infinity;
        let left = budget.total, count = 0;
        for (const r of active.values()) if (r.mk === mk && r.lane === lane) {
            left -= r.n;
            count++;
        }
        return count >= (m.laneMax?.[lane] || m.workers) ? 0 : Math.max(0, left);
    }
    function reserve(job, backlog) {
        const mk = job.runOn || "local", lane = job.lane, b = machines[mk]?.budget?.[lane];
        if (!b || job.splitParent) return null;
        const left = available(mk, lane);
        if (left <= 0) throw new Error("Нет свободных процессов: " + mk + "/" + lane);
        const n = Math.min(left, backlog ? b.per : b.max);
        active.set(job.id, { mk, lane, n });
        return { [b.env]: String(n) };
    }
    return { wait, available, reserve, release: id => active.delete(id) };
}
