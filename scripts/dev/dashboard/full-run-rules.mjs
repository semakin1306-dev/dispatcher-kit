// full-run-rules.mjs — чистые правила полного прогона по частям (страница /shard, кнопка «Полный прогон» на линии staging).
// Полный прогон — это пачка обычных прогонов диспетчерской: по одному на часть каталога проекта (задача `fullRun.task`,
// ввод — id части). Места выдают машины прогонов (machines.mjs, slot-places.mjs) как любой другой задаче, поэтому
// клетки, доставка кода по sha, подготовка машины и приоритет этой машины работают сами. Здесь — только решения:
// какие части гонять и в каком порядке, что показать, какую часть повторить. Ничего не пишет и никого не зовёт.

export const RUNNING = ["queued", "waiting", "running"];
export const FINAL_PART = ["ok", "fail", "skipped", "cancelled", "interrupted"];

/**
 * Каталог частей из вывода команды проекта: строки, совпавшие с `re` (группа 1 — id части), по порядку, без повторов.
 * `exclude` — id, которые в полный прогон не идут.
 */
export function parseCatalog(text, re, exclude = []) {
    const rx = re instanceof RegExp ? re : new RegExp(String(re), "m");
    const flags = rx.flags.includes("g") ? rx.flags : rx.flags + "g";
    const g = new RegExp(rx.source, flags.includes("m") ? flags : flags + "m");
    const clean = String(text || "").replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "");
    const out = [], seen = new Set(), skip = new Set(exclude || []);
    for (const m of clean.matchAll(g)) {
        const id = m[1];
        if (id && !seen.has(id) && !skip.has(id)) {
            seen.add(id);
            out.push(id);
        }
    }
    return out;
}

/**
 * Порядок частей: сначала самые долгие по прошлым прогонам (так очередь лучше раскладывается по местам и хвост короче),
 * части без истории — в порядке каталога после тех, что с историей.
 */
export function orderParts(ids, lastSec = {}) {
    const idx = new Map(ids.map((id, i) => [id, i]));
    return [...ids].sort((a, b) => {
        const sa = lastSec[a], sb = lastSec[b];
        if (sa != null && sb != null && sa !== sb)
            return sb - sa;
        if ((sa != null) !== (sb != null))
            return sa != null ? -1 : 1;
        return idx.get(a) - idx.get(b);
    });
}

/** Длительности частей последнего законченного прогона (для порядка следующего): { id: сек }. */
export function lastDurations(run, jobsById) {
    const out = {};
    for (const p of Object.values((run && run.parts) || {})) {
        const j = jobsById.get(p.jobs[p.jobs.length - 1]);
        if (j && j.startedAt && j.endedAt && ["ok", "fail"].includes(j.status))
            out[p.id] = Math.round((j.endedAt - j.startedAt) / 1000);
    }
    return out;
}

/**
 * Времена частей для порядка: свежие замеры последнего прогона поверх накопленных. Накопленные не чистятся вместе с
 * историей: без них кнопка «Очистить» роняла порядок в каталог, и долгие части уезжали в хвост (проверка 03.12).
 */
export const timesForOrder = (times = {}, last = {}) => ({ ...times, ...last });

/**
 * Времена корзин равной длительности из плана деления: «balanced-N» → ожидаемые секунды. Без них orderParts увёл бы
 * самые большие куски в конец (у них ещё нет своей истории), и хвост прогона вырос бы на всю корзину.
 */
export const bucketTimes = (plan) => (plan && Array.isArray(plan.secs)
    ? Object.fromEntries(plan.secs.map((s, i) => ["balanced-" + (i + 1), s]))
    : {});

/** Слить замеры законченных частей прогона в накопленные. → true, если что-то изменилось. */
export function mergeTimes(times, run, jobsById) {
    let changed = false;
    for (const [id, s] of Object.entries(lastDurations(run, jobsById)))
        if (times[id] !== s) {
            times[id] = s;
            changed = true;
        }
    return changed;
}

/** Последний прогон части и её итог. Пропущенная (неприменимо) — не провал. */
export function partState(p, jobsById) {
    const id = p.jobs[p.jobs.length - 1];
    const j = id ? jobsById.get(id) || (p.finished?.id === id ? p.finished : null) : null;
    if (p.paused && (!j || !RUNNING.includes(j.status)))
        return { status: "paused", job: null };
    if (!j)
        return { status: id ? "lost" : "queued", job: null };
    const status = j.status === "skipped" && j.na ? "skipped" : j.status;
    return { status, job: j };
}

/**
 * Решение по части после её прогона: окружное падение на удалённой машине повторяется один раз на этой машине
 * (на удалённой нет ключей/службы — повтор там ничего не изменит). `envFail(job)` — признак окружения из regress.mjs.
 */
export function retryPlan(p, jobsById, envFail, { maxTries = 2 } = {}) {
    const { status, job } = partState(p, jobsById);
    if (status !== "fail" || !job || p.jobs.length >= maxTries)
        return null;
    if (job.runOn && job.runOn !== "local" && envFail(job))
        return { only: ["local"], why: "окружение на " + job.runOn + " — повтор на этой машине" };
    return null;
}

/**
 * Перепрогон «только красное» внутри части: из журнала её последнего прогона — файлы, которые упали.
 * `cfg` — `fullRun.rerunFiles` проекта: `failRe` (строка журнала упавшего файла, файл — первая группа), `doneRe` (раннер
 * дошёл до своего итога: без него журнал оборван — обрыв, клетка памяти — и упавшие файлы известны не все), `max`.
 * → массив файлов или null (гнать часть целиком): нет настройки, нет итога раннера, нет ни одного файла, их слишком много.
 */
export function failedFilesOf(text, cfg) {
    if (!cfg || !cfg.failRe || !cfg.doneRe || !text)
        return null;
    let fail, done;
    try {
        fail = new RegExp(cfg.failRe, "gm");
        done = new RegExp(cfg.doneRe, "m");
    }
    catch {
        return null;
    }
    if (!done.test(text))
        return null;
    const files = new Set();
    for (const m of text.matchAll(fail))
        if (m[1])
            files.add(m[1]);
    const max = Number(cfg.max) > 0 ? Number(cfg.max) : 60;
    return files.size && files.size <= max ? [...files].sort() : null;
}

// Переносим только целые части одного неизменного каталога на том же коммите.
// Повтор по нескольким файлам сам по себе не доказывает прохождение всей части.
export function sameCatalog(prev, run) {
    return !!(prev && run.sha && prev.sha === run.sha && run.rerunOf === prev.id &&
        run.configId && prev.configId === run.configId && prev.status === "done" &&
        (!prev.rerunOf || prev.coverage) && prev.order?.length);
}

export function carryParts(prev, run, jobs) {
    if (!sameCatalog(prev,run)) return null;
    const all = prev.coverage?.all || prev.order;
    const required = new Set(run.order);
    if (!required.size || required.size !== run.order.length || new Set(all).size !== all.length ||
        Object.keys(prev.parts).length !== prev.order.length || Object.keys(run.parts).length !== required.size) return null;
    const inherited = {...prev.coverage?.inherited};
    for (const id of prev.order) {
        const part = prev.parts[id];
        if (!part || part.narrow || !all.includes(id)) return null;
        const {status, job} = partState(part,jobs);
        if (status === "ok" && job.id && !job.cancelled && !job.dry && !job.infra && !job.envFail) inherited[id] = job.id;
        else if (!required.delete(id) || !run.parts[id] || run.parts[id].narrow ||
            (run.parts[id].input || id) !== (part.input || id)) return null;
    }
    if (required.size || !all.every(id => Object.hasOwn(inherited,id) !== run.order.includes(id))) return null;
    return {all, inherited};
}

function validCoverage(run) {
    const {all,inherited} = run.coverage || {};
    if (!Array.isArray(all) || !inherited || !Array.isArray(run.order) || !run.configId ||
        new Set(all).size !== all.length || all.length !== run.order.length + Object.keys(inherited).length) return false;
    return all.every(id => Object.hasOwn(inherited,id)
        ? !!inherited[id] && !run.order.includes(id) : run.order.includes(id) && !!run.parts[id] && !run.parts[id].narrow);
}

/** Сводка прогона для линии staging и страницы: { id, sha, status, ok, fail, skipped, notrun, running, total, ... }. */
export function summarize(run, jobsById) {
    if (!run)
        return null;
    const st = Object.values(run.parts || {}).map((p) => partState(p, jobsById).status);
    const n = (xs) => st.filter((s) => xs.includes(s)).length;
    const running = n(RUNNING), ok = n(["ok"]), fail = n(["fail"]), skipped = n(["skipped"]);
    const pausedParts = n(["paused"]);
    const notrun = st.length - running - ok - fail - skipped - pausedParts;
    const status = run.status === "cancelled" ? "cancelled" : running || run.paused ? "running" : "done";
    const incomplete = run.order && (run.order.length !== st.length || new Set(run.order).size !== st.length || run.order.some(id => !Object.hasOwn(run.parts,id)));
    const full = !run.rerunOf || validCoverage(run);
    const outcome = status !== "done" ? status : fail ? "failed" : notrun || skipped || pausedParts || incomplete || !ok ? "incomplete" : !full ? "partial" : "passed";
    return {
        ...(run.paused ? { paused: true, pausedParts, draining: running > 0 } : {}),
        ...(run.coverage && full ? { coveredTotal: run.coverage.all.length, inherited: Object.keys(run.coverage.inherited).length } : {}),
        outcome, completed: status === "done", passed: outcome === "passed",
        id: run.id, sha: run.sha, subject: run.subject || "", status, prepOnly: false,
        ok, fail, skipped, notrun, running, total: st.length, startedAt: run.startedAt, endedAt: run.endedAt || null, by: run.by || "",
        rerunOf: run.rerunOf || null,
    };
}

/** Части для перепрогона красных: провал, оборванные и снятые (последний итог не зелёный и не «неприменимо»). */
export function redParts(run, jobsById) {
    return Object.values((run && run.parts) || {})
        .filter((p) => ["fail", "cancelled", "interrupted", "lost"].includes(partState(p, jobsById).status))
        .map((p) => p.id);
}

/** Подробный вид для страницы /shard и экрана машины: части с машиной, временем и итогом; разрез по машинам. */
export function runView(run, jobsById, { label = (x) => x, now = Date.now() } = {}) {
    if (!run)
        return null;
    const parts = run.order.map((id) => {
        const p = run.parts[id], { status, job } = partState(p, jobsById);
        const end = job && (job.endedAt || (job.status === "running" ? now : null));
        return {
            id, status, tries: p.jobs.length, jobId: job ? job.id : null, machine: job ? job.runOn || null : null,
            mLabel: job && job.runOn ? label(job.runOn) : "",
            sec: job && job.startedAt && end ? Math.round((end - job.startedAt) / 1000) : null,
            summary: job && FINAL_PART.includes(job.status) ? String(job.summary || "").slice(0, 300) : "",
            tail: job && job.status === "running" ? (job.tailLines || []).slice(-3) : [],
            only: p.only || null, note: p.note || "",
        };
    });
    const machines = {};
    for (const x of parts) {
        if (!x.machine)
            continue;
        const m = machines[x.machine] || (machines[x.machine] = { label: x.mLabel, done: 0, fail: 0, running: 0, current: "" });
        if (x.status === "running") {
            m.running++;
            m.current = m.current || x.id;
        }
        else if (["ok", "fail", "skipped"].includes(x.status)) {
            m.done++;
            if (x.status === "fail")
                m.fail++;
        }
    }
    const closed = new Set(run.order.flatMap(id => run.parts[id].jobs.flatMap(j => jobsById.get(j)?.quarantineClosed || [])));
    return { ...summarize(run, jobsById), parts, machines, quarantineClosed: closed.size };
}
