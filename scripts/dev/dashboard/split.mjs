// split.mjs — деление задачи по машинам (шардирование): у задачи с `split` в конфиге (project.mjs) прогон с большим
// набором файлов ставится «задачей-родителем», которая раскладывает файлы по корзинам равной длительности (по прошлым
// замерам сьютов из журналов, для новых — средняя), ставит части обычными прогонами на свободные места машин, ждёт их и
// собирает их журналы в свой: у родителя один итог (зелёный, только если зелёные все части), разбор спек, станции и
// перепрогон упавших идут по нему. Правила — split-rules.mjs.
//
// Не делится: задача без `split` (тайпчек, сборка, гарды, селф-тесты, выкат и приёмка), прогон короче minSec, файлов меньше
// minFiles, одна машина на дорожке, сама часть (splitOf), прогоны поезда и полного прогона (у них свой порядок).
import fs from "node:fs";
import path from "node:path";
import { PROJECT } from "../slots.mjs";
import { DATA, FINAL, logEvent, logPath } from "./config.mjs";
import { git } from "./git.mjs";
import { jobList } from "./jobs.mjs";
import { late } from "./late.mjs";
import { shardApi } from "./shard.mjs";
import { readJson, saveJson } from "./store.mjs";
import { SPEC_FILE_RE } from "./fingerprint.mjs";
import { specInput } from "./parsers.mjs";
import { DEFAULT_TIME_RE, avgTime, bucketize, parseSuiteTimes, procsFor, splitCount, timeOf } from "./split-rules.mjs";

const { enqueue, cancelJobNow } = late("runner.mjs", ["enqueue", "cancelJobNow"]);
export const SPLIT_LANE = "split";
export const SPEC_TIMES_FILE = path.join(DATA, "spec-times.json");
export const splitCfg = (taskId) => ((PROJECT.tasks || {})[taskId] || {}).split || null;

// Замеры: { задача: { файл: секунды, "*": секунды прогона целиком (для деления встроенным шардом) } }.
let times = null;
let saveTimer = null;
const timesAll = () => times || (times = readJson(SPEC_TIMES_FILE, {}) || {});
export const timesOf = (taskId) => timesAll()[taskId] || {};

/** Итог прогона задачи с `split` → замеры сьютов из его журнала (у родителя — нет: замеры пишут части). */
export function recordTimes(job) {
    const fr = PROJECT.fullRun, bal = fr && fr.balance && job && job.task === fr.task ? { timeRe: fr.balance.timeRe } : null;
    const cfg = splitCfg(job && job.task) || bal;
    if (!cfg || job.splitParent || !["ok", "fail"].includes(job.status))
        return;
    let text = "";
    try {
        text = fs.readFileSync(logPath(job.id), "utf8");
    }
    catch {
        return;
    }
    const got = parseSuiteTimes(text, cfg.timeRe || DEFAULT_TIME_RE), all = timesAll(), cur = all[job.task] || (all[job.task] = {});
    Object.assign(cur, got);
    if (job.status === "ok" && job.startedAt && job.endedAt && !job.splitOf && !(job.input || "").trim())
        cur["*"] = Math.round((job.endedAt - job.startedAt) / 1000);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveJson(SPEC_TIMES_FILE, timesAll(), 1), 2000);
}

/** Сколько машин может взять задачу дорожки lane: эта машина (если обслуживает дорожку) и удалённые на связи. */
export function placesFor(lane) {
    let n = 0;
    for (const m of Object.values(PROJECT.machines)) {
        if (m.lanes && !m.lanes.includes(lane))
            continue;
        if (m.id === "local" || shardApi().slotOnline(m.id))
            n++;
    }
    return n;
}

/** Файлы спек задачи для ввода: jest — ввод-регулярка по пути, vitest — подстроки через запятую; пусто и from:dir — каталог. */
export async function filesFor(cwd, taskId, input, cfg) {
    const task = PROJECT.tasks[taskId];
    const r = await git(cwd, ["ls-files", "--cached", "--others", "--exclude-standard"], 60000, true);
    if (!r.ok)
        return [];
    // каталог спек задачи (split.dir) — иначе ввод-шаблон зацепил бы одноимённые спеки других приложений
    const sub = cfg.dir ? cfg.dir + "/" : task.cwd ? task.cwd + "/" : "";
    let all = String(r.out || "").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && SPEC_FILE_RE.test(x) && !/node_modules\//.test(x) && (!sub || x.startsWith(sub)));
    const inp = String(input || "").trim();
    if (!inp)
        return cfg.from === "dir" ? all : [];
    if (task.parser === "jest") {
        let re;
        try {
            re = new RegExp(inp);
        }
        catch {
            return [];
        }
        return all.filter((x) => re.test(x));
    }
    if (task.parser === "vitest") {
        const parts = inp.split(",").map((x) => x.trim()).filter(Boolean);
        return all.filter((x) => parts.some((p) => x.includes(p)));
    }
    return [];
}

/** Ввод части из её файлов: у jest — имена, экранированные и через «|»; у vitest — имена через запятую. */
export function partInput(taskId, files) {
    const si = specInput(taskId);
    if (si)
        return si.make(files);
    return [...new Set(files.map((f) => String(f).split("/").pop()))].join(",");
}

/**
 * План деления прогона → { mode, parts: [{ input, env, files, sec }], why } или null (не делить). Части по файлам — корзины
 * равной длительности; встроенный шард — тот же ввод и DISPATCHER_SHARD=i/n у каждой части.
 */
export async function planSplit({ cwd, taskId, input = "", lane }) {
    const cfg = splitCfg(taskId);
    if (!cfg || !cwd)
        return null;
    const places = placesFor(lane), tt = timesOf(taskId);
    if (cfg.mode === "shard") {
        const sec = tt["*"] || 0, c = splitCount({ sec, places, minSec: cfg.minSec, maxParts: cfg.maxParts, mode: "shard" });
        if (c.parts < 2)
            return null;
        return { mode: "shard", why: c.why, parts: Array.from({ length: c.parts }, (_, i) => ({ input, files: [], sec: Math.round(sec / c.parts),
            env: { DISPATCHER_SHARD: i + 1 + "/" + c.parts, DISPATCHER_SHARD_ARG: "--shard=" + (i + 1) + "/" + c.parts } })) };
    }
    const files = await filesFor(cwd, taskId, input, cfg);
    const avg = avgTime(tt), sec = files.reduce((s, f) => s + timeOf(f, tt, avg), 0);
    const c = splitCount({ files: files.length, sec, places, minFiles: cfg.minFiles, minSec: cfg.minSec, maxParts: cfg.maxParts });
    if (c.parts < 2)
        return null;
    return { mode: "files", why: c.why, parts: bucketize(files, tt, c.parts).map((b) => ({ input: partInput(taskId, b.files), files: b.files, sec: b.sec, env: {} })) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Шаг родителя: поставить части, дождаться итогов всех, собрать их журналы в свой. Красная или оборванная часть — шаг
 * красный (родитель красный). Родителя сняли — сняты и части. Часть не поставилась своей задачей (отказ очереди или
 * вернулась чужая задача — например, сам родитель) — уже поставленные части сняты, родитель сразу красный с причиной:
 * ждать такую часть было бы вечно.
 */
export function coordinatorStep(plan, { treeKey, cwd, label, taskId, lane, stepFor, extra = {} }) {
    return {
        show: "деление по машинам: частей " + plan.parts.length + " (" + plan.why + ")",
        cwd,
        js: async (write, job) => {
            const kids = [];
            const n = plan.parts.length;
            const dropKids = async () => {
                for (const k of kids)
                    if (k && k.splitOf === job.id && !FINAL.includes(k.status))
                        await cancelJobNow(k).catch(() => { });
            };
            const put = async (p, i) => {
                let k = null, why = "";
                try {
                    k = await enqueue({ treeKey, cwd, label: label + " · часть " + (i + 1) + "/" + n, taskId, input: p.input, lane,
                        steps: [{ ...stepFor(p.input), env: { ...(p.env || {}) } }],
                        extra: { ...extra, by: extra.by || "деление", splitOf: job.id, splitPart: i + 1, env: p.env || {}, auto: true } });
                }
                catch (e) {
                    why = "очередь отказала: " + e.message;
                }
                if (k && k.id !== job.id && k.splitOf === job.id && !kids.some((x) => x && x.id === k.id))
                    return k;
                why = why || (!k ? "очередь не вернула задачу" : k.id === job.id ? "вместо части вернулся сам родитель " + k.id : "вместо части вернулась чужая задача " + k.id);
                write("часть " + (i + 1) + "/" + n + " не поставлена: " + why + "\n");
                logEvent("split.fail", { id: job.id, tree: treeKey, task: taskId, part: i + 1, parts: n, why: why.slice(0, 300) });
                await dropKids();
                throw new Error("деление по машинам: часть " + (i + 1) + "/" + n + " не поставлена (" + why + ") — части сняты");
            };
            for (const [i, p] of plan.parts.entries()) {
                const k = await put(p, i);
                kids.push(k);
                const what = p.files.length ? " — файлов " + p.files.length + ", ожидается ~" + p.sec + " с" : " — " + (p.env.DISPATCHER_SHARD_ARG || "");
                write("часть " + (i + 1) + "/" + n + ": " + k.id + what + "\n");
            }
            job.splitKids = kids.map((k) => k.id);
            logEvent("split.start", { id: job.id, tree: treeKey, task: taskId, parts: kids.length, kids: job.splitKids.join(",") });
            const shown = new Set();
            for (;;) {
                if (job.cancelled) {
                    await dropKids();
                    throw new Error("снят — части сняты тоже");
                }
                // часть оборвана недоступностью машины или перезапуском — один повтор той же корзины
                for (const [i, k] of kids.entries())
                    if (k.status === "interrupted" && !k.splitRetried && !job.cancelled) {
                        k.splitRetried = true;
                        const again = await put(plan.parts[i], i);
                        write("часть " + k.id + " оборвана (" + (k.infraWhy || "перезапуск") + ") — повтор: " + again.id + "\n");
                        kids[i] = again;
                    }
                for (const k of kids)
                    if (FINAL.includes(k.status) && !shown.has(k.id)) {
                        shown.add(k.id);
                        let text = "";
                        try {
                            text = fs.readFileSync(logPath(k.id), "utf8");
                        }
                        catch { }
                        write("\n══ часть " + k.id + " (" + k.status + (k.runOn ? ", " + k.runOn : "") + ") ══\n" + text + "\n");
                    }
                if (kids.every((k) => FINAL.includes(k.status)))
                    break;
                await sleep(2000);
            }
            const bad = kids.filter((k) => k.status !== "ok" && k.status !== "skipped");
            write("\n══ итог деления: " + (kids.length - bad.length) + " из " + kids.length + " частей зелёные ══\n");
            if (bad.length)
                throw new Error("красные или оборванные части: " + bad.map((k) => k.id + " " + k.status).join(", "));
        },
    };
}

/** Переменные числа процессов задачи на её машине (machines.<id>.procs): задача на машине одна — её место шире. */
export function procsEnv(job, jobs = jobList()) {
    const mk = job.runOn || "local", m = PROJECT.machines[mk];
    if (!m || !m.procs)
        return null;
    const busy = jobs.filter((j) => j.status === "running" && (j.runOn || "local") === mk && !j.splitParent && PROJECT.tasks[j.task]).length;
    return procsFor({ cfg: m.procs, places: m.workers, busy });
}

/** Строка экспорта переменных для команды удалённой машины. */
export const envPrefix = (env) => {
    const e = Object.entries(env || {}).filter(([k]) => /^[A-Z_][A-Z0-9_]*$/.test(k));
    return e.length ? "export " + e.map(([k, v]) => k + "='" + String(v).replace(/'/g, "'\\''") + "'").join(" ") + "; " : "";
};
