import { createHash } from "node:crypto";

// Правила задаёт проект. Неизвестный ввод или отсутствие снимка означает полный запуск.
export function checkIndex(rules, tasks) {
    const groups = new Map(), filters = new Map(), cache = new Map();
    for (const [task, entries] of Object.entries(rules || {})) {
        if (!tasks[task]?.input) continue;
        for (const [name, exclude] of Object.entries(entries || {})) {
            if (!(exclude instanceof RegExp) || exclude.global || exclude.sticky || !/^[\w.-]+$/.test(name)) continue;
            const key = JSON.stringify([task, tasks[task], String(exclude)]);
            groups.set(key, exclude);
            filters.set(task + ":" + name, key);
        }
    }
    function names(task, input) {
        const parts = (input || "").split(",");
        return parts.every(n => filters.has(task + ":" + n)) ? [...new Set(parts)] : [];
    }
    function begin() {
        if (!groups.size) return null;
        const hashes = [...groups].map(([key, re]) => [key, re, createHash("sha256").update(key)]);
        return {
            add(file, line) {
                for (const [, re, hash] of hashes) if (!re.test(file)) hash.update(line);
            },
            finish(fp) {
                cache.set(fp, new Map(hashes.map(([k,,h]) => [k, h.digest("hex")])));
                if (cache.size > 256) cache.delete(cache.keys().next().value);
            }
        };
    }
    const digest = (task, name, fp) => cache.get(fp)?.get(filters.get(task + ":" + name));
    function fresh(j, fp) {
        const parts = names(j.task, j.input);
        return parts.length > 0 && j.status === "ok" && !!j.fpStart && j.fpStart === j.fpEnd &&
            parts.every(n => j.checks?.[n]?.ok && j.checks[n].hash && j.checks[n].hash === digest(j.task, n, fp));
    }
    function plan(job, jobs) {
        const parts = names(job.task, job.input);
        if (!parts.length || !job.fpStart || job.force || job.targetMachine || job.envRetryOf || job.retryOf ||
            job.runOn && job.runOn !== "local" || !job.auto || job.train || job.baseline || job.splitParent) return [];
        const past = jobs.filter(j => j.tree === job.tree && j.epic === job.epic && j.task === job.task && j !== job && j.id !== job.id).reverse();
        return parts.map(name => {
            const hash = digest(job.task, name, job.fpStart);
            const prev = past.find(j => !j.input || j.input.split(",").some(filter => name.includes(filter.trim())));
            const old = prev?.checks?.[name];
            const reuse = hash && old?.ok && hash === old.hash && prev.fpStart && prev.fpStart === prev.fpEnd &&
                ["ok", "fail"].includes(prev.status) && !prev.targetMachine && !prev.envFail;
            return { name, hash, from: reuse ? prev.id : null };
        });
    }
    return { begin, fresh, plan, names };
}

export function repeatInfo(job, jobs, fp) {
    const prior = jobs.filter(j => j.id !== job.id && j.tree === job.tree && j.task === job.task &&
        j.epic === job.epic && (j.input || "") === (job.input || "") && j.startedAt && j.endedAt && ["ok","fail"].includes(j.status));
    const last = prior.at(-1);
    if (!last) return;
    const why = job.targetMachine ? "запрошена конкретная машина" : last.status === "fail" ? "прошлый запуск упал" :
        fp && last.fpEnd && fp !== last.fpEnd ? "изменился код" : job.by || "повторная проверка";
    return { why, previous: last.id, count: prior.length, ms: prior.slice(1).reduce((s,j) => s + Math.max(0,j.endedAt-j.startedAt),0) };
}
