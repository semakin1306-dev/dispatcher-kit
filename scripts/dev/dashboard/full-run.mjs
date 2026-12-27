import { createHash } from "node:crypto";
import { childEnv } from "../runtimes/child-env.mjs";
// full-run.mjs — полный прогон по частям: каталог частей проекта → по прогону на часть → машины прогонов разбирают очередь.
// Конфиг проекта `fullRun`: { task, listCmd, listRe, exclude?, pin? } (project.mjs). Решения — в full-run-rules.mjs.
// Подключается в boot.mjs поверх реализации машин (installFullRun): shardApi().start/cancel/pub/summary/log.
// Данные: DATA/full-run.json — последние прогоны (id, коммит staging, части и номера их прогонов). Итоги частей — в
// записях прогонов диспетчерской (runs.jsonl), сюда не копируются.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { MAIN, PROJECT, WT } from "../slots.mjs";
import { DATA, RUNS_JSONL, logEvent, logPath } from "./config.mjs";
import { git } from "./git.mjs";
import { packageReadiness } from "./build-packages.mjs";
import { jobList } from "./jobs.mjs";
import { envFailInLog } from "./regress.mjs";
import { enqueue, killJobProcs, killTree, procs, queues, save } from "./runner.mjs";
import { kick } from "./snapshot.mjs";
import { readJson, saveJson, writeJsonSync } from "./store.mjs";
import { PROJECT_HOOKS, TASKS, stepOfTask } from "./tasks.mjs";
import { bucketize } from "./split-rules.mjs";
import { timesOf } from "./split.mjs";
import { matchAny } from "./tasks.mjs";
import { sameCatalog, carryParts, bucketTimes, failedFilesOf, lastDurations, mergeTimes, orderParts, parseCatalog, redParts, retryPlan, runView, summarize, timesForOrder } from "./full-run-rules.mjs";

export const FULL_RUN_FILE = path.join(DATA, "full-run.json");
const KEEP = 10, TREE = "orchestrator-staging", JOB_ID_RE = /^j\d{1,7}$/;
const NO_CFG = "полный прогон не настроен: в dispatcher.project.json нет `fullRun` (task, listCmd, listRe)";

const byId = () => new Map((jobList() || []).map((j) => [j.id, j]));

// ───────────────────────────── папка прогона на этой машине ─────────────────────────────
// Части на этой машине шли в основной папке на её HEAD — а HEAD уходит вперёд с каждым вливом, и часть проверяла не тот
// коммит, что прогон. Теперь — своя папка прогона (fullRun.runDir,
// по умолчанию да) на sha прогона, как папки прогонов удалённых машин: зависимости и сборка (неотслеживаемое из .gitignore)
// остаются между прогонами, подготовка — один раз на sha. С неё же снимок для удалённых машин.
export const RUN_DIR = path.join(WT, "_fullrun");
// отметка «папка подготовлена на sha» — в папке данных, не в папке прогона: там она была бы неотслеживаемым файлом в снимке
const PREP_STAMP = path.join(DATA, "fullrun-prepared.json");

/** Папка прогона на sha: нет — git worktree add, есть — checkout -f и clean (следы прошлого прогона). → { ok, why }. */
export async function ensureRunDir(sha, { dir = RUN_DIR, main = MAIN } = {}) {
    if (!fs.existsSync(path.join(dir, ".git"))) {
        await git(main, ["worktree", "prune"], 60000, true);
        const r = await git(main, ["worktree", "add", "-q", "--detach", dir, sha], 600000, true);
        return r.ok ? { ok: true } : { ok: false, why: "папка прогона не создана: " + String(r.err || r.out).slice(0, 200) };
    }
    const c = await git(dir, ["checkout", "-q", "--detach", "-f", sha], 600000, true);
    if (!c.ok)
        return { ok: false, why: "папка прогона не перешла на " + String(sha).slice(0, 10) + ": " + String(c.err || c.out).slice(0, 200) };
    await git(dir, ["clean", "-fdq"], 600000, true);
    return { ok: true };
}

/** Команды подготовки папки прогона: machines.local.prepare, иначе подготовка слота (slotPrepare). */
export const runDirPrepare = () => ((PROJECT.machines.local || {}).prepare || []).length ? PROJECT.machines.local.prepare : (PROJECT.slotPrepare || []).map((x) => x.run);

/** Надстройка проекта slotPrepare (файлы окружения и т. п.) — для папки прогона как для свежего слота; её команды — после. */
function hookPrepare(dir, write) {
    if (!PROJECT_HOOKS.slotPrepare)
        return [];
    try {
        const r = PROJECT_HOOKS.slotPrepare({ dir, main: MAIN, fresh: true });
        return Array.isArray(r) ? r.filter((x) => typeof x === "string" && x.trim()) : [];
    }
    catch (e) {
        write("✗ надстройка slotPrepare: " + e.message + "\n");
        return [];
    }
}

// Папку прогона просят сразу двое — кнопка «Подготовить машины» и старт полного прогона: два worktree add в одну папку
// подрались бы, поэтому обе ждут одну и ту же попытку на sha.
let dirFlight = null;
async function ensureRunDirOnce(sha) {
    if (dirFlight && dirFlight.sha === sha)
        return dirFlight.p;
    const p = ensureRunDir(sha);
    dirFlight = { sha, p };
    try {
        return await p;
    }
    finally {
        if (dirFlight && dirFlight.p === p)
            dirFlight = null;
    }
}

let prepFlight = null;
/** Подготовить папку прогона один раз на sha (отметка переживает перезапуск); части ждут одну и ту же подготовку. */
export function prepOnce(sha, write, { dir = RUN_DIR, cmds = runDirPrepare(), sh = shRun, hook = true } = {}) {
    if (prepFlight && prepFlight.sha === sha && prepFlight.dir===dir)
        return prepFlight.p;
    const p = (async () => {
        const stamped = (readJson(PREP_STAMP, {}) || {})[dir] === sha;
        if (stamped && (await packageReadiness({dir})).ready) return;
        // Если пропала только сборка, не устанавливаем заново зависимости во время работы других частей.
        const build = PROJECT.slotPrepare.filter(s=>s.when==="build" && cmds.includes(s.run)).map(s=>s.run);
        const prepare = stamped && build.length ? build : cmds;
        for (const c of [...prepare, ...(hook ? hookPrepare(dir, write) : [])]) {
            write("$ " + c + "   (подготовка папки прогона)\n");
            const code = await sh(c, dir, write);
            if (code)
                throw new Error("подготовка папки прогона не прошла (код " + code + "): " + c);
        }
        const packages=await packageReadiness({dir});
        if (!packages.ready) throw Error("После подготовки полного прогона не готовы пакеты · "+packages.issues.slice(0,3).join(", "));
        writeJsonSync(PREP_STAMP, { ...(readJson(PREP_STAMP, {}) || {}), [dir]: sha });
    })().finally(() => {
        if (prepFlight && prepFlight.p === p)
            prepFlight = null;
    });
    prepFlight = { sha, p, dir };
    return p;
}

export function shRun(cmd, cwd, write, { spawnFn = spawn } = {}) {
    return new Promise((res) => {
        const env = childEnv("job", { extra: { FORCE_COLOR: "0" } });
        const c = spawnFn("bash", ["-lc", cmd], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
        c.stdout.on("data", (d) => write(String(d)));
        c.stderr.on("data", (d) => write(String(d)));
        c.on("error", (e) => { write("✗ " + e.message + "\n"); res(127); });
        c.on("close", (code) => res(code === null ? 130 : code));
    });
}

/** Команда каталога частей в основной папке (staging): stdout, без прокси, с таймаутом. */
export function runList(cmd, timeoutMs = 120000, { spawnFn = spawn, cwd = MAIN } = {}) {
    return new Promise((res, rej) => {
        const env = childEnv("job", { directNetwork: true });
        const c = spawnFn("bash", ["-lc", cmd], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "", err = "";
        const t = setTimeout(() => {
            try { c.kill("SIGKILL"); } catch { /* уже нет */ }
            rej(new Error("каталог частей: нет ответа за " + Math.round(timeoutMs / 1000) + " с"));
        }, timeoutMs);
        c.stdout.on("data", (d) => { out += d; });
        c.stderr.on("data", (d) => { err = (err + d).slice(-400); });
        c.on("error", (e) => { clearTimeout(t); rej(e); });
        c.on("close", (code) => {
            clearTimeout(t);
            if (code === 0 || out.trim())
                res(out);
            else
                rej(new Error("каталог частей: код " + code + (err ? " — " + err.trim() : "")));
        });
    });
}

/**
 * Части по шаблонам fullRun.balance.parts → корзины равной длительности по прошлым замерам сьютов (большие части на
 * сервере шли 15–25 мин). filesOf(id) → файлы части. → { ids, inputs: { id корзины: ввод } } или null (делить нечего).
 */
export async function balancePlan(ids, bal, filesOf, times = {}) {
    const pick = ids.filter((id) => matchAny(id, bal.parts));
    if (pick.length < 2)
        return null;
    const files = [];
    for (const id of pick)
        files.push(...(await filesOf(id)));
    if (!files.length)
        return null;
    const bins = bucketize(files, times, bal.buckets || pick.length), inputs = {};
    bins.forEach((b, i) => {
        const id = "balanced-" + (i + 1);
        inputs[id] = String(bal.input || "{part}::{files}").replace("{part}", id).replace("{files}", b.files.join(","));
    });
    return { ids: [...ids.filter((id) => !pick.includes(id)), ...Object.keys(inputs)], inputs, from: pick, secs: bins.map((b) => b.sec) };
}

/** Снять прогон диспетчерской (как кнопка ✕ на странице): из очереди — сразу, идущий — отметкой и сигналом. */
async function cancelJob(j, slotCancel) {
    if (j.status === "queued") {
        j.cancelled = true;
        for (const q of Object.values(queues)) {
            const i = q.indexOf(j);
            if (i >= 0)
                q.splice(i, 1);
        }
        j.status = "cancelled";
        j.endedAt = Date.now();
    }
    else if (j.status === "waiting") {
        j.cancelled = true;
        j.status = "cancelled";
        j.endedAt = Date.now();
    }
    else if (j.status === "running") {
        j.cancelled = true;
        if (j.runOn && slotCancel)
            await slotCancel(j.id, j.runOn).catch(() => { });
        killJobProcs(j.id);
    }
}

/**
 * Замеры частей из журнала прогонов на диске (runs.jsonl): память держит последние KEEP_JOBS, а замеры нужны и после
 * перезапуска, и после кнопки «Очистить» — по ним части ставятся долгими вперёд. Берём полные части: ввод без «::»
 * (перепрогон красных меряет только упавшие файлы и для порядка обманет) — по последнему замеру каждой части.
 */
export function timesFromJournal(taskId, file = RUNS_JSONL) {
    if (!taskId)
        return {};
    let text = "";
    try {
        text = fs.readFileSync(file, "utf8");
    }
    catch {
        return {};
    }
    const byJob = new Map();
    for (const line of text.split("\n")) {
        if (!line || !line.includes('"fullRun"'))
            continue;
        try {
            const j = JSON.parse(line);
            if (j && j.id)
                byJob.set(j.id, j);
        }
        catch { /* обрыв строки при записи — пропускаем */ }
    }
    const out = {}, at = {};
    for (const j of byJob.values()) {
        const input = String(j.input || "");
        if (j.task !== taskId || !input || input.includes("::") || j.startedAt == null || j.endedAt == null || !["ok", "fail"].includes(j.status))
            continue;
        if (at[input] && at[input] > j.endedAt)
            continue;
        at[input] = j.endedAt;
        out[input] = Math.round((j.endedAt - j.startedAt) / 1000);
    }
    return out;
}

/**
 * Реализация полного прогона поверх машин. base — текущая реализация shardApi() (машины): её pub/machineLabel/slotCancel
 * берутся как есть. → объект с методами, которые ставятся в shardApi() вместо заглушек «полного прогона нет».
 */
export function createFullRun(base, { cfg = PROJECT.fullRun, file = FULL_RUN_FILE, tickMs = 5000 } = {}) {
    const saved = readJson(file, { runs: [], times: {} }) || { runs: [] };
    // Времена частей живут отдельно от истории: историю чистят кнопкой, а порядок «долгие вперёд» без замеров
    // падает в каталог, и хвост прогона растягивается (проверка 03.12: «Очистить» перед прогоном).
    const st = { runs: saved.runs || [], times: { ...timesFromJournal(cfg && cfg.task), ...(saved.times || {}) } };
    const persist = () => saveJson(file, { runs: st.runs.slice(-KEEP), times: st.times });
    for (const r of st.runs)
        mergeTimes(st.times, r, byId());
    const active = () => {
        const r = st.runs[st.runs.length - 1];
        return r && r.status === "running" ? r : null;
    };
    const label = (mk) => (base.machineLabel ? base.machineLabel(mk) : mk);
    const task = cfg && cfg.task ? TASKS[cfg.task] : null;

    // input — что уходит задаче: имя части или «часть + только эти файлы» (перепрогон красного, fullRun.rerunFiles.input).
    async function enqueuePart(run, id, only = null, note = "", input = null) {
        const p = run.parts[id] || (run.parts[id] = { id, jobs: [], only: null, note: "" });
        if (input)
            p.input = input;
        const arg = p.input || id;
        const pin = only || (cfg.pin && cfg.pin[id]) || null;
        // своя папка прогона на sha: подготовка (один раз на sha) — шагом только этой машины, сама часть — в папке прогона
        const dir = run.runDir || MAIN, steps = [stepOfTask(task, dir, arg)];
        if (run.runDir)
            steps.unshift({ on: "here", show: "папка прогона на " + run.sha.slice(0, 10) + ": подготовка", cwd: dir, js: (write) => prepOnce(run.sha, write, { dir }) });
        const job = await enqueue({
            treeKey: TREE, cwd: dir, label: task.label + " · полный прогон", taskId: cfg.task, input: arg, lane: task.lane,
            steps, extra: { by: "полный прогон", fullRun: run.id, only: pin, ...(run.runDir ? { runDir: dir } : {}) },
        });
        // Ручное задание с тем же названием могло опередить постановку части.
        // Его результат не подтверждает проверку закреплённого коммита.
        if (job && (job.fullRun!==run.id || run.runDir && job.runDir!==run.runDir))
            throw Error("Часть уже поставлена вне текущего полного прогона");
        if (job && job.id && !p.jobs.includes(job.id))
            p.jobs.push(job.id);
        p.only = pin;
        if (note)
            p.note = note;
        return job;
    }

    // Подготовка с кнопки: папка прогона на нынешнем staging и её зависимости/сборка — один раз на sha. Части на этой
    // машине потом пропускают подготовку (отметка PREP_STAMP); удалённые машины готовят свои папки сами перед частью.
    let prep = null;
    const prepView = () => prep && {
        sha: prep.sha, status: prep.status, startedAt: prep.startedAt, endedAt: prep.endedAt, error: prep.error,
        tail: prep.tail.slice(-40),
    };

    async function prepNow({ by = "кнопка" } = {}) {
        if (!cfg || !task)
            return { ok: false, error: NO_CFG };
        if (cfg.runDir === false)
            return { ok: false, error: "папка прогона выключена (fullRun.runDir=false): готовить нечего" };
        if (active())
            return { ok: false, error: "полный прогон уже идёт: " + active().id };
        if (prep && prep.status === "running")
            return { ok: false, error: "подготовка уже идёт: staging " + prep.sha.slice(0, 10) };
        const head = await git(MAIN, ["rev-parse", "staging"]);
        if (!head.ok)
            return { ok: false, error: "staging не прочитан: " + String(head.err || head.out).slice(0, 160) };
        const sha = head.out;
        prep = { sha, status: "running", startedAt: Date.now(), endedAt: null, error: "", tail: [] };
        const write = (s) => {
            if (!prep)
                return;
            prep.tail.push(...String(s).split("\n").filter(Boolean));
            if (prep.tail.length > 200)
                prep.tail.splice(0, prep.tail.length - 200);
        };
        logEvent("fullrun.prep.start", { sha, by });
        write("staging " + sha.slice(0, 10) + ": папка прогона на этом коммите\n");
        (async () => {
            const d = await ensureRunDirOnce(sha);
            if (!d.ok)
                throw new Error(d.why);
            write("папка прогона готова: " + RUN_DIR + "\n");
            await prepOnce(sha, write);
        })().then(() => {
            prep.status = "ok";
            prep.endedAt = Date.now();
            logEvent("fullrun.prep.ok", { sha, by, sec: Math.round((prep.endedAt - prep.startedAt) / 1000) });
        }).catch((e) => {
            prep.status = "fail";
            prep.endedAt = Date.now();
            prep.error = String((e && e.message) || e).slice(0, 300);
            logEvent("fullrun.prep.fail", { sha, by, error: prep.error });
        });
        return { ok: true, sha, message: "подготовка папки прогона на " + sha.slice(0, 10) + " пошла" };
    }

    /** Очистить историю законченных полных прогонов (журналы частей и их логи остаются). Идущий прогон не трогаем. */
    async function forget() {
        if (active())
            return { ok: false, error: "полный прогон идёт: историю не чищу" };
        const n = st.runs.length;
        st.runs.length = 0;
        await persist();
        logEvent("fullrun.history.clear", { n });
        return { ok: true, count: n };
    }

    async function start({ prepOnly = false, rerunRed = false, by = "кнопка", afterMerge } = {}) {
        if (!cfg || !task)
            return { ok: false, error: NO_CFG };
        if (prepOnly)
            return prepNow({ by });
        if (active())
            return { ok: false, error: "полный прогон уже идёт: " + active().id };
        if (prep && prep.status === "running")
            return { ok: false, error: "идёт подготовка папки прогона (staging " + prep.sha.slice(0, 10) + ") — начните после неё" };
        const head = await git(MAIN, ["rev-parse", "staging"]), subj = await git(MAIN, ["log", "-1", "--format=%s", "staging"]);
        if (!head.ok)
            return { ok: false, error: "staging не прочитан: " + head.err.slice(0, 160) };
        const changed = {ok:false,deferred:true,error:"Изменился staging или остановлен автопоезд"};
        if (afterMerge && (head.out!==afterMerge.sha || cfg.runDir===false || !afterMerge.ready()))
            return changed;
        const prev = st.runs[st.runs.length - 1] || null, jobs = byId();
        let ids;
        if (rerunRed) {
            if (!prev)
                return { ok: false, error: "перепрогонять нечего: полного прогона ещё не было" };
            ids = redParts(prev, jobs);
            if (!ids.length)
                return { ok: false, error: "красных частей нет" };
        }
        else {
            try {
                ids = parseCatalog(await runList(cfg.listCmd), cfg.listRe, cfg.exclude || []);
            }
            catch (e) {
                return { ok: false, error: String((e && e.message) || e) };
            }
            if (!ids.length)
                return { ok: false, error: "каталог частей пуст: проверьте fullRun.listCmd и fullRun.listRe" };
        }
        // корзины равной длительности вместо больших фиксированных частей (fullRun.balance)
        let balanced = null;
        if (!rerunRed && cfg.balance) {
            try {
                balanced = await balancePlan(ids, cfg.balance, async (id) => (await runList(cfg.balance.filesCmd.split("{part}").join(id)))
                    .split(/\r?\n/).map((x) => x.trim()).filter(Boolean), timesOf(cfg.task));
            }
            catch (e) {
                logEvent("fullrun.balance.fail", { error: String(e.message || e).slice(0, 200) });
            }
            if (balanced) {
                ids = balanced.ids;
                logEvent("fullrun.balance", { from: balanced.from.join(","), buckets: Object.keys(balanced.inputs).length, secs: balanced.secs.join(",") });
            }
        }
        // Замеры корзин — из плана деления: иначе orderParts увёл бы самые большие куски в конец (у них ещё нет истории).
        const order = orderParts(ids, timesForOrder(st.times, { ...(prev ? lastDurations(prev, jobs) : {}), ...bucketTimes(balanced) }));
        // Каталог частей и подготовка папки занимают время. За это время
        // могли прийти пауза, новый влив или запрос на остановку сервера.
        const current = async () => {
            const [branch, head, status] = await Promise.all([
                git(MAIN,["branch","--show-current"]),
                git(MAIN,["rev-parse","HEAD"]),
                git(MAIN,["status","--porcelain","--untracked-files=no"]),
            ]);
            return branch.ok && branch.out==="staging" && head.ok && head.out===afterMerge.sha &&
                status.ok && !status.out && afterMerge.ready();
        };
        if (afterMerge && !await current()) return changed;
        let runDir = null;
        if (cfg.runDir !== false) {
            const d = await ensureRunDirOnce(head.out);
            if (!d.ok)
                return { ok: false, error: d.why };
            runDir = RUN_DIR;
        }
        if (afterMerge && !await current()) return changed;
        const run = { id: "fr" + Date.now().toString(36), sha: head.out, subject: subj.out || "", status: "running", startedAt: Date.now(), by, parts: {}, order,
            configId: createHash("sha256").update(JSON.stringify([cfg, task])).digest("hex"),
            rerunOf: rerunRed ? prev.id : null, runDir };
        st.runs.push(run);
        persist();
        logEvent("fullrun.start", { id: run.id, sha: run.sha, parts: order.length, rerun: !!rerunRed, by });
        // Перепрогон: часть, чей раннер дошёл до итога, гоняется только по упавшим файлам; оборванная — целиком.
        const narrow = {};
        // Если можно собрать полный итог, повторяем каждую упавшую часть целиком.
        if (rerunRed && cfg.rerunFiles && !sameCatalog(prev,run))
            for (const id of order) {
                const last = prev.parts[id] && prev.parts[id].jobs.slice(-1)[0];
                let text = "";
                try {
                    text = last && JOB_ID_RE.test(last) ? fs.readFileSync(logPath(last), "utf8") : "";
                }
                catch { }
                const files = failedFilesOf(text, cfg.rerunFiles);
                if (files)
                    narrow[id] = files;
            }
        for (const id of order)
            await enqueuePart(run, id, null, narrow[id] ? "только упавшие файлы: " + narrow[id].length : balanced && balanced.inputs[id] ? "корзина равной длительности" : "",
                narrow[id] ? String(cfg.rerunFiles.input || "{part}::{files}").replace("{part}", id).replace("{files}", narrow[id].join(","))
                    : (balanced && balanced.inputs[id]) || (prev && rerunRed && prev.parts[id] && prev.parts[id].input) || null)
                .catch((e) => logEvent("fullrun.enqueue.fail", { id: run.id, part: id, error: String(e.message || e).slice(0, 200) }));
        if (rerunRed) {
            for (const id of Object.keys(narrow)) if (run.parts[id]) run.parts[id].narrow = true;
            run.coverage = carryParts(prev, run, jobs);
        }
        persist();
        kick(50);
        return { ok: true, id: run.id, parts: order.length, sha: run.sha.slice(0, 10) };
    }

    // Пауза снимает незаконченные попытки. Сам прогон продолжает владеть
    // папкой, снимком кода и планом разбиения до отмены или завершения.
    async function pause(id) {
        const run = active();
        if (!run || run.id !== id || run.paused)
            return { ok: false, error: "Состояние прогона изменилось, обновите страницу" };
        const jobs = byId();
        const pending = Object.values(run.parts).map(p => [p, jobs.get(p.jobs.at(-1))])
            .filter(([, j]) => j && ["running", "queued", "waiting"].includes(j.status));
        if (!pending.length) return { ok: false, error: "Нет незавершённых частей" };
        if (pending.some(([, j]) => j.fullRun !== run.id))
            return { ok: false, error: "Часть выполняется отдельной задачей, дождитесь её завершения" };
        // Длинная пауза может пережить вытеснение старых заданий из журнала в памяти.
        for (const p of Object.values(run.parts)) {
            const j = jobs.get(p.jobs.at(-1));
            if (j && ["ok","fail","skipped"].includes(j.status)) {
                const {id,status,runOn,startedAt,endedAt,na,quarantineClosed} = j;
                p.finished = {id,status,runOn,startedAt,endedAt,na,quarantineClosed,summary:String(j.summary || "").slice(0,300)};
            }
        }
        run.paused = true;
        // Сначала синхронно снимаем очередь, до первого ожидания SSH.
        for (const [p] of pending) p.paused = true;
        const stopping = pending.map(([,j]) => cancelJob(j, base.slotCancel));
        save();
        await persist();
        await Promise.all(stopping);
        kick(50);
        logEvent("fullrun.pause", { id, count: pending.length });
        return { ok: true, message: "После остановки частей измените лимиты и нажмите «Продолжить»" };
    }

    async function resume(id) {
        const run = active();
        if (!run?.paused || run.id !== id)
            return { ok: false, error: "Нет такого прогона на паузе" };
        if (summarize(run, byId()).draining)
            return { ok: false, error: "Предыдущие процессы ещё завершаются" };
        const head = await git(run.runDir || MAIN, ["rev-parse","HEAD"]);
        if (!head.ok || head.out !== run.sha)
            return { ok: false, error: "Коммит в папке прогона изменился. Нужен новый полный прогон." };
        let count = 0;
        for (const key of run.order) {
            const p = run.parts[key];
            if (!p.paused) continue;
            const prev = p.jobs.at(-1);
            try {
                const job = await enqueuePart(run, key, p.only, p.note, p.input);
                if (!job?.id || job.id === prev) throw Error("не получен новый номер задания");
                // Прерванная попытка не должна исчерпывать повтор из-за сбоя машины.
                (p.pausedJobs ??= []).push(prev);
                p.jobs = p.jobs.filter(j => j !== prev);
                delete p.paused;
                count++;
                await persist();
            } catch (e) {
                // Частичная постановка не должна оставлять работающие задания под вывеской паузы.
                if (count) {
                    delete run.paused;
                    const stopped = await pause(id);
                    if (!stopped.ok) { run.paused = true; await persist(); }
                }
                logEvent("fullrun.resume.fail", { id, part:key, error:e.message });
                return { ok:false, error:"Не удалось поставить " + key + ": " + e.message + ". Повторите продолжение." };
            }
        }
        delete run.paused;
        await persist();
        kick(50);
        logEvent("fullrun.resume", { id, count });
        return { ok:true, message:"Заново распределено частей: " + count };
    }

    async function cancel() {
        const run = active();
        if (!run)
            return { ok: false, error: "полный прогон не идёт" };
        const jobs = byId();
        for (const p of Object.values(run.parts))
            for (const id of p.jobs) {
                const j = jobs.get(id);
                if (j && ["queued", "waiting", "running"].includes(j.status))
                    await cancelJob(j, base.slotCancel);
            }
        delete run.paused;
        for (const p of Object.values(run.parts)) delete p.paused;
        run.status = "cancelled";
        run.endedAt = Date.now();
        mergeTimes(st.times, run, jobs);
        persist();
        save();
        kick(50);
        logEvent("fullrun.cancel", { id: run.id });
        return { ok: true };
    }

    // Слежение: окружное падение на удалённой — повтор на этой машине; все части с итогом — прогон закончен.
    let ticking = false, changing = false;
    const exclusive = fn => async (...args) => {
        if (changing || ticking) return { ok:false, error:"Прогон обновляется, повторите действие" };
        changing = true;
        try { return await fn(...args); }
        finally { changing = false; }
    };
    async function tick() {
        const run = active();
        if (!run || run.paused || ticking || changing)
            return;
        ticking = true;
        try {
            const jobs = byId();
            for (const p of Object.values(run.parts)) {
                const plan = retryPlan(p, jobs, (j) => envFailInLog(j));
                if (plan) {
                    logEvent("fullrun.retry", { id: run.id, part: p.id, why: plan.why });
                    await enqueuePart(run, p.id, plan.only, plan.why).catch(() => { });
                }
            }
            const sm = summarize(run, byId());
            if (sm && sm.status === "done") {
                run.status = "done";
                Object.assign(run, { outcome: sm.outcome, passed: sm.passed, fail: sm.fail, notrun: sm.notrun, ok: sm.ok, skipped: sm.skipped, total: sm.total });
                run.endedAt = Date.now();
                logEvent("fullrun.done", { id: run.id, outcome: sm.outcome, ok: sm.ok, fail: sm.fail, skipped: sm.skipped, notrun: sm.notrun, total: sm.total });
                // Конец полного прогона — это событие, которого ждут: 03.12 оркестратор написал «ждём прогона» в 11:04,
                // прогон кончился в 11:11, и до 13:48 никто не двинулся. Будим автопоезд и кладём сводку в копилку.
                try { if (base.onDone) base.onDone(run, sm); } catch (e) { logEvent("fullrun.wake.error", { id: run.id, error: String((e && e.message) || e).slice(0, 160) }); }
            }
            mergeTimes(st.times, run, jobs);
            persist();
        }
        finally {
            ticking = false;
        }
    }
    const timer = tickMs ? setInterval(() => { tick().catch(() => { }); }, tickMs) : null;
    if (timer && timer.unref)
        timer.unref();

    const last = () => st.runs[st.runs.length - 1] || null;
    return {
        start: exclusive(start),
        pause: exclusive(pause),
        resume: exclusive(resume),
        cancel: exclusive(cancel),
        forget: exclusive(forget),
        tick,
        fullRunOn: () => false, // части идут обычными прогонами через места машин — слоты не ждут конца полного прогона
        fullRunLeft: () => {
            const run = active();
            return run ? summarize(run, byId()).running : 0;
        },
        summary: () => summarize(last(), byId()),
        pub: () => {
            const b = base.pub ? base.pub() : {};
            return {
                ...b,
                pauseSupported: true,
                configured: !!(cfg && task),
                run: runView(last(), byId(), { label }),
                history: st.runs.slice(-KEEP).reverse().map((r) => summarize(r, byId())),
                prep: prepView(),
                // сколько частей знают свой замер: по нему порядок «долгие вперёд» — видно в ответе /api/shard
                timesKnown: Object.keys(st.times).length,
            };
        },
        log: async (f) => {
            const id = String(f || "");
            if (!JOB_ID_RE.test(id))
                return null;
            try {
                return fs.readFileSync(logPath(id), "utf8").slice(-200000);
            }
            catch {
                return null;
            }
        },
        clean: async () => ({ ok: false, error: "уборка не нужна: папки прогонов на машинах — общие с проверками слотов" }),
        check: async () => ({ ok: true, configured: !!(cfg && task) }),
        stop: () => { if (timer) clearInterval(timer); },
    };
}
