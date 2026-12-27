import { engineerBusy } from "./orch-exception.mjs"
import {priority} from "./efficiency.mjs";
import { proofState } from "./evidence.mjs";
import { stampCheck } from "./check-replay.mjs";
import { childEnv, prepHelperEnv } from "../runtimes/child-env.mjs";
import { createHash } from "node:crypto";
import { fenced } from "./sandbox.mjs";
import { protectedPaths, filesOf, privateFile } from "./audit-tree.mjs";
import { protect } from "./audit-tree.mjs";
import { factory, diskGate, safeLines, scrub, mask } from "../factory.mjs";
import { reviewDocs } from "./review-docs.mjs";
// runner.mjs — очередь и запуск прогонов: дорожки и их пределы, выбор места (эта машина или удалённая через модуль
// машин), службы этой машины перед прогоном (services.mjs), запуск шагов, разбор вывода, итог прогона, защита от дублей,
// возврат прерванных после перезапуска, журнал runs.jsonl.
//
// Дорожки. Служебные — ops (влив, выкат, git по кнопке), prep (подготовка папок слотов), review (ревьюер), commit
// (коммиты силами агентов) — со своими пределами. Дорожки задач проекта (`lane` задачи в конфиге) делят воркеры этой
// машины (PROJECT.machines.local.workers) и идут здесь, если машина их обслуживает (`lanes`, null — любые).
// Удалённые машины — модуль машин (shardApi()): когда он включён и в конфиге есть удалённые машины, задачи проекта
// получают место через него (slot-places.mjs: сначала удалённые, эта машина — последней). Как запускать задачу на
// удалённой машине, может сказать хук проекта remoteCmd (dispatcher.project.mjs) — его зовёт remoteCmdFor.
//
// Кто зовёт: autochain.mjs и http.mjs ставят прогоны (enqueue, enqueueChecked), boot.mjs при старте читает журнал
// (loadRuns) и возвращает прерванные (requeueInterrupted), страница получает прогоны через publicJob и queueView.
//
// Состояние: записи прогонов — jobs.mjs (jobList); очереди дорожек (queues) и счётчики идущих (running) — здесь;
// живые процессы шагов (procs: id прогона → процесс) — для отмены и снятия по времени. Файлы: журнал runs.jsonl
// (дописывается только изменившимися записями, уплотняется при чтении) и лог прогона logs/jNNN.log.
//
// Жизнь прогона: queued → (место и проверки удержания) → running → ok | fail | cancelled | skipped | interrupted.
// interrupted — прогон оборван не кодом (недоступна удалённая машина, перезапуск сервера): он возвращается в очередь сам.
// Инварианты: защита от дублей на входе (liveTwin, enqInflight); прогон слота не стартует, пока его агент пишет ответ
// (agentHold); тяжёлые служебные прогоны (поезд) идут по одному (conflicted); при подготовке к перезапуску (drainState)
// новые прогоны не стартуют, кроме дорожек ops и commit.
import { drainReason } from "./status-scope.mjs";
import { reviewCommand, reviewDisplay } from "./slot-history.mjs";
import { MAIN, PROJECT, WT, fwd } from "../slots.mjs";
import { canonInput, reviewRouteError, runGate } from "./loops.mjs";
import { killTree as killTreeW, lowerPriority, spawn } from "./spawner.mjs";
import { checkOnly, scheduleTechnical, technicalRetry, restoreReason, restoreViaChain } from "./recovery-rules.mjs";
import { classifyInfra, distGate, infraAdvice, preflight } from "./preflight.mjs";
import fs from "node:fs";
import { rewriteJsonl } from "./store.mjs";
import path from "node:path";
import { S } from "./state.mjs";
import { shardApi } from "./shard.mjs";
import { localServices, usesServices } from "./services.mjs";
import { inboxCards } from "./inbox.mjs";
import { addJob, jobList, keepLastJobs, nextSeq, withinRestoreWindow } from "./jobs.mjs";
import { afterAcceptance, acceptAsk, acceptAutoRun, archiveStandReminders, remCheck, remJobDone } from "./accept.mjs";
import { agents, agentSession, push, recordRelay, slotOf } from "./agents.mjs";
import { automaticHold, kickStalled, autoChain, autoTrain, autoTrainActive, autoTrainOffFor, manualChain, runTask } from "./autochain.mjs";
import { afterMergeDone, afterMergeRuns } from "./after-merge.mjs";
import { mergeEnabled } from "./auto-merge-rules.mjs";
import { SPLIT_LANE, coordinatorStep, envPrefix, planSplit, procsEnv, recordTimes, splitCfg } from "./split.mjs";
import { singleFailedCase } from "./case-retry.mjs";
import { readLog, ANSI, DATA, DRY, FINAL, HERE, KEEP_JOBS, RUNS, RUNS_JSONL, jobNum, logEvent, logPath, settings } from "./config.mjs";
import { infraFailure, infraRequeueDue } from "./host-health.mjs";
import { NEED_PKGS, drainState, orchFollow } from "./epics.mjs";
import { cleanStaging } from "./quarantine.mjs";
import { epicPaused } from "./epic-pause.mjs";
import { TREES, epicOfKey, isOrch, trainWaveOf, treeByKey } from "./trees.mjs";
import { repeatInfo } from "./check-scopes.mjs";
import { checks, DIST_TASKS, TASK_AREA, buildAvailable, buildStampOf, codeFp, setBuildStamp } from "./fingerprint.mjs";
import { ensurePackages, packageCheck, packageReadiness } from "./build-packages.mjs";
import { exists, git, waveOf, withGitPriority } from "./git.mjs";
import { markTrain, saveTrain, trainFinished, trainNow } from "./pipeline.mjs";
import {
    STAGING_BASELINE_RUNS,
    SUITE_FAM,
    autoRetry,
    failingSpecs,
    fileSnap,
    foreignRedBaseline,
    jobCovers,
    onlyStagingRed,
    realFail,
    recordSpecs,
    regexCovers,
    sbase,
    stagingRedCard,
    stagingRedClear,
} from "./regress.mjs";
import { afterBuild, queueResult, resultCard, retryDeferredResults } from "./relay.mjs";
import { parseReview, reviewFastDeath, reviewFastRetryDue, reviewToChat } from "./review.mjs";
import { importReviewFindings } from "./annot.mjs";
import { kick, markMergedNow, rebuildFresh, rebuildMerged, rebuildOne, snapNow, touchSnap } from "./snapshot.mjs";
import { bumpVer } from "./events.mjs";
import { PROJECT_HOOKS, TASKS, findBash as findBashW, launchOf, stepOfTask, timeLimitMin } from "./tasks.mjs";
import { naOfLog, naSummary } from "./na-rules.mjs";
/** Лог прогона для «неприменимо»: начало и хвост (признак печатают до длинного каталога). */
function naLogText(id) {
    try {
        const st = fs.statSync(logPath(id));
        const fd = fs.openSync(logPath(id), "r");
        try {
            const head = Buffer.alloc(Math.min(st.size, 64000));
            fs.readSync(fd, head, 0, head.length, 0);
            let tailBuf = Buffer.alloc(0);
            if (st.size > head.length) {
                tailBuf = Buffer.alloc(Math.min(st.size - head.length, 64000));
                fs.readSync(fd, tailBuf, 0, tailBuf.length, st.size - tailBuf.length);
            }
            return head.toString("utf8") + "\n" + tailBuf.toString("utf8");
        }
        finally {
            fs.closeSync(fd);
        }
    }
    catch {
        return "";
    }
}
import { areaRefusal, prepCap, reviewCap } from "./slot-rules.mjs";
import { availMem } from "./free-mem.mjs";
import { hangDue, hangLogLines, hangSummary, hungSpecs } from "./hang-rules.mjs";
import { phantomJob } from "./phantom-rules.mjs";
import { lineVerdict, parseTaskLog, specAware, specInput } from "./parsers.mjs";
import { standLine, standStepStart } from "./deploy-stages.mjs";

const kickTrainLate = (key) => autoChain(key, "после влива в staging: следующий вагон").catch((e) => console.error("поезд после влива:", e.message));

/**
 * Прочитать журнал прогонов: последняя запись по id побеждает (журнал дописывается при каждом изменении прогона).
 * Записей в файле больше чем вдвое против прогонов — переписать файл уплотнённым, чтобы он не рос без предела.
 * Журнала ещё нет — прочитать прежние файлы runs-all.json и runs.json.
 */
export function loadRuns() {
    const byId = new Map(), take = (j) => {
        if (j && typeof j.id === "string")
            byId.set(j.id, j);
    };
    let lines = 0;
    if (fs.existsSync(RUNS_JSONL)) {
        for (const l of fs.readFileSync(RUNS_JSONL, "utf8").split("\n")) {
            if (!l.trim())
                continue;
            lines++;
            try {
                take(JSON.parse(l));
            }
            catch { }
        }
    }
    else {
        for (const f of [path.join(DATA, "runs-all.json"), RUNS]) {
            try {
                for (const j of JSON.parse(fs.readFileSync(f, "utf8")))
                    take(j);
            }
            catch { }
        }
        lines = byId.size * 3;
    }
    const all = [...byId.values()].sort((a, b) => jobNum(a) - jobNum(b));
    if (!DRY && lines > byId.size * 2 + 200 && all.length) {
        try {
            rewriteJsonl(RUNS_JSONL, factory("redact") ? scrub(all) : all);
            console.log("журнал прогонов уплотнён:", all.length, "записей");
        }
        catch (e) {
            console.error("журнал прогонов:", e.message);
        }
    }
    return all;
}

// id прогона → последняя записанная в журнал строка: в журнал уходят только изменившиеся записи.
export const runsSeen = new Map();
export const procs = new Map();

// ───────────────────────────── дорожки ─────────────────────────────

/** Служебные дорожки диспетчерской и их пределы. */
// split — родители деления задачи по машинам (split.mjs): места не занимают, только ждут свои части.
export const LANE_MAX = { ops: 1, prep: 1, review: 2, commit: 4, accept: 2, [SPLIT_LANE]: 16 };
/** Предел дорожки: у подготовки и ревью он зависит от свободной памяти (см. slot-rules.mjs). */
export const laneCap = (lane, freeGB) => (lane === "prep" ? prepCap(freeGB) : lane === "review" ? reviewCap(freeGB) : null);
import { launchLimits } from "./launch-limits.mjs";
const LOCAL = PROJECT.machines.local;
const limits = launchLimits(PROJECT.machines, { freeGB: () => availMem() / 2 ** 30 });
const budgetMachines = Object.keys(PROJECT.machines);
// Для строгого слота только доверенный адаптер установки. Обычная удалённая команда сюда не попадает.
export function isolatedRunner(j,machine,hook=PROJECT_HOOKS.remoteSandbox) {
    if (!machine || machine==="local" || j.remoteCmd || j.splitParent || j.pipeline || j.runDir || !hook) return null;
    const run=hook({machine,task:j.task,input:j.input || ""});
    return typeof run==="function" ? run : null;
}
// Изолированные машины получают только снимок слота через адаптер проекта.
// Обычная доставка через git (в том числе после влива) для них недоступна.
export function standardMachines(pool, machines, available) {
    return pool.filter(mk => !machines[mk]?.sandboxOnly && available(mk));
}
function allowedMachines(j) {
    if (factory("sandbox") && treeByKey(j.tree)?.kind === "slot") {
        return budgetMachines.filter(mk=>(!j.only?.length || j.only.includes(mk)) &&
            (mk==="local" ? !limits.wait(j.lane) : factory("proof") && isolatedRunner(j,mk)) && limits.available(mk,j.lane)>0);
    }
    const only = Array.isArray(j.only) && j.only.length ? j.only : null;
    const pool = only || budgetMachines;
    const allowed = standardMachines(pool, PROJECT.machines, mk => limits.available(mk, j.lane) > 0);
    return allowed.length === pool.length ? only : allowed;
}
function resourceWait(j) {
    if (DRAIN_PASS.has(j.lane)) return "";
    const lane = j.splitParent ? TASKS[j.task]?.lane : j.lane;
    const isolatedRemote = !j.splitParent && remoteEligible(j) && factory("sandbox") && factory("proof") &&
        treeByKey(j.tree)?.kind === "slot" && !j.remoteCmd && !j.pipeline && !j.runDir &&
        (!j.targetMachine || j.targetMachine!=="local") && allowedMachines(j)?.some(mk=>mk!=="local");
    const reason = limits.wait(lane, { isolatedRemote });
    if (reason) return reason;
    if (j.splitParent) return "";
    if (!remoteEligible(j)) return limits.available("local", lane) ? "" : "жду свободные процессы";
    return allowedMachines(j)?.length === 0 ? "жду свободные процессы" : "";
}
/** Дорожки задач проекта. */
export const PROJECT_LANES = [...new Set(Object.values(TASKS).map((t) => t.lane))];
export const isProjectLane = (lane) => !(lane in LANE_MAX);
export const queues = Object.fromEntries([...Object.keys(LANE_MAX), ...PROJECT_LANES].map((l) => [l, []]));
export const running = Object.fromEntries(Object.keys(queues).map((l) => [l, 0]));
/** Очередь дорожки; дорожку, которой не было при запуске (служебная задача другого модуля), заводит на лету. */
const laneQ = (lane) => {
    if (!queues[lane]) {
        queues[lane] = [];
        running[lane] = running[lane] || 0;
    }
    return queues[lane];
};
/** Эта машина обслуживает дорожку задачи проекта. */
export const localServes = (lane) => !LOCAL.lanes || LOCAL.lanes.includes(lane);
/** Занято воркеров этой машины задачами проекта. */
const localBusy = () => Object.entries(running).filter(([l]) => isProjectLane(l)).reduce((n, [, v]) => n + v, 0);
export const laneMax = (lane) => laneCap(lane, availMem() / 2 ** 30) ?? LANE_MAX[lane] ?? LOCAL.workers;
const laneFree = (lane) => (isProjectLane(lane) ? localServes(lane) && localBusy() < LOCAL.workers : running[lane] < laneMax(lane));

// Пакеты пишутся строго по порядку. Асинхронная дозапись старого состояния
// могла завершиться после срочной и при старте затереть ожидающий отчёт.
export function flushRuns() {
    if (DRY) return;
    const changed = new Map();
    for (const j of jobList()) {
        const line = JSON.stringify(factory("redact") ? scrub(j) : j);
        if (runsSeen.get(j.id) !== line) changed.set(j.id,line);
    }
    if (changed.size) {
        try {
            fs.appendFileSync(RUNS_JSONL, [...changed.values()].join("\n") + "\n");
        } catch (e) {
            // До успешной записи держим старую отметку и не вырезаем прогоны.
            console.error("журнал прогонов:", e.message);
            clearTimeout(S.saveTimer);
            S.saveTimer = setTimeout(flushRuns,5000).unref();
            return;
        }
        for (const [id,line] of changed) runsSeen.set(id,line);
    }
    keepLastJobs(KEEP_JOBS,inboxCards(),runsSeen);
}

// Отметить изменение прогонов: страница узнаёт сразу (версия «jobs»), запись в журнал — пачкой через 200 мс.
export const save = () => {
    bumpVer("jobs");
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(flushRuns, 200);
};

export const findBash = () => findBashW();
export const killTree = (child) => killTreeW(child);
/** Остановить все процессы задания: основной и параллельные голоса ревью (`<id>:B` и другие). */
export const killJobProcs = (id) => {
    for (const [k, c] of [...procs]) {
        if (k !== id && !String(k).startsWith(id + ":"))
            continue;
        procs.delete(k);
        killTree(c);
    }
};

/** Запуск шага: строка — в оболочку; команда с аргументами — без оболочки (на Windows пускатель .cmd — через bash, tasks.mjs launchOf). */
export async function spawnStep(job, step, write, candidate = null) {
    let run = spawn;
    if (factory("sandbox") && (candidate || (TASKS[job.task] || job.task === "build") && treeByKey(job.tree)?.kind === "slot")) {
        try {
            const cwd = candidate?.cwd || treeByKey(job.tree).path;
            const relative = path.relative(fs.realpathSync(cwd),fs.realpathSync(step.cwd));
            if (relative.startsWith("..") || path.isAbsolute(relative)) throw Error("Шаг выходит за пределы слота");
            const hidden = candidate?.hidden || await protectedPaths(cwd);
            run = fenced(spawn,{cwd,key:candidate?.key || job.tree,hidden,data:DATA,task:candidate?.task || job.task,candidate},logEvent);
        } catch (e) { write(e.message+"\n"); return 127; }
    }
    return new Promise((resolve) => {
        const script = typeof step.args?.[0] === "string" ? path.resolve(step.args[0]) : "";
        const isPrepHelper = job.task === "slot-up" && job.lane === "prep" && !step.text && step.cmd === process.execPath &&
            ["slot-up.mjs", "slot-workspaces.mjs"].some(name => script === path.resolve(HERE, "..", name));
        const transport = job.lane === "ops" && !step.text && step.cmd === "git" && ["fetch", "push", "pull"].includes(step.args?.[0]);
        const extra = { FORCE_COLOR: "0", ...step.env };
        const env = isPrepHelper
            ? prepHelperEnv({ extra: { ...extra, DISPATCHER_PROJECT: PROJECT.file, DISPATCHER_MAIN: MAIN, DISPATCHER_WT: WT, DASH_DATA: DATA } })
            : childEnv(transport ? "transport" : "job", { extra });
        const opts = { cwd: step.cwd, windowsHide: true, env };
        let child;
        try {
            if (step.text)
                child = run === spawn ? spawn(step.text, { ...opts, shell: true }) : run("/bin/sh",["-c",step.text],opts);
            else {
                const l = launchOf(step);
                child = run(l.file, l.args, { ...opts, shell: false });
            }
        }
        catch (e) {
            write(`✗ не удалось запустить: ${e.message}\n`);
            resolve(127);
            return;
        }
        // прогоны тестов и сборок не должны отнимать процессор у сервера и агентов
        lowerPriority(child);
        procs.set(job.id, child);
        child.stdout.on("data", (d) => write(String(d)));
        child.stderr.on("data", (d) => write(String(d)));
        child.on("error", (e) => {
            write(`✗ не удалось запустить: ${e.message}\n`);
            resolve(127);
        });
        child.on("close", (code) => {
            procs.delete(job.id);
            // процесс снят сигналом (отмена, предел времени) — код 130, как у оболочки после Ctrl+C
            resolve(code === null ? 130 : code);
        });
    });
}

// ───────────────────────────── прогресс ─────────────────────────────
// Этапы подготовки слота (slot-up), шаги «[i/N]» служебных скриптов, сьюты задач с именами спек.

import { slotProgress, slotLine, finishSlot } from "./slot-progress.mjs";
function preparation(job) {
    const rec = slotOf(job.tree) || {};
    return slotProgress(PROJECT.slotPrepare, {
        build: PROJECT.areas[rec.area]?.build, readOnly: rec.readOnly, hook: !!PROJECT_HOOKS.slotPrepare, workspace: job.steps?.length > 1,
    });
}
export const progKind = (task) => (task === "slot-up" ? "slotup" : task === "deploy-staging" || task === "release" ? "marks" : specAware(task) ? "suites" : null);
export const progBuf = new Map();
export const SPEC_SKIP = new Set(["node_modules", "dist", ".git", ".nuxt", ".output", ".next", "build", "coverage", "playwright-report", "test-results", ".turbo", "__pycache__", ".venv"]);
const SPEC_FILE = /\.(spec|test)\.[cm]?[jt]sx?$|_test\.go$|(^|\/)test_[^/]*\.py$|_test\.py$/;

export function listSpecs(dir, out = [], depth = 0) {
    let es;
    try {
        es = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const e of es) {
        if (SPEC_SKIP.has(e.name))
            continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
            if (depth < 14)
                listSpecs(p, out, depth + 1);
        }
        else if (SPEC_FILE.test(e.name))
            out.push(p.replace(/\\/g, "/"));
    }
    return out;
}

/** Сколько спек, примерно, пройдёт прогон: спеки папки задачи, отобранные вводом (регулярка или имена). */
export function suiteTotal(job, p) {
    const task = TASKS[job.task];
    if (!task || !specAware(job.task))
        return null;
    const files = listSpecs(task.sub ? path.join(p, task.sub) : p);
    if (!job.input)
        return files.length || null;
    const names = suiteExpected(job);
    if (names.length)
        return names.length;
    let re;
    try {
        re = new RegExp(job.input, "i");
    }
    catch {
        return null;
    }
    return files.filter((f) => re.test(f)).length || null;
}

/** Прогресс по мере вывода: незаконченная строка куска ждёт следующего куска в progBuf. */
export function progFeed(job, chunk) {
    const lines = ((progBuf.get(job.id) || "") + chunk).split("\n");
    progBuf.set(job.id, lines.pop());
    for (const raw of lines) {
        const l = raw.replace(ANSI, "").trim();
        if (job.prog.kind === "slotup") {
            slotLine(job.prog, l);
            continue;
        }
        if (job.prog.kind === "marks") {
            if (job.stagesDef)
                standLine(job, l);
            const mm = /^\[(\d+)(?:\.\d+)?\/(\d+)\]\s*(.*)/.exec(l);
            if (mm) {
                job.prog.done = Math.max(job.prog.done, Number(mm[1]) - 1);
                job.prog.total = Number(mm[2]);
                job.prog.phase = mm[3].slice(0, 60);
            }
            continue;
        }
        if (lineVerdict(job.task, l))
            job.prog.done++;
    }
}

export const suiteBuf = new Map();
/** Итог спеки из строки поезда: поезд гоняет разные задачи — подходит разбор любой из них. */
const anyVerdict = (line) => {
    for (const id of Object.keys(SUITE_FAM)) {
        const v = lineVerdict(id, line);
        if (v)
            return v;
    }
    return null;
};

/** Итоги сьютов по мере вывода (а не перечитыванием большого лога на каждом опросе). */
export function suiteFeed(job, chunk) {
    let buf = (suiteBuf.get(job.id) || "") + chunk, i;
    while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(ANSI, "");
        buf = buf.slice(i + 1);
        const v = job.task === "train" ? anyVerdict(line) : lineVerdict(job.task, line);
        if (!v)
            continue;
        const b = sbase(v.spec);
        // красный итог спеки не перекрывается зелёным повтором той же спеки внутри прогона
        if (!job.suiteDone[b] || job.suiteDone[b] === "ok")
            job.suiteDone[b] = v.ok ? "ok" : "fail";
    }
    // хвост без перевода строки ограничен: вывод без переводов строк не раздует память
    suiteBuf.set(job.id, buf.slice(-4000));
}

/** Что прогон собирается пройти: имена спек из ввода, если ввод — список файлов спек. */
export function suiteExpected(job) {
    const si = specInput(job.task);
    if (!si || !job.input)
        return [];
    return si.names(job.input).filter((x) => SPEC_FILE.test(x));
}

/** Предел времени, минуты: служебные задачи — свои; задачи проекта — timeoutMin из конфига. */
export const TIME_LIMIT_MIN = { review: 25, train: 180, "slot-up": 40, merge: 10, "accept-run": 100 };
// Переменная окружения DASH_LIMIT_<ЗАДАЧА> перекрывает предел (тестам нужны короткие пределы).
const limitOf = (task) => Number(process.env["DASH_LIMIT_" + String(task).toUpperCase().replace(/-/g, "_")]) || TIME_LIMIT_MIN[task] || timeLimitMin(task) || 0;

// ───────────────────────────── где идут проверки ─────────────────────────────

const REMOTE_IDS = Object.keys(PROJECT.machines).filter((id) => id !== "local");
/** Модуль машин подключён и в конфиге есть удалённые машины. */
export function remoteOn() {
    if (!REMOTE_IDS.length)
        return false;
    try {
        return !!shardApi().on;
    }
    catch {
        return false;
    }
}
/** Задачи проекта, которые можно ставить на машины: { <id>: { kind: дорожка, heavy } }. */
export const REMOTE_TASKS = Object.fromEntries(Object.values(TASKS).map((t) => [t.id, { kind: t.lane, heavy: DIST_TASKS.has(t.id) || t.id === "build" }]));
// Шард приёмки — команда с окружением, её можно отдать машинам прогонов, хотя задачи в конфиге проекта нет.
REMOTE_TASKS["accept-shard"] = { kind: "main", heavy: false };
/** Тяжёлые служебные прогоны: идут по одному (conflicted). Поезд гоняет проверки состава. */
export const HEAVY = new Set(["train"]);
/**
 * Поезд при удалённых машинах стоит в дорожке задач проекта (pipeline.startTrainRun) и берёт место тем же порядком,
 * что задачи: какие шаги пойдут, решает место (stepsFor).
 */
const placedTrain = (j) => HEAVY.has(j.task) && PROJECT_LANES.includes(j.lane);
/** Прогон берёт место через модуль машин: задача проекта или поезд в дорожке задач. */
const PROJECT_LOCAL_PREFER = !!(((PROJECT || {}).machines || {}).local || {}).prefer;
const takesPlace = (j) => !j.splitParent && (!!REMOTE_TASKS[j.task] || placedTrain(j));
/** Прогон берёт место через модуль машин: машины включены, задача проекта (или поезд в её дорожке), у слота есть папка. */
export const remoteEligible = (j) => remoteOn() && takesPlace(j) && (j.tree === "orchestrator-staging" || !!(treeByKey(j.tree) || {}).path);
// Требования к месту: сколько прогон ждёт (правило мест со временем пускает его на эту машину) и тяжёлый ли он.
// only — закрепление прогона за машинами (полный прогон: окружное падение на удалённой повторяется на этой, fullRun.pin).
export const placeOpts = (j) => ({
    ageMs: Date.now() - (j.queuedAt || Date.now()), heavy: HEAVY.has(j.task) || !!(REMOTE_TASKS[j.task] || {}).heavy,
    only: allowedMachines(j), needs: [], spread: !!j.fullRun,
});
/** Прогон занял место удалённой машины (а не этой). */
const onRemote = (job) => !!(job.runOn && job.runOn !== "local");
/**
 * Шаги прогона на его месте: шаг с `on: "here"` идёт только на этой машине, с `on: "remote"` — только на удалённой,
 * без `on` — всегда (у поезда при машинах так описаны оба варианта проверок состава).
 */
export const stepsFor = (job) => {
    const where = onRemote(job) ? "remote" : "here";
    return (job.steps || []).filter((s) => !s.on || s.on === where);
};

// Кавычки sh: удалённая машина — всегда POSIX-оболочка, даже если сервер на Windows.
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
/** Команда для оболочки удалённой машины: хук проекта remoteCmd, иначе та же команда задачи (ввод в кавычках sh). */
export function remoteCmdFor(taskId, input, custom = "") {
    if (custom && String(custom).trim()) return String(custom).trim();
    const task = TASKS[taskId];
    if (!task)
        throw new Error("нет задачи «" + taskId + "»");
    if (PROJECT_HOOKS.remoteCmd) {
        const c = PROJECT_HOOKS.remoteCmd(taskId, input || "", task);
        if (typeof c === "string" && c.trim())
            return c;
    }
    const st = stepOfTask(task, ".", input || "");
    if (!st.text && !st.cmd)
        throw new Error("«" + task.label + "»: нет команды для удалённой машины");
    const cmd = st.text ? st.text : [st.cmd, ...st.args].map(q).join(" ");
    return task.sub ? `cd ${q(task.sub)} && ${cmd}` : cmd;
}

const fullRunNote = () => {
    try {
        const a = shardApi();
        if (!a.fullRunOn || !a.fullRunOn())
            return "";
        const n = a.fullRunLeft ? a.fullRunLeft() : 0;
        return "машины заняты полным прогоном staging" + (n ? " (частей осталось " + n + ")" : "") + " — проверки слотов идут после него; ";
    }
    catch {
        return "";
    }
};

/** Почему прогон ждёт места (строка для карточки); пусто — ждёт только свободного воркера. */
export const serverWait = (j) => {
    if (remoteEligible(j) && j.targetMachine)
        return "ждёт место на выбранной машине " + j.targetMachine;
    if (remoteEligible(j) && localServes(j.lane) && !REMOTE_IDS.some(k => !PROJECT.machines[k].lanes || PROJECT.machines[k].lanes.includes(j.lane)))
        return "ждёт свободного места или окончания паузы между запусками: дорожка «" + j.lane + "» доступна только на этой машине";
    if (remoteEligible(j))
        return !shardApi().slotAnyOnline()
            ? (fullRunNote() || "удалённые машины не на связи: жду их; ") +
                  "эта машина возьмёт проверку после ожидания, если на ней свободно"
            : PROJECT_LOCAL_PREFER
              ? "ждёт свободное место: эта машина → удалённые (по свободной памяти и ЦП)"
              : "ждёт место: удалённые машины → эта (после ожидания и при свободной памяти)";
    if (isProjectLane(j.lane) && !localServes(j.lane))
        return "дорожку «" + j.lane + "» эта машина не обслуживает (machines.local.lanes) — нужна удалённая машина";
    return "";
};

/** Тяжёлый служебный прогон ждёт, пока идёт другой такой же: два поезда сразу перегрузили бы машину. */
export const conflicted = (j) => HEAVY.has(j.task) && jobList().some((x) => x !== j && x.picked && HEAVY.has(x.task) && !FINAL.includes(x.status));

// Прогон слота не стартует, пока агент этого слота пишет ответ или ему в пути указание: иначе он идёт на коде, который
// сейчас поменяется. Держится только этот слот; «всё равно» (force) снимает.
export const HOLD_FREE = new Set(["slot-up"]);
export function agentHold(j) {
    if (j.requiresBuild && jobList().some(x => x.id === j.requiresBuild && !FINAL.includes(x.status)))
        return "ждёт сборку " + j.requiresBuild;
    // Сборка заменяет файлы dist. Даже принудительная проверка не должна читать их в этот момент.
    if (packageCheck(j.task) && jobList().some(x => x !== j && x.tree === j.tree && !x.splitParent && x.picked && !FINAL.includes(x.status) &&
        (x.task === "build" || j.task === "build" && packageCheck(x.task)))) return "ждёт завершения сборки или проверки этого слота";
    if (j.force || HOLD_FREE.has(j.task) || /^orchestrator/.test(j.tree))
        return "";
    const a = agents.get(j.tree), tag = (treeByKey(j.tree) || {}).tag || j.tree;
    if (a && !a.dead && a.busy && !a.pinging)
        return "ждёт, пока агент " + tag + " допишет ответ: он может менять код";
    if (settings.autoTrain && inboxCards().some((x) => x.kind === "relay" && x.to === j.tree && !x.note && !x.stale && !x.parked && Date.now() - x.at < 600e3))
        return "ждёт, пока агенту " + tag + " дойдёт указание оркестратора";
    return "";
}

/**
 * Прогон можно брать из очереди: проверка кнопки конвейера (gate pending) закончилась и агент слота не держит код.
 * Заодно пишет причину ожидания в карточку.
 */
export const holdOk = (j) => {
    // 04.12: эпик на паузе — ни один его прогон не начинается (тесты, сборки, гарды, вливы, коммиты, спеки).
    // Прогон остаётся в очереди с причиной; сторож паузы (epic-freeze.mjs) снимает его совсем.
    const pe = jobEpic(j);
    if (pe && epicPaused(pe)) {
        j.waitReason = "эпик на паузе";
        return false;
    }
    if (j.gate === "pending") {
        j.waitReason = "проверяю условия перед запуском…";
        return false;
    }
    const h = agentHold(j) || resourceWait(j);
    j.waitReason = h;
    return !h;
};

/** Пересчитать причины ожидания всех очередей и запустить всё, что можно. */
export const pumpAll = () => {
    for (const l of Object.keys(queues)) {
        for (const j of queues[l])
            j.waitReason = agentHold(j) || resourceWait(j) || serverWait(j);
        pump(l);
    }
};

/** Очередь проверок по машинам для страницы: идут и ждут, на какой машине. Только чтение. */
export function queueView() {
    const rows = [];
    for (const j of jobList()) {
        if (!["running", "queued", "waiting"].includes(j.status) || !takesPlace(j))
            continue;
        const t = treeByKey(j.tree), run = j.status === "running";
        let mLabel = "";
        if (run && j.runOn)
            try {
                mLabel = j.runOn === "local" ? LOCAL.label : shardApi().machineLabel(j.runOn);
            }
            catch {
                mLabel = j.runOn;
            }
        rows.push({
            id: j.id,
            tag: t ? t.tag : j.tree === "orchestrator-staging" ? "staging" : String(j.tree).slice(0, 12),
            label: String(j.label || j.task)
                .replace(/ · [^·]+$/, "")
                .slice(0, 70),
            input: j.input ? String(j.input).slice(0, 50) : "",
            status: run ? "running" : "queued",
            machine: run ? j.runOn || "local" : null,
            mLabel,
            at: run ? j.startedAt : j.queuedAt,
            wait: run ? "" : String(drainWait(j) || j.waitReason || "").slice(0, 140),
        });
    }
    return rows.sort((a, b) => (a.status === b.status ? (a.at || 0) - (b.at || 0) : a.status === "running" ? -1 : 1)).slice(0, 60);
}

// Дорожки, которые идут и при подготовке к перезапуску: влив, выкат и коммит, начатые владельцем, не должны зависнуть.
export const DRAIN_PASS = new Set(["ops", "commit"]);
const laneHeld = (lane, drain) => drain && (drain.standby || !DRAIN_PASS.has(lane));
export function drainWait(j, drain = drainState()) {
    return ["queued", "waiting"].includes(j.status) && laneHeld(j.lane, drain) ? drainReason(drain) : "";
}

/** Места через модуль машин: короткие прогоны (меньше спек во вводе) — раньше; поезд — после всех. */
export function pumpRemote() {
    if (DRY || drainState() || !remoteOn())
        return;
    // Короткие прогоны раньше длинных: место освобождается быстрее, очередь у слотов движется.
    const now = Date.now();
    const cost = (j) => factory("economy") ? priority(j,now) : (j.task === "train" ? 5000 : 1000 + String(j.input || "").split(/[,|]/).length * 50);
    for (;;) {
        let pick = null;
        for (const lane of PROJECT_LANES)
            laneQ(lane).forEach((j, k) => {
                if (remoteEligible(j) && shardApi().slotFree(lane, placeOpts(j)) && holdOk(j) && !conflicted(j) && (!pick || cost(j) < cost(pick.j)))
                    pick = { lane, k, j };
            });
        if (!pick)
            return;
        // picked — прогон взят из очереди: более широкий новый прогон уже не снимет его как покрытого (enqueueRun)
        const next = queues[pick.lane].splice(pick.k, 1)[0];
        next.picked = true;
        // Место было свободно при выборе, но бронь не удалась (его занял другой прогон между вызовами) — вернуть на то же место
        // в очереди и ждать следующего освобождения.
        if (shardApi().slotReserve(next.id, pick.lane, placeOpts(next)) < 0) {
            queues[pick.lane].splice(pick.k, 0, next);
            next.picked = false;
            return;
        }
        const assigned = shardApi().slotMachineOf(next.id);
        if (next.targetMachine && assigned !== next.targetMachine) {
            shardApi().slotRelease(next.id);
            next.picked = false;
            queues[pick.lane].splice(pick.k, 0, next);
            return;
        }
        next.runOn = assigned || REMOTE_IDS[0];
        const ml = next.runOn === "local" ? LOCAL.label : shardApi().machineLabel(next.runOn);
        next.label = next.label.replace(/ · [^·]+$/, "") + " · " + ml;
        runPicked(next).finally(() => {
            shardApi().slotRelease(next.id);
            pumpAll();
        });
    }
}

/**
 * Прогон, взятый из очереди. Сбой самой диспетчерской внутри прогона — красный прогон с причиной, а не необработанный
 * отказ (он остановил бы сервер); бронь места и счётчик дорожки снимает .finally того, кто взял прогон.
 */
async function runPicked(job) {
    try {
        const backlog = laneQ(job.lane).length > 0 || laneQ(SPLIT_LANE).some(j => TASKS[j.task]?.lane === job.lane);
        const env = limits.reserve(job, backlog);
        if (env) job.workerEnv = env;
        else delete job.workerEnv;
        await runJob(job);
    } catch (e) {
        console.error("прогон " + job.id + ":", e && e.stack ? e.stack : e);
        if (!FINAL.includes(job.status)) {
            job.status = "fail";
            job.endedAt = Date.now();
            job.summary = "сбой диспетчерской во время прогона: " + (e && e.message ? e.message : String(e));
            logEvent("job.end", { id: job.id, tree: job.tree, task: job.task, status: "fail", crashed: true, summary: job.summary.slice(0, 300) });
            save();
        }
    } finally {
        limits.release(job.id);
    }
}

/**
 * Запустить из очереди дорожки всё, что помещается в её предел. Задачи проекта сначала пробуют удалённые машины
 * (pumpRemote), сюда — те, что идут на этой машине.
 */
export function pump(lane) {
    if (DRY || laneHeld(lane, drainState()))
        return;
    pumpRemote();
    const qq = laneQ(lane);
    while (qq.length && laneFree(lane)) {
        const i = qq.findIndex((j) => (!j.targetMachine || j.targetMachine === "local") && !remoteEligible(j) && holdOk(j) && !conflicted(j));
        if (i < 0)
            return;
        const next = qq.splice(i, 1)[0];
        next.picked = true;
        running[lane]++;
        runPicked(next).finally(() => {
            running[lane]--;
            // дорожки задач проекта делят воркеры этой машины: освободился воркер — шанс у всех дорожек
            if (isProjectLane(lane))
                for (const l of PROJECT_LANES)
                    if (l !== lane)
                        pump(l);
            pump(lane);
        });
    }
}

function scheduleCheckRetry(job) {
    if (!autoTrainActive(job.tree) ||
        !scheduleTechnical(job, PROJECT.stations, treeByKey(job.tree), trainWaveOf(job.tree))) return false;
    logEvent("job.retry.scheduled", { tree: job.tree, id: job.id, why: job.envFail });
    save();
    return true;
}

// Дешёвый отказ до старта команды тоже должен иметь конечный результат.
// Не будим автора кода из-за диска или отсутствующего инструмента.
async function preflightFailed(job) {
    const tree = treeByKey(job.tree);
    if (tree?.kind === "slot" && job.auto && checkOnly(job, PROJECT.stations)) {
        job.preflightStop = true;
        if (!job.fpStart) job.fpStart = await codeFp(tree.path, true).catch(() => null);
        job.fpEnd = job.fpStart;
        job.factoryWave ||= (trainWaveOf(job.tree) || waveOf(tree.plannedBranch || "")).toUpperCase();
        if (job.fpStart && !scheduleCheckRetry(job)) queueResult(job);
        touchSnap(job.tree);
        kick();
        if (job.resultPending || job.retryAt) flushRuns();
    }
    save();
}

// ───────────────────────────── прогон ─────────────────────────────

/**
 * Выполнить прогон, взятый из очереди: службы → шаги (или одна команда на удалённой машине) → итог, сводка, журнал
 * и последствия (снимок, автопоезд, ревью, поезд, сверка со staging). Отпечаток кода до и после — чтобы итог относился
 * к определённому коду: страница и автопоезд отличают «зелёный на нынешнем коде» от «зелёный на прежнем».
 */
export async function runJob(job) {
    // 04.12: прогон мог быть взят из очереди за мгновение до паузы — на паузе он не выполняется, а снимается.
    const pauseEpic = jobEpic(job);
    if (pauseEpic && epicPaused(pauseEpic)) {
        job.status = "cancelled";
        job.endedAt = Date.now();
        job.summary = "снят: эпик на паузе";
        logEvent("job.cancel", { id: job.id, tree: job.tree, task: job.task, status: "cancelled", why: "эпик на паузе" });
        save();
        return;
    }
    if (job.cancelled) {
        job.status = "cancelled";
        job.endedAt = Date.now();
        save();
        return;
    }
    // место уже известно: шаги этого места (до таймеров и лога — сбой здесь ничего не оставляет висеть)
    let steps = stepsFor(job);
    // Преflight: в сломанном окружении дешёвый отказ лучше 100 секунд красного прогона, который потом
    // принимают за ошибку кода. Помечаем провал как инфраструктурный, станция скажет об этом прямо.
    if (!job.force && !job.runOn) {
        const pf = preflight({ task: job.task, steps });
        if (!pf.ok) {
            job.status = "fail";
            job.startedAt = job.endedAt = Date.now();
            job.envFail = pf.kind || "prepare";
            job.summary = "инфраструктура: " + pf.problems[0] + (infraAdvice(job.envFail) ? " — " + infraAdvice(job.envFail) : "");
            logEvent("job.preflight", { id: job.id, tree: job.tree, task: job.task, kind: job.envFail, problem: pf.problems[0] });
            return preflightFailed(job);
        }
    }
    try { diskGate(DATA); if (job.cwd) diskGate(job.cwd); }
    catch (e) {
        job.status = "fail";
        job.startedAt = job.endedAt = Date.now();
        job.envFail = "disk";
        job.summary = e.message;
        logEvent("factory.disk",{id:job.id,tree:job.tree,why:e.message});
        return preflightFailed(job);
    }
    job.status = "running";
    job.startedAt = Date.now();
    if (trainWaveOf(job.tree)) job.trizWave = trainWaveOf(job.tree);
    job.waitReason = "";
    save();
    kick();
    logEvent("job.start", { id: job.id, tree: job.tree, task: job.task, input: job.input || "", runOn: job.runOn || "local", by: job.by || "" });
    // у части полного прогона своя папка прогона на sha (full-run.mjs RUN_DIR): с неё и отпечаток, и снимок для удалённой машины
    const stgPath = job.runDir && exists(job.runDir) ? job.runDir : MAIN;
    const trJob = treeByKey(job.tree), trPath = trJob && exists(trJob.path) ? trJob.path : job.tree === "orchestrator-staging" ? stgPath : null;
    if (trJob?.kind === "slot" && job.auto && checkOnly(job,PROJECT.stations)) {
        // Привязка очереди нужна и при отключённой проверке полного снимка.
        job.resultWave = (job.trizWave || waveOf(trJob.plannedBranch || "")).toUpperCase();
        job.resultBranch = trJob.plannedBranch;
    }
    if (trPath) {
        job.fpStart = await codeFp(trPath, true);
        if (!DRY && factory("proof") && trJob?.kind === "slot" && (TASKS[job.task] || job.task === "build")) {
            try {
                await protect(DATA,trPath,true);
                job.factoryWave = (trainWaveOf(job.tree) || waveOf(trJob.plannedBranch || "")).toUpperCase();
                const proof = await proofState(trPath,[job]);
                job.factoryStart = proof.content;
                if (job.task==="typecheck" && !PROJECT.machines.local?.procs) job.checkStampStart=stampCheck(job,trPath);
                if (Object.keys(proof.inputs).length) job.proofInputsStart = proof.inputs;
            } catch (e) {
                job.status = "fail";
                job.endedAt = Date.now();
                job.factoryError = mask(String(e.message)).slice(0,240);
                job.envFail = "snapshot";
                job.summary = "Нет исходного снимка — "+job.factoryError;
                logEvent("factory.protected",{key:job.tree,why:job.summary});
                return preflightFailed(job);
            }
        }
        if (TASKS[job.task]) job.repeatInfo = repeatInfo(job, jobList(), job.fpStart);
        if (DIST_TASKS.has(job.task)) {
            const bs = buildStampOf(job.tree,trPath) || {};
            job.buildFp = bs.fp || null;
            job.buildJob = bs.job || null;
        }
    }
    // Сборка (dist) не на этом коде — дешёвый отказ «собери» вместо восьми красных, которых нет в коде (BL-0224).
    if ((!job.force || job.requiresBuild) && (!job.runOn || (job.runOn==="local" && trJob?.kind==="slot")) && DIST_TASKS.has(job.task) && job.task !== "build") {
        const tSnap = (snapNow() || { trees: [] }).trees.find((x) => x.key === job.tree), bs = buildStampOf(job.tree,trPath) || {};
        const dg = distGate({ task: job.task, distTask: true, buildNeeded: !!(tSnap?.buildNeeded || job.requiresBuild), buildFp: bs.fp || "",
            fp: job.fpStart || "", carriedFp: bs.carried ? bs.fp || "" : "" });
        const failed = job.requiresBuild && (!job.fpStart || jobList().find(x => x.id === job.requiresBuild)?.status !== "ok");
        if (failed || !dg.ok) {
            job.status = "fail";
            job.endedAt = Date.now();
            job.envFail = "build";
            job.summary = failed ? "Не завершена сборка " + job.requiresBuild + ". Проверка не запускалась." : "инфраструктура: " + dg.why;
            logEvent("job.preflight", { id: job.id, tree: job.tree, task: job.task, kind: "build", problem: job.summary });
            return preflightFailed(job);
        }
    }
    {
        // сколько обычно идёт такой прогон: медиана последних зелёных (сначала этого слота) — по ней страница рисует шкалу
        const dur = (j) => j.endedAt - j.startedAt, done = jobList().filter((j) => j !== job && j.task === job.task && j.status === "ok" && j.startedAt && j.endedAt);
        const own = done.filter((j) => j.tree === job.tree), pool = (own.length ? own : done).slice(-5).map(dur).sort((a, b) => a - b);
        job.etaMs = pool.length ? pool[Math.floor(pool.length / 2)] : null;
    }
    const pk = progKind(job.task);
    if (pk) {
        let total = null;
        try {
            if (trPath && pk === "suites")
                total = suiteTotal(job, trPath);
        }
        catch { }
        const su = pk === "slotup", mk = pk === "marks";
        job.prog = su ? preparation(job) : {
            kind: pk, done: 0, total: mk ? 5 : total, approx: !mk, unit: mk ? "шаг" : "сьютов", phase: "",
        };
        // экран выката стенда: этапы из stagesDef запуска (пуш диспетчерской + этапы release.stand.stages)
        if (mk && Array.isArray(job.stagesDef)) {
            job.prog.stages = {};
            job.prog.at = {};
            job.prog.total = job.stagesDef.length;
        }
    }
    const out = fs.createWriteStream(logPath(job.id), { flags: "a" });
    let tail = "";
    const suites = !!SUITE_FAM[job.task] || job.task === "train";
    let seal = job.factoryStart ? createHash("sha256") : null, chars = 0;
    const emitLog = (s) => {
        if (s == null) return;
        out.write(s);
        if (seal) { seal.update(s); chars += s.length; }
        job.size = (job.size || 0) + Buffer.byteLength(s);
        tail = (tail + s).slice(-6000);
        job.lastOutAt = Date.now();
        liveTail.set(job.id, tail);
        if (job.prog)
            progFeed(job, s);
        if (suites)
            suiteFeed(job, s);
    };
    const write = factory("redact") ? safeLines(emitLog) : emitLog;
    if (suites) {
        job.suiteDone = {};
        job.suiteExp = suiteExpected(job);
        // прогон со списком спек знает, чего ждать: спеки без итога при долгой тишине — висящие
        if (job.suiteExp.length && !job.splitParent)
            job.hangList = job.suiteExp;
    }
    // Висящие спеки: прогон знает список спек, часть из них без итога, а вывод давно молчит — снять и назвать эти спеки
    // (иначе прогон простоял бы до общего предела времени, и причина была бы не видна).
    const markHung = (quietMin) => {
        if (job.hung || !job.hangList)
            return false;
        const miss = hungSpecs(job.hangList, job.suiteDone);
        if (!miss.length)
            return false;
        job.hung = { specs: miss, quietMin };
        job.cancelled = true;
        write("\n" + hangLogLines(miss, quietMin));
        logEvent("job.hung", { id: job.id, tree: job.tree, task: job.task, specs: miss, quietMin });
        if (job.runOn && job.runOn !== "local")
            shardApi().slotCancel(job.id, job.runOn).catch(() => { });
        try {
            killTree(procs.get(job.id));
        }
        catch { }
        return true;
    };
    const hangTimer = job.hangList ? setInterval(() => {
        if (hangDue({ listed: job.hangList, done: job.suiteDone, lastOutAt: job.lastOutAt }))
            markHung(Math.round((Date.now() - job.lastOutAt) / 60000));
    }, 30e3) : null;
    // away — прогон на месте удалённой машины; remoteRun — вся задача проекта идёт там одной командой (у поезда там идут
    // только проверки состава — его шагом `on: "remote"`)
    const away = onRemote(job), remoteRun = away && !!REMOTE_TASKS[job.task];
    // у родителя деления предела нет: части ждут мест в очереди, у каждой — свой предел
    const limMin = job.splitParent ? 0 : limitOf(job.task);
    const timerFor = minutes => minutes ? setTimeout(() => {
        if (markHung(Math.round((Date.now() - (job.lastOutAt || job.startedAt)) / 60000)))
            return;
        job.timedOut = minutes;
        job.cancelled = true;
        write("\n⏱ СНЯТ ПО ВРЕМЕНИ: прошло " + minutes + " мин — предел для «" + job.task + "». Процесс остановлен.\n");
        if (away)
            shardApi().slotCancel(job.id, job.runOn).catch(() => { });
        try {
            killTree(procs.get(job.id));
        }
        catch { }
    }, minutes * 60000) : null;
    let limTimer=timerFor(limMin);
    let code = 0, softFail = 0, si = 0;
    const localPackages = !DRY && !away && !job.splitParent && trPath && trJob?.kind === "slot" && !trJob.readOnly && !trJob.archived &&
        !job.runDir && packageCheck(job.task);
    if (localPackages && job.task !== "build") {
        try {
            const result = await ensurePackages({
                dir: trPath,
                cancelled: () => job.cancelled || job.timedOut || job.hung || epicPaused(trJob.epic),
                report: why => write("\nПодготовка пакетов до проверки — " + why + "\n"),
                run: step => {
                    write("\n$ " + step.show + "\n");
                    return spawnStep({...job,task:"build"}, step, write);
                },
            });
            if (result.built) {
                job.packagesBuilt = true;
                if (!job.fpStart || await codeFp(trPath,true) !== job.fpStart) throw Error("Код изменился при подготовке пакетов");
            }
        } catch (e) {
            job.envFail = "build";
            job.preflightStop = true;
            code = 1;
            write("\n✗ Подготовка пакетов — " + e.message + ". Проверка не запускалась.\n");
        }
    }
    // службы этой машины (machines.local.services) — перед прогоном, которому они нужны; удалённая машина поднимает свои сама
    const svcRun = !code && !away && !job.splitParent && usesServices(job, TASKS) ? { jobId: job.id, key: job.tree, cwd: trPath || MAIN } : null;
    if (svcRun) {
        code = await localServices().up(svcRun, write, (c) => procs.set(job.id, c));
        procs.delete(job.id);
        if (job.cancelled)
            code = 130;
        else if (code)
            write(`\n✗ службы этой машины не готовы (код ${code}) — команды прогона не запускались\n`);
    }
    // переменные прогона: части деления (DISPATCHER_SHARD…) и число процессов задачи, если на машине она одна
    const runEnv = { ...(job.env || {}), ...(job.splitParent ? {} : job.workerEnv || procsEnv(job) || {}) };
    if (Object.keys(runEnv).length && !job.splitParent)
        write("переменные прогона: " + Object.entries(runEnv).map(([k, v]) => k + "=" + v).join(" ") + "\n");
    if (!code && !job.packagesBuilt && !job.factoryStart && trPath && job.auto && !remoteRun && !away && steps.length === 1 && steps[0].cmd && !steps[0].requireBase &&
        TASKS[job.task]?.argv && !DIST_TASKS.has(job.task) && !job.runDir && !job.env && !job.stagesDef) {
        const parts = checks.plan(job, jobList());
        if (parts.length) {
            job.checks = Object.create(null);
            steps = [];
            for (const { name, hash, from } of parts) {
                job.checks[name] = { hash, from, ok: !!from };
                if (from) write("✓ " + name + " — входные файлы не менялись, результат " + from + "\n");
                else steps.push({ ...stepOfTask(TASKS[job.task], trPath, name), checkName: name, soft: true });
            }
            job.stepsTotal = steps.length;
        }
    }
    let probe=null;
    if (factory("sandbox") && trJob?.kind==="slot" && job.factoryStart && PROJECT_HOOKS.retryCase &&
        PROJECT.tasks[job.task]?.parser==="jest" && !job.runDir && steps?.length===1 && steps[0].cmd==="node") {
        try {
            probe=singleFailedCase(job,jobList(),parseTaskLog,readLog,PROJECT_HOOKS.retryCase);
            if (probe) {
                if (!remoteRun) steps=[{...steps[0],args:[probe.command,job.input,probe.encoded]}];
                write("Адресная проверка по "+probe.from+" перед подтверждением файла\n");
            }
        } catch { probe=null; }
    }
    const isolated = remoteRun && factory("sandbox") && trJob?.kind === "slot";
    const adapter = isolated && job.factoryStart && factory("proof") && isolatedRunner(job,job.runOn);
    if ((isolated || (remoteRun && PROJECT.machines[job.runOn]?.sandboxOnly)) && !adapter) {
        code = 1;
        write("Нет проверенного способа изолировать задачу на этой машине\n");
    } else if (remoteRun) {
        // прогон на удалённой машине: снимок кода слота → машина → проверка; вывод идёт в тот же лог и разбор
        job.step = 1;
        job.stepsTotal = 1;
        try {
            code = await shardApi().slotRun(
                {
                    jobId: job.id,
                    key: job.tree,
                    cwd: trPath,
                    cmd: isolated ? null : envPrefix(runEnv) + remoteCmdFor(job.task, job.input, job.remoteCmd),
                    isolated: isolated ? run => adapter({run,cwd:trPath,fp:job.factoryStart,input:job.input,write,filesOf,privateFile,probe}) : null,
                    cancelled: () => job.cancelled || job.timedOut,
                    lane: job.lane,
                    heavy: !!REMOTE_TASKS[job.task].heavy,
                },
                write,
                (c) => procs.set(job.id, c),
                job.runOn,
            );
        }
        catch (e) {
            write(`\n✗ ${e.message}\n`);
            code = 1;
        }
        procs.delete(job.id);
        if (job.cancelled && code === 0)
            code = 130;
    }
    for (const step of remoteRun || code ? [] : steps) {
        job.step = ++si;
        job.stepsTotal = steps.length;
        if (job.stagesDef && job.prog)
            standStepStart(job, si);
        if (job.cancelled) {
            code = 130;
            break;
        }
        write(`\n$ ${step.show}\n  (в ${fwd(step.cwd)})\n`);
        // Между постановкой и стартом в очереди другая ветка могла изменить staging.
        if (step.requireBase) {
            try {
                const branch = await git(step.cwd, ["branch", "--show-current"]);
                const base = await git(step.cwd, ["merge-base", "--is-ancestor", "staging", step.requireBase]);
                if (!branch.ok || branch.out !== "staging") throw Error("Основная папка сменила ветку. Откройте проверку влива заново.");
                if (!base.ok) {
                    // Сборке и проверкам состава нужен бюджет поезда. После них возвращаем короткий предел самого git merge.
                    const extended = job.task==="merge" && !process.env.DASH_LIMIT_MERGE;
                    if (extended) {
                        clearTimeout(limTimer);
                        limTimer=timerFor(limitOf("train"));
                    }
                    if (!await step.independentBase?.(job,write))
                        throw Error("Не удалось подтвердить совместимость со staging. Откройте проверку влива заново.");
                    if (extended) {
                        clearTimeout(limTimer);
                        limTimer=timerFor(limMin);
                    }
                }
            } catch (e) { write("\n✗ " + e.message + "\n"); code = 1; break; }
        }
        // Проверка копии может занять время. Сверяем доказательства непосредственно перед вливом.
        if (step.requireBase && factory("proof")) {
            try {
                if (!step.verifyProof) throw Error("Нет проверки доказательств для влива");
                const sha = await step.verifyProof();
                if (sha !== step.requireBase) throw Error("Доказательства не относятся к проверенному SHA");
                write("Проверены доказательства для "+sha+"\n");
            } catch (e) { write(e.message+"\n"); code = 1; break; }
        }
        if (step.verifyPin) {
            try { await step.verifyPin(job); }
            catch (e) { write("\n✗ " + e.message + "\n"); code = 1; break; }
        }
        if (step.requireBase && job.auto && job.slot &&
            (drainState() || epicPaused(epicOfKey(job.slot)) || !mergeEnabled(settings,job.slot))) {
            write("\nАвтовлив приостановлен. Ветки сохранены без изменений.\n");
            job.cancelled=true;
        }
        if (job.cancelled) { code = 130; break; }
        if (step.js) {
            try {
                await step.js(write, job);
            }
            catch (e) {
                write(`\n✗ ${e.message}\n`);
                code = 1;
                break;
            }
            continue;
        }
        code = await spawnStep(job, Object.keys(runEnv).length ? { ...step, env: { ...runEnv, ...(step.env || {}), ...job.workerEnv } } : step, write);
        if (code === 0 && !job.cancelled && step.afterSuccess) {
            try { await step.afterSuccess(write, job); }
            catch (e) { write("\n✗ " + e.message + "\n"); code = 1; break; }
        }
        if (step.checkName) Object.assign(job.checks[step.checkName], { finished: true, ok: code === 0 && !job.cancelled });
        if (code !== 0 && step.ignore && !job.cancelled) {
            write("\n(код " + code + " — для этого шага не важен)\n");
            code = 0;
            continue;
        }
        // мягкий шаг: красный не останавливает прогон, чтобы в одном логе были все падения (итог прогона — красный)
        if (code !== 0 && step.soft && !job.cancelled) {
            write(`\n✗ шаг красный (код ${code}), идём дальше: нужны все падения\n`);
            softFail = code;
            code = 0;
            continue;
        }
        // шаг с уборкой после падения (у влива — git merge --abort): рабочая папка возвращается к последнему коммиту
        if (code !== 0 && step.onFail && !job.cancelled) {
            write("\n$ " + step.onFail.show + "   (откат упавшего шага)\n");
            const c2 = await spawnStep(job, step.onFail, write);
            write(c2 === 0 ? "откат сделан: папка как до шага\n" : "✗ откат не прошёл (код " + c2 + ") — проверьте git status в " + fwd(step.onFail.cwd) + "\n");
        }
        if (code !== 0)
            break;
    }
    if (code === 0 && softFail)
        code = softFail;
    if (svcRun)
        await localServices().release(svcRun, write).catch((e) => write(`\n✗ остановка служб: ${e.message}\n`));
    if (limTimer)
        clearTimeout(limTimer);
    if (hangTimer)
        clearInterval(hangTimer);
    write(null);
    if (seal) {
        job.factoryLog = {chars,hash:seal.digest("hex")};
        seal = null;
    }
    job.endedAt = Date.now();
    job.code = code;
    // отпечаток конца — до статуса: иначе страница на миг увидит «зелёный» без отпечатка
    if (trPath)
        job.fpEnd = await codeFp(trPath, true);
    if (job.factoryStart) {
        try {
            await protect(DATA,trPath);
            // Один проход по снимку даёт входы всех проверок плана ещё до первого ревью.
            const checks = snapNow()?.trees.find(t => t.key === job.tree)?.proofChecks || [];
            const proof = await proofState(trPath,[job,...checks]);
            job.factoryEnd = proof.content;
            if (job.checkStampStart) job.checkStampEnd=stampCheck(job,trPath);
            if (Object.keys(proof.inputs).length) job.proofInputsEnd = proof.inputs;
        } catch (e) {
            job.factoryError = mask(String(e.message)).slice(0,240);
            job.envFail = "snapshot";
            logEvent("factory.protected",{key:job.tree,why:e.message});
            write("Ошибка проверки снимка — "+e.message+"\n");
            job.code = code = 1;
        }
    }
    if (trPath && job.task === "review") job.reviewDocsEnd = await reviewDocs(trPath);
    if (trPath && (suites || job.task === "build" || job.task === "review" || TASK_AREA[job.task]))
        job.snap = await fileSnap(trPath).catch(() => null);
    if (suites && code !== 0 && !job.train && !job.baseline) {
        const plans = snapNow()?.trees.find(t => t.key === job.tree)?.regress || [];
        job.affectedPlans = plans.map(({ task, input }) => ({ task, input }));
    }
    const packageIssue = !code && localPackages && job.task === "build" && (await packageReadiness({dir:trPath})).issues[0];
    job.status = job.timedOut || job.hung ? "fail" : job.cancelled ? "cancelled" : code === 0 ? "ok" : "fail";
    if (job.prog?.kind === "slotup") finishSlot(job.prog, job.status);
    // подключение к удалённой машине не состоялось — не красный код: прогон вернётся в очередь, когда она снова на связи
    if (job.status === "fail" && !job.preflightStop && !job.cancelled && !job.timedOut) {
        const f = infraFailure(tail, { runOn: remoteRun ? job.runOn : "", code });
        if (f) {
            job.status = "interrupted";
            job.infra = f.kind;
            job.infraWhy = f.label;
            job.infraLine = f.line;
            logEvent("job.infra", { id: job.id, tree: job.tree, task: job.task, kind: f.kind, line: f.line, try: job.infraTry || 0 });
        }
    }
    // фильтр не совпал ни с одной спекой: тестов по волне ещё нет — не поломка кода (skipped не просит починки)
    if (job.status === "fail" && !job.preflightStop && !["accept-shard", "accept-run"].includes(job.task) &&
        /0 matches|No tests found|No test files found|no tests ran|не совпал[аои]?\s+ни с одним/i.test(tail))
        job.status = "skipped";
    // задаче дали несуществующее имя (часть, пакет, набор) — «неприменимо»: тестов не было, код ни при чём (na-rules.mjs)
    if (job.status === "fail" && !job.preflightStop && !job.timedOut && !job.hung && TASKS[job.task] && TASKS[job.task].naLog) {
        // признак обычно в НАЧАЛЕ вывода (до каталога имён), а tail — последние 6000 знаков: читаем лог прогона
        const na = naOfLog(naLogText(job.id) || tail, TASKS[job.task]);
        if (na) {
            job.status = "skipped";
            job.na = na.line;
            job.naList = na.list;
        }
    }
    // отметка сборки — только если код за время сборки не менялся: иначе собран не тот код, что сейчас в папке
    const localBuild = trPath && job.task === "build" && (!job.runOn || job.runOn === "local") && job.status === "ok";
    const missingOutput = localBuild && (packageIssue || !buildAvailable(trPath));
    if (missingOutput) {
        job.status = "fail";
        job.envFail = "build";
    } else if (localBuild && job.fpStart && job.fpStart === job.fpEnd)
        setBuildStamp(job.tree, { fp: job.fpEnd, at: Date.now(), job: job.id });
    const lines = tail.replace(ANSI, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const totals = specAware(job.task) ? parseTaskLog(tail, job.task).totals : [];
    const key = totals.length ? totals : lines.filter((l) => /(Tests?:|Test Suites:|Test Files|passed|failed|FAIL|✗|OK —)/.test(l));
    job.summary = (key.length ? key.slice(-2) : lines.slice(-2)).join("  ·  ").slice(0, 260);
    if (missingOutput) job.summary = packageIssue || "Сборка завершилась без ожидаемых файлов. Проверьте buildReady и шаги сборки.";
    // Провал по инфраструктуре (ENOENT, dk_prepare, потолок памяти) — не красный код: помечаем, чтобы станция и
    // статистика отличали его от дефекта в правке.
    if (job.status === "fail" && !job.envFail && !job.infra) {
        const kind = classifyInfra(job.summary + "\n" + tail.slice(-4000));
        if (kind) {
            job.envFail = kind;
            job.summary = "инфраструктура (" + kind + "): " + job.summary + (infraAdvice(kind) ? " — " + infraAdvice(kind) : "");
        }
    }
    if (job.infra)
        job.summary = "удалённая машина недоступна: " + job.infraWhy + " — не поломка кода, прогон вернётся в очередь сам" + ((job.infraTry || 0) >= 3 ? " (повторов исчерпано)" : "");
    if (job.factoryError) job.summary = "Нет итогового снимка — "+job.factoryError;
    if (job.na)
        job.summary = naSummary({ line: job.na });
    if (job.timedOut)
        job.summary = "⏱ СНЯТ ПО ВРЕМЕНИ (предел " + job.timedOut + " мин): " + job.summary;
    if (job.hung)
        job.summary = hangSummary(job.hung.specs, job.hangList, job.hung.quietMin);
    if (!job.quarantine && job.baseline && job.status === "fail" && !failingSpecs(job.id).length) {
        const msg =
            "Сверка со staging (" +
            job.id +
            ") не дошла до тестов: " +
            (job.summary || "см. лог") +
            ". Пока она не пройдёт, чужое красное в слотах не опознаётся как красное staging; повторы такого красного на том же коде диспетчерская сама не ставит.";
        console.error("сверка со staging:", msg);
        for (const a of agents.values())
            if (isOrch(a.key) && !a.dead)
                push(a, { id: "bsf-" + a.rev, t: "status", text: msg, bad: true });
    }
    liveTail.delete(job.id);
    progBuf.delete(job.id);
    suiteBuf.delete(job.id);
    // Успех процесса ревьюера ещё ничего не говорит о его вердикте.
    if (job.task === "review") {
        try { parseReview(job); }
        catch (e) {
            job.status = job.cancelled ? "cancelled" : "fail";
            job.summary = "Не удалось разобрать отчёт ревьюера";
            console.error("разбор ревью:", e.message);
        }
    }
    // Отсекаем устаревшую проверку соседнего набора до записи итога.
    try {
        if (job.afterMerge) await afterMergeDone(job);
        if (job.task==="merge" && job.status==="ok") afterMergeRuns(job);
    } catch (e) {
        if (job.afterMerge) {
            job.status="interrupted";
            job.summary="Не удалось подтвердить состояние staging";
        }
        console.error("регресс staging:",e.message);
    }
    logEvent("job.end", {
        id: job.id,
        tree: job.tree,
        task: job.task,
        input: job.input || "",
        status: job.status,
        code,
        sec: Math.round((job.endedAt - job.startedAt) / 1000),
        runOn: job.runOn || "local",
        fpStart: job.fpStart || null,
        fpEnd: job.fpEnd || null,
        summary: (job.summary || "").slice(0, 160),
    });
    if (job.task === "review" && job.status === "ok" && job.review?.verdict === "ЗА" && autoTrainActive(job.tree))
        setTimeout(() => autoChain(job.tree, "ревью «ЗА»").catch((e) => console.error("автопоезд после ревью:", e.message)), 3000);
    if (job.task === "merge" && job.status === "ok") {
        const epic = job.slot && epicOfKey(job.slot);
        if (epic) setTimeout(() => kickStalled("пересмотр зависимостей после " + job.id, epic), 3000).unref();
        setTimeout(() => orchFollow("влив " + job.id).catch((e) => console.error("папка оркестратора:", e.message)), 1000);
        try {
            markMergedNow(job);
        }
        catch (e) {
            console.error("отметка влива:", e.message);
        }
        rebuildMerged(job).catch((e) => console.error("снимок после влива:", e.message));
        // после влива пересчитать все поезда: у влитого — следующий вагон, у зависимых вагонов других поездов — готова зависимость
        setTimeout(() => {
            for (const t of TREES.filter((x) => x.train))
                rebuildOne(t.key).then(() => kickTrainLate(t.key)).catch((e) => console.error("поезд после влива:", t.key, e.message));
        }, 3000);
    }
    // кнопка напоминания с кодом 0 закрывает карточку и все ждущие карточки той же команды (шаг прода — переезжает)
    if (job.reminder && job.status === "ok") {
        try {
            remJobDone(job);
        }
        catch (e) {
            console.error("напоминание:", e.message);
        }
    }
    if (job.task === "deploy-staging" && job.status === "ok")
        setTimeout(() => {
            archiveStandReminders();
            // Выкат меняет станцию «На стенде» у всех слотов, хотя их код не менялся. Без touchSnap снимок
            // переиспользует старые деревья, и T7 продолжает показывать «надо выкатывать» после выката.
            for (const t of TREES)
                touchSnap(t.key);
            rebuildFresh().then(() => acceptAsk(null)).then(() => acceptAutoRun()).catch((e) => console.error("приёмка: опрос и автозапуск после выката:", e.message));
            // проба «уже сделано?» у напоминаний — один раз на выкат, не по таймеру
            remCheck(null, { why: "после выката стенда " + job.id }).catch((e) => console.error("пробы напоминаний:", e.message));
        }, 5000);
    // Чек-лист новой волны пришёл после выката: автоприёмка (если включена) прогонит её сама, не дожидаясь человека.
    if (["accept-run","accept-shard"].includes(job.task)) afterAcceptance();
    if (job.task === "accept-ask" && job.status === "ok")
        setTimeout(() => acceptAutoRun().catch((e) => console.error("автоприёмка после чек-листа:", e.message)), 3000);
    try {
        if (job.task === "review") {
            // Умер за первые секунды — не вердикт и не повод звать владельца: повторяем сами (не чаще раза в 30 мин).
            if (reviewRouteError(job))
                logEvent("review.route", { tree: job.tree, id: job.id, why: String(job.summary || "").replace(/\s+/g, " ").slice(0, 200) });
            if (autoTrainActive(job.tree) && reviewFastDeath(job) && reviewFastRetryDue(job.tree)) {
                logEvent("review.retry", { tree: job.tree, id: job.id, sec: Math.round(((job.endedAt || 0) - (job.startedAt || 0)) / 1000) });
                setTimeout(() => autoChain(job.tree, "повтор ревью без вердикта").catch((e) => console.error("повтор ревью:", e.message)), 2000);
            }
            reviewToChat(job);
            try { importReviewFindings(job.tree, [...(job.review?.rechecked || []), ...(job.review?.findings || [])]); } catch (e) { console.error("ревью → разметка:", e.message); }
            if (job.review && job.review.verdict) {
                const rr = recordRelay("reviewer", job.tree, String(job.review.text || "").length, "review");
                rr.verdict = job.review.verdict;
            }
        }
    }
    catch (e) {
        console.error("ревью:", e.message);
    }
    try {
        recordTimes(job);
    }
    catch (e) {
        console.error("замеры сьютов:", e.message);
    }
    // часть деления — не самостоятельный прогон: история спек, повтор, итог агенту и автопоезд идут по её родителю
    const part = !!job.splitOf;
    try {
        if (!part && (!job.quarantine || job.treeSha === await cleanStaging()))
            recordSpecs(job);
    }
    catch (e) {
        console.error("история спек:", e.message);
    }
    try {
        if (!part && !job.preflightStop && !job.factoryError && !scheduleCheckRetry(job) && !job.envRetryOf && !autoTrainOffFor(job.tree) && !agentSession(job.tree)?.pausedTurn) autoRetry(job);
    }
    catch (e) {
        console.error("автоповтор:", e.message);
    }
    try {
        if (!part && !job.preflightStop)
            foreignRedBaseline(job);
    }
    catch (e) {
        console.error("сверка чужого красного:", e.message);
    }
    try {
        if (job.train)
            trainFinished(job);
        if (job.trainMerge && trainNow() && trainNow().id === job.trainMerge) {
            markTrain({ status: job.status === "ok" ? "merged" : "mergefail" });
            saveTrain();
        }
    }
    catch (e) {
        console.error("поезд:", e.message);
    }
    try {
        if (!part && !job.retryAt)
            queueResult(job);
        if (job.resultPending || job.reviewPending || job.retryAt) flushRuns();
    }
    catch (e) { console.error("очередь результатов", job.id, e.message); }
    if (job.pipeline && job.status === "ok")
        rebuildFresh().catch((e) => console.error("снимок после git-операции:", e.message));
    // Снимок должен уже включать вердикт и записанный в журнал адрес доставки.
    // Если агент занят, тот же обработчик вернётся к замечаниям по окончании хода.
    setTimeout(() => withGitPriority(() => rebuildOne(job.tree)).then(() => {
        if (job.reviewPending) return retryDeferredResults(job.tree);
    }).catch(e => console.error("снимок и передача итогов:", job.id, e.message)), 50);
    try {
        if (!job.quarantine && job.baseline && ["ok", "fail"].includes(job.status))
            stagingRedClear(job);
        if (!job.quarantine && job.baseline && job.status === "fail")
            stagingRedCard(job);
    }
    catch (e) {
        console.error("красное staging:", e.message);
    }
    if (job.prog && job.status === "ok" && job.prog.total)
        job.prog.done = job.prog.total;
    if (job.task === "build" && afterBuild.has(job.tree)) {
        const list = afterBuild.get(job.tree);
        afterBuild.delete(job.tree);
        if (job.status === "ok")
            setTimeout(() => {
                for (const x of list)
                    runTask(job.tree, x.task, x.input).catch((e) => console.error("перезапуск после сборки:", e.message));
            }, 1500);
    }
    if (job.status === "ok" && !part)
        setTimeout(() => autoTrain(job), 3000);
    else if (!part && job.tree)
        manualChain.delete(job.tree);
    write(null);
    out.end(`\n── ${job.status} (код ${code}) за ${Math.round((job.endedAt - job.startedAt) / 1000)} с ──\n`);
    save();
}

// ───────────────────────────── постановка в очередь ─────────────────────────────

/** Ввод-регулярка `wide` покрывает `narrow` (прежнее имя — для модулей, которые его зовут). */
export const jestCovers = regexCovers;

/**
 * Защита от дублей на входе в очередь: живой (ждёт или идёт) прогон того же слота и задачи с тем же вводом в любой
 * записи (порядок, «,» или «|») или шире по составу — возвращается он, новый не ставится. Конвейер (влив, коммит) — мимо.
 * Части деления по машинам (splitOf) — тоже мимо: ввод части всегда покрыт вводом родителя, и без этого часть «сводилась»
 * к родителю, а родитель ждал сам себя. Близнецами части не служат: дубль целого прогона ловит их родитель.
 */
export function liveTwin(treeKey, taskId, input, extra = {}) {
    if (extra.pipeline || extra.splitOf || taskId === "commit")
        return null;
    const ci = canonInput(taskId, input || "");
    const live = jobList().filter((j) => j.tree === treeKey && j.task === taskId && j.targetMachine === extra.targetMachine &&
        ["queued", "waiting", "running"].includes(j.status) && !j.cancelled && !j.splitOf);
    if (extra.proofCheck) return live.find(j => (j.input || "") === (input || "")) || null;
    return live.find((j) => canonInput(taskId, j.input || "") === ci || (ci && jobCovers(j, { task: taskId, input: input || "" }))) || null;
}

// Бронь на время постановки: второй одновременный вызов того же прогона ждёт первый и получает его задачу.
const enqInflight = new Map();

/** Какой вагон проверяет прогон у слота-поезда. */
function trainScopeOf(key) {
    try {
        const t = snapNow() && snapNow().trees.find((x) => x.key === key);
        if (!t || !t.train || !t.wagon)
            return {};
        return { wagons: { scope: "wagon", waves: [t.wagon] } };
    }
    catch {
        return {};
    }
}

/**
 * Поставить прогон в очередь → запись прогона (новую или уже живую такую же). Одновременные вызовы с тем же
 * слотом, задачей и вводом получают один и тот же прогон: проверка дублей асинхронная (git), иначе прошли бы оба.
 */
export function enqueue(args) {
    if (engineerBusy(args.treeKey) || engineerBusy(args.extra?.slot)) throw Error("Слот занят оркестратором");
    if (treeByKey(args.treeKey)?.kind === "slot" && (TASKS[args.taskId] || args.taskId === "build")) {
        const extra = args.extra || {};
        if (factory("sandbox") && (extra.targetMachine && extra.targetMachine !== "local" ||
                extra.only?.length && !extra.only.includes("local")))
            throw Error("Изолированные проверки слота выполняются локально");
        // Сводная задача не содержит собственного протокола тестов с метками критериев.
        if (factory("proof") || factory("sandbox"))
            args = { ...args, extra: { ...extra, noSplit: true } };
    }
    if (args.extra?.targetMachine)
        args = { ...args, extra: { ...args.extra, only: [args.extra.targetMachine], noSplit: true } };
    const { treeKey, taskId, input, extra = {} } = args;
    // 04.12: пауза эпика — прогон не ставится вовсе (ни кнопкой, ни автопоездом, ни станцией). Отказ, а не «поставим
    // и снимем»: иначе очередь шумит, а после снятия паузы могла бы поехать работа, начатая до неё.
    {
        const pe = epicOfKey(treeKey);
        if (pe && epicPaused(pe))
            throw new Error("эпик на паузе: прогон «" + taskId + "» не ставится (" + treeKey + ")");
    }
    if (extra.pipeline || taskId === "commit")
        return enqueueRun(args);
    // у части деления своя бронь (родитель и номер части): у встроенного шарда ввод частей одинаковый
    const part = extra.splitOf ? "|part:" + extra.splitOf + "/" + (extra.splitPart || "") : "";
    const k = JSON.stringify([treeKey, taskId, extra.proofCheck ? input : canonInput(taskId, input || ""), part, extra.targetMachine]), cur = enqInflight.get(k);
    if (cur)
        return cur;
    const p = enqueueRun(args).finally(() => {
        if (enqInflight.get(k) === p)
            enqInflight.delete(k);
    });
    enqInflight.set(k, p);
    return p;
}

// Полная сборка остаётся отдельной задачей со своими доказательствами, лимитом времени и журналом.
// Повтору проверки не нужно занимать воркер, пока выполняется сборка, даже если воркер всего один.
async function requiredBuild(key, cwd, task, extra) {
    if (DRY || !TASKS.build || task === "build" || !DIST_TASKS.has(task) || extra.runDir || extra.splitParent ||
        extra.pipeline || extra.gate || extra.targetMachine && extra.targetMachine !== "local" || extra.only?.length && !extra.only.includes("local")) return;
    const tree = treeByKey(key);
    if (tree?.kind !== "slot" || tree.readOnly || tree.archived || tree.path !== cwd) return;
    const t = snapNow()?.trees.find(x => x.key === key);
    if (!t?.buildNeeded && !t?.proofChecks?.some(p => p.task === "build")) return;
    const fp = await codeFp(cwd,true);
    if (!fp) return;
    const pending = jobList().find(j => j.tree === key && j.task === "build" && !j.cancelled && !FINAL.includes(j.status) &&
        !onRemote(j) && (!j.targetMachine || j.targetMachine === "local"));
    if (pending) return pending;
    if (buildStampOf(key,cwd)?.fp === fp) return;
    const build = TASKS.build;
    const steps = build.dynamic ? await build.dynamic(cwd) : [stepOfTask(build,cwd,"")];
    if (!steps?.length) throw Error("Нет шагов обязательной сборки для проверки");
    return enqueue({treeKey:key,cwd,label:build.label,taskId:"build",input:"",lane:build.lane,steps,
        extra:{by:"подготовка к проверке " + task,only:["local"],noSplit:true}});
}

async function enqueueRun({ treeKey, cwd, label, taskId, input, steps, lane, profile, extra = {} }) {
    {
        const tw = liveTwin(treeKey, taskId, input, extra);
        if (tw) {
            console.log("очередь:", taskId, String(input || "").slice(0, 80), "— такой уже", tw.status === "running" ? "идёт" : "в очереди", tw.id, "— второй не ставлю");
            logEvent("job.dedup", { tree: treeKey, task: taskId, input: String(input || "").slice(0, 200), twin: tw.id, by: extra.by || "" });
            return tw;
        }
    }
    if (input && !extra.pipeline && !extra.splitOf && !extra.proofCheck && specInput(taskId)) {
        // покрытое прогоном в очереди не ставим; покрытое новым — снимаем из очереди (части деления не трогаем: их ждёт родитель)
        const same = (j) => j.tree === treeKey && j.task === taskId && j.targetMachine === extra.targetMachine &&
            ["queued", "waiting"].includes(j.status) && !j.picked && !j.splitOf && !j.proofCheck;
        const cover = jobList().find((j) => same(j) && jobCovers(j, { task: taskId, input }));
        if (cover) {
            console.log("очередь:", taskId, input, "покрыт", cover.id, "— не ставлю");
            return cover;
        }
        for (const j of jobList().filter((x) => same(x) && jobCovers({ task: taskId, input }, { task: taskId, input: x.input || "" }))) {
            for (const qq of Object.values(queues)) {
                const i = qq.indexOf(j);
                if (i >= 0)
                    qq.splice(i, 1);
            }
            j.status = "cancelled";
            j.endedAt = Date.now();
            j.summary = "снят: его спеки входят в более широкий прогон «" + input + "»";
        }
    }
    {
        const x = slotOf(treeKey);
        const no = x && NEED_PKGS.has(taskId) ? areaRefusal(x, taskId) : "";
        if (no)
            throw new Error(no);
    }
    // Деление по машинам: у задачи с `split` большой набор ставится родителем, который ставит части (split.mjs).
    if (!extra.splitOf && !extra.noSplit && !extra.pipeline && !extra.train && !extra.fullRun && splitCfg(taskId) && TASKS[taskId]) {
        const plan = await planSplit({ cwd, taskId, input: input || "", lane }).catch((e) => {
            console.error("деление по машинам:", e.message);
            return null;
        });
        if (plan) {
            steps = [coordinatorStep(plan, { treeKey, cwd, label, taskId, lane, stepFor: (inp) => stepOfTask(TASKS[taskId], cwd, inp), extra: { by: extra.by || "" } })];
            extra = { ...extra, splitParent: { n: plan.parts.length, mode: plan.mode, why: plan.why } };
            lane = SPLIT_LANE;
            label = label + " · по машинам ×" + plan.parts.length;
        }
    }
    const required = await requiredBuild(treeKey,cwd,taskId,extra);
    if (required) extra = {...extra,requiresBuild:required.id};
    // Дерево кода и чистота папки при постановке: по ним видно, на каком коде прогон ставили и были ли незакоммиченные правки.
    const [tree, st] = await Promise.all([git(cwd, ["rev-parse", "HEAD^{tree}"]), git(cwd, ["status", "--porcelain"])]);
    const job = {
        id: `j${nextSeq()}`, epic: epicOfKey(treeKey), tree: treeKey, task: taskId, label, input: input || "", lane, status: "queued", queuedAt: Date.now(),
        treeSha: tree.out, cleanAtStart: !st.out.split("\n").some((l) => l && !l.startsWith("??")), steps, ...trainScopeOf(treeKey), ...extra,
    };
    if (engineerBusy(treeKey) || engineerBusy(extra.slot)) throw Error("Слот занят оркестратором");
    addJob(job);
    laneQ(lane).push(job);
    job.waitReason = serverWait(job);
    save();
    pump(lane);
    logEvent("job.queued", { id: job.id, tree: treeKey, task: taskId, input: input || "", lane, by: job.by || "", auto: !!job.auto });
    return job;
}

// Прогоны общих линий (staging, main) без эпика: эпик выката — тот, чьи вагоны он вёз.
export const jobEpic = (j) => {
    if (j.epic)
        return j.epic;
    const fallback = j.epic !== undefined ? j.epic : epicOfKey(j.tree);
    if (fallback || j.task !== "deploy-staging" || !Array.isArray(j.wagons))
        return fallback;
    for (const w of j.wagons) {
        const e = epicOfKey(w && w.key);
        if (e)
            return e;
    }
    return fallback;
};

/**
 * Задача кнопки конвейера: встаёт в очередь сразу (ждёт, пока идёт проверка), проверка — в check() → { ok, why, label?, extra? }.
 * ok: задача снимается с удержания и идёт как обычно; не ok: она тут же падает с причиной (status fail, gateFailed).
 */
export async function enqueueChecked(args, check) {
    const job = await withGitPriority(() => enqueue({ ...args, extra: { ...(args.extra || {}), gate: "pending" } }));
    job.waitReason = "проверяю условия перед запуском…";
    save();
    Promise.resolve().then(check).catch((e) => ({ ok: false, why: "проверка не завершилась: " + e.message })).then((res) => {
        if (job.cancelled || FINAL.includes(job.status))
            return;
        if (res && res.ok) {
            job.gate = "ok";
            job.waitReason = "";
            if (res.label)
                job.label = res.label;
            if (res.extra)
                Object.assign(job, res.extra);
            save();
            pump(job.lane);
            return;
        }
        for (const qq of Object.values(queues)) {
            const i = qq.indexOf(job);
            if (i >= 0)
                qq.splice(i, 1);
        }
        job.gate = "failed";
        job.gateFailed = true;
        job.status = "fail";
        job.endedAt = Date.now();
        job.waitReason = "";
        job.summary = "Не запущено: " + ((res && res.why) || "условия не выполнены");
        logEvent("job.end", { id: job.id, tree: job.tree, task: job.task, status: "fail", gateFailed: true, summary: job.summary.slice(0, 300) });
        save();
        kick();
    });
    return job;
}

/**
 * Снять прогон (как кнопка ✕): из очереди — сразу, ждущий и идущий — отметкой; удалённый — ещё и на машине.
 * why — причина для записи прогона и журнала (пауза эпика, остановка слота): человек должен видеть, почему сняли.
 * → true, если прогон действительно снят; false — он уже закончился.
 */
export async function cancelJobNow(j, why = "") {
    if (!j || FINAL.includes(j.status))
        return false;
    if (why)
        j.summary = "снят: " + why;
    logEvent("job.cancel", { id: j.id, tree: j.tree, task: j.task, status: j.status, why: String(why || "").slice(0, 160) });
    if (j.status === "queued" || j.status === "waiting") {
        for (const q of Object.values(queues)) {
            const i = q.indexOf(j);
            if (i >= 0)
                q.splice(i, 1);
        }
        j.status = "cancelled";
        j.endedAt = Date.now();
        j.cancelled = true;
        save();
        return true;
    }
    j.cancelled = true;
    if (j.status === "running") {
        save();
        if (j.runOn && j.runOn !== "local")
            await shardApi().slotCancel(j.id, j.runOn).catch(() => { });
        try {
            killTree(procs.get(j.id));
        }
        catch {
            /* уже закончился */
        }
    }
    return true;
}

/**
 * Снять фантомные станции: «Регресс»/«Ревью» в очереди или идущие слишком долго без прогона на этом коде.
 * Владельца не спрашиваем — станция станет stale, автопоезд поставит её заново, когда код двинется (BL-0216).
 */
export async function sweepPhantomStations({ now = Date.now() } = {}) {
    const out = [];
    for (const j of jobList()) {
        const r = phantomJob(j, { now });
        if (!r.phantom)
            continue;
        await cancelJobNow(j, r.why).catch(() => false);
        logEvent("station.phantom", { id: j.id, tree: j.tree, task: j.task, why: r.why });
        out.push(j.id);
    }
    return out;
}

// Перезапуск сервера не должен терять работу: прогоны проверок, оборванные остановкой или сбоем связи с удалённой
// машиной, ставятся в очередь заново (один раз). Выкат, влив и коммит заново сами не запускаются.
export const isBaselineJob = (j) => !!(j && (j.baseline || (j.tree === "orchestrator-staging" && j.by === "сверка со staging")));

// Не ставим отметку requeued перед асинхронными проверками. При остановке
// между ними следующий сервер должен увидеть всё ещё ожидающий повтор.
async function restoreNeedsBuild(j,tree,fp) {
    if (tree?.kind !== "slot" || tree.readOnly || tree.archived || j.targetMachine && j.targetMachine !== "local") return false;
    const needsDist = j.task === "build" || DIST_TASKS.has(j.task) && snapNow()?.trees.find(t => t.key === j.tree)?.buildNeeded;
    return !!(needsDist && buildStampOf(j.tree,tree.path)?.fp !== fp || packageCheck(j.task) && !(await packageReadiness({dir:tree.path})).ready);
}

const recovering = new Set();
async function restoreTechnicalCheck(j) {
    if (recovering.has(j.tree) || j.requeued) return;
    const current = () => snapNow()?.trees.find(t => t.key === j.tree);
    const busy = () => !current() || drainState() || epicPaused(jobEpic(j)) || !autoTrainActive(j.tree) ||
        agentSession(j.tree)?.pausedTurn || agents.get(j.tree)?.busy || agents.get(j.tree)?.pending?.size ||
        jobList().some(k=>k.tree===j.tree && !FINAL.includes(k.status));
    if (busy()) return;
    recovering.add(j.tree);
    const finish = (why, error = false) => {
        if (error) {
            j.restoreError = why;
            resultCard(j.tree,[j.id],why);
        }
        j.requeued = true;
        logEvent(error ? "job.restore.error" : "job.restore.skip", {id:j.id,tree:j.tree,why});
        save();
    };
    try {
        const tree=treeByKey(j.tree);
        const reason=restoreReason(j,tree,trainWaveOf(j.tree));
        if (reason) return finish(reason);
        if (!j.auto || !technicalRetry(j,PROJECT.stations) || !TASKS[j.task] || !j.fpStart || j.fpStart!==j.fpEnd ||
            j.factoryStart && j.factoryEnd!==j.factoryStart || current().verdict?.merged)
            return finish("Нет подтверждения для безопасного повтора проверки");
        if (jobList().some(k=>k.requeuedFrom===j.id || k.envRetryOf===j.id)) return finish("Повтор уже выдан");
        if (automaticHold(current())) return;
        const branch=await git(tree.path,["branch","--show-current"]);
        if (busy()) return;
        if (!branch.ok) return finish("Не удалось сверить текущую ветку. Проверьте доступ к Git",true);
        if (branch.out!==j.pausedBranch) return finish("Ветка сменилась");
        const fp=await codeFp(tree.path,true);
        if (busy() || automaticHold(current())) return;
        if (!fp) return finish("Проверьте доступ к рабочей папке перед повтором",true);
        if (fp!==j.fpStart || restoreReason(j,treeByKey(j.tree),trainWaveOf(j.tree))) return finish("Вагон или код изменился");
        if (current().fp!==fp) { touchSnap(j.tree); kick(); return; }
        const input=j.input || "";
        const newer=jobList().slice(jobList().indexOf(j)+1).find(k=>k.tree===j.tree && k.task===j.task &&
            (k.input || "")===input && !k.splitOf && !k.dry && !k.quarantine);
        if (newer) return finish("Уже есть более новый запуск "+newer.id);
        const gate=runGate({jobs:jobList().filter(k=>k!==j),tree:j.tree,task:j.task,input,fp,
            dist:DIST_TASKS.has(j.task),missingBuild:await restoreNeedsBuild(j,tree,fp),
            covers:k=>jobCovers(k,{task:j.task,input}),realFail,inherited:k=>onlyStagingRed(k.id)});
        if (!gate.run) return finish(gate.why);
        const next=await runTask(j.tree,j.task,input,"технический повтор",{
            requeuedFrom:j.id, envRetryOf:j.id, targetMachine:j.targetMachine, proofCheck:j.proofCheck,
        });
        if (!next) return;
        j.requeued=true;
        logEvent("job.restore",{id:j.id,tree:j.tree,next:next.id,why:j.envFail});
        save();
    } catch (e) {
        if (!busy()) finish("Повтор не запущен. "+mask(String(e.message)).slice(0,240),true);
    } finally { recovering.delete(j.tree); }
}

/**
 * Вернуть в очередь прогоны, оборванные перезапуском сервера или недоступностью удалённой машины (когда она снова на связи).
 * Не возвращаются: конвейер (влив, выкат), прогоны старше 6 ч, слоты без папки и прогоны, которые на нынешнем коде уже
 * не нужны (ворота runGate: зелёный или дважды красный на этом коде).
 */
export async function requeueInterrupted() {
    const hostBack = () => {
        try {
            return remoteOn() && shardApi().slotAnyOnline();
        }
        catch {
            return false;
        }
    };
    if (drainState()) return;
    const chains = new Set();
    for (const j of jobList().filter(x => !x.requeued && (x.bootInterrupted || (x.pausedAt && FINAL.includes(x.status)) ||
        (x.retryAt && Date.now() >= x.retryAt) || infraRequeueDue(x, { hostUp: hostBack() })))) {
        if (epicPaused(jobEpic(j)) || j.requeued || drainState()) continue;
        if (j.auto && (autoTrainOffFor(j.tree) || agentSession(j.tree)?.pausedTurn)) continue;
        if (j.retryAt) { await restoreTechnicalCheck(j); continue; }
        if (j.pausedAt) {
            const tree = treeByKey(j.tree);
            let reason = restoreReason(j, tree, trainWaveOf(j.tree));
            if (!reason && (await git(tree.path, ["branch", "--show-current"])).out !== tree.plannedBranch) reason = "ветка сменилась";
            if (j.requeued || epicPaused(jobEpic(j))) continue;
            if (reason || jobList().some(k => k.requeuedFrom === j.id)) {
                j.requeued = true;
                logEvent("job.restore.skip", { id: j.id, tree: j.tree, why: reason || "уже восстановлено" });
                save();
                continue;
            }
        }
        j.requeued = true;
        // часть деления сама не возвращается: её повторит родитель (а оборванного перезапуском родителя — поставит заново целиком)
        if (j.splitOf)
            continue;
        const task = TASKS[j.task], isStg = j.tree === "orchestrator-staging", tree = isStg ? null : treeByKey(j.tree);

        if (!task || j.pipeline || (isBaselineJob(j) && !STAGING_BASELINE_RUNS) || !withinRestoreWindow(j) || (!isStg && (!tree || !exists(tree.path))))
            continue;
        if (restoreViaChain(j, tree, factory("proof"))) {
            logEvent("job.restore.chain", { id: j.id, tree: j.tree, task: j.task });
            chains.add(j.tree);
            continue;
        }
        try {
            const cwd = isStg ? MAIN : tree.path;
            // тот же прогон за время ожидания мог пройти — тогда возвращать нечего
            if (!isStg) {
                const inp = task.input ? j.input || "" : "",
                    restoreFp = await codeFp(cwd, true),
                    g = runGate({
                        jobs: jobList().filter((x) => x !== j),
                        tree: j.tree,
                        task: j.task,
                        input: inp,
                        fp: restoreFp,
                        dist: DIST_TASKS.has(j.task),
                        missingBuild: await restoreNeedsBuild(j,tree,restoreFp),
                        covers: (k) => jobCovers(k, { task: j.task, input: inp }),
                        realFail,
                        inherited: (k) => onlyStagingRed(k.id),
                    });
                if (!g.run) {
                    console.log("после перезапуска не возвращаю", j.id, j.task, j.tree, "—", g.why);
                    continue;
                }
            }
            const paused=()=>epicPaused(jobEpic(j)) || drainState() || j.auto && (autoTrainOffFor(j.tree) || agentSession(j.tree)?.pausedTurn);
            if (paused()) { j.requeued=false; continue; }
            if (j.pausedAt) {
                const r = await runTask(j.tree, j.task, j.input || "", "после паузы", {
                    requeuedFrom: j.id, targetMachine: j.targetMachine, ...(j.envRetryOf ? { envRetryOf: j.envRetryOf } : {}),
                });
                logEvent("job.restore", { id: j.id, tree: j.tree, next: r?.id || "", why: "пауза" });
                save();
                continue;
            }
            const steps = task.dynamic ? await task.dynamic(cwd) : [stepOfTask(task, cwd, j.input || "")];
            if (!steps)
                continue;
            if (paused()) { j.requeued=false; continue; }
            await enqueue({
                treeKey: j.tree,
                cwd,
                label: task.label,
                taskId: j.task,
                input: task.input ? j.input || "" : "",
                lane: task.lane,
                steps,
                extra: {
                    requeuedFrom: j.id, targetMachine: j.targetMachine,
                    ...(j.auto ? {auto:true} : {}),
                    ...(j.envRetryOf ? {envRetryOf:j.envRetryOf} : {}),
                    by: j.by || "",
                    ...(j.baseline ? { baseline: true, auto: true } : {}),
                    ...(j.infra ? { infraTry: (j.infraTry || 0) + 1 } : {}),
                },
            });
            console.log("снова в очереди после перезапуска:", j.id, j.task, j.tree);
        }
        catch (e) {
            if (j.pausedAt) {
                logEvent("job.restore.error", { id: j.id, tree: j.tree, why: e.message });
            }
            console.error("не поставил заново", j.id, e.message);
        }
    }
    save();
    // Одного пересчёта достаточно для всей очереди автоматических пакетов слота.
    for (const key of chains) if (autoTrainActive(key) && !drainState())
        await autoChain(key, "восстановление после остановки").catch(e=>logEvent("job.restore.error",{tree:key,why:e.message}));
}

export const liveTail = new Map();

// Списки сьютов и текст ревью уходят только для идущих прогонов и по отдельному запросу (full): ответ /api/state лёгкий.
export const publicJob = (j, full = false) => {
    const { steps, snap, suiteDone, suiteExp, review, reviewSessions, reviewReply, ...rest } = j;
    if (j.task === "review") {
        const { label, reviewStatus } = reviewDisplay(j);
        rest.label = label;
        if (reviewStatus) rest.reviewStatus = reviewStatus;
    }
    const hold = drainWait(j);
    if (hold) Object.assign(rest, { waitReason: hold, drainBlocked: true });
    if (j.task === "slot-up" && !j.prog && ["queued", "waiting"].includes(j.status)) rest.prog = preparation(j);
    const qq = queues[j.lane] || [], i = qq.indexOf(j);
    const t = j.status === "running" ? liveTail.get(j.id) : null;
    const tailLines = t ? t.replace(ANSI, "").split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-7).map((l) => l.slice(0, 220)) : undefined;
    const live = full || !FINAL.includes(j.status);
    // место выбрано — шаги этого места; ждёт места — все варианты
    const shown = j.picked && Array.isArray(steps) ? stepsFor(j) : steps || [];
    const cmd = j.task === "review" ? reviewCommand(rest.label) : shown.map((s) => s.show).join(" → ");
    return { ...rest, epic: jobEpic(j), cmd, pos: i >= 0 ? i + 1 : undefined, tailLines,
        ...(live ? { suiteDone, suiteExp } : { suiteN: suiteExp ? suiteExp.length : undefined }), ...(review ? { review: full ? review : { verdict: review.verdict } } : {}) };
};
