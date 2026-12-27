import { reviewRenewal } from "./recovery-rules.mjs";
import { deferRegression } from "./review-scope.mjs";
import { engineerStatus } from "./orch-exception.mjs";
import { budget as tokenBudget } from "./service-usage.mjs";
import {epicStateChanged} from "./orch-start.mjs";
import {reports,scenarioCards} from "./efficiency-store.mjs";
import {slowJobs} from "./efficiency.mjs";
import { workflowPlanRows } from "./workflow-plans.mjs";
import { childEnv } from "../runtimes/child-env.mjs";
import { guardedPath, protect } from "./audit-tree.mjs";
import { factory, scrub } from "../factory.mjs";
import { overview, preflightFactory } from "./factory-health.mjs";
import { quotaHealth } from "../runtime-guards.mjs";
import { quotaState } from "../runtimes/codex-app.mjs";
import { report as agentReport, localProfiles } from "./reliability-report.mjs";
import { accWaves as currentCases, accKey as caseKey, accEntry as caseEntry } from "./accept.mjs";
import { digestKey, lookup, pending as operationPending } from "./attempts.mjs";
import { feature } from "./reliability.mjs";
import { standLink, standRoute } from "./ui/accept-view.js";
import { loginRecording, frameNames, recordingBusy, videoCaption } from "./recording-view.mjs";
// http.mjs — маршруты /api/*: состояние для страницы, прогоны, агенты, коммит, влив и выкат, карточки, настройки. В
// начале — сторож модулей: маршрут выключенного модуля отвечает 404. Проверка Host и токена страницы на каждой мутации.
//
// Кто зовёт: boot.mjs поднимает HTTP-сервер (слушает только HOST = 127.0.0.1), проверяет Host (okHost) и передаёт сюда всё,
// что начинается с /api/. Бот Телеграма и команды оркестратора идут в pipelineStart напрямую, минуя HTTP.
//
// Порядок внутри api() и почему он такой:
//   1. routeGate — маршрут выключенного модуля отвечает 404 раньше всего остального;
//   2. псевдоним «orchestrator» → ключ оркестратора эпика, который смотрит страница (заголовок x-dash-epic или ?epic=);
//      в ответе ключ подменяется обратно, чтобы страница жила с одним именем при любом эпике;
//   3. обработчики модулей (moduleHandler);
//   4. GET — только чтение, без токена;
//   5. всё остальное — только POST и только с токеном страницы (x-dash-token): чужая вкладка браузера, у которой нет
//      токена из index.html, не может ничего изменить, даже если достучится до 127.0.0.1;
//   6. сухой режим (DASH_DRY) пропускает лишь безвредные мутации из короткого списка.
// Своих файлов данных модуль не ведёт: настройки пишет в SETTINGS_FILE, остальное — функциями модулей-владельцев.
import { MAIN, PROJECT, REMOTE, UP_STAGING, WT, loadEpics, saveEpics } from "../slots.mjs";
import { NO_GATE, runGate } from "./loops.mjs";
import { execFile, spawn, sshGateStats } from "./spawner.mjs";
import fs from "node:fs";
import { corruptList, saveJson } from "./store.mjs";
import path from "node:path";
import { shardApi } from "./shard.mjs";
import { jobList } from "./jobs.mjs";
import { standRoutes, STAND_ASK, acceptBrief, acceptOp, acceptPublic, remindersOp, remindersPublic } from "./accept.mjs";
import { attachHttp } from "./attach.mjs";
import {
    DEFAULT_MODEL,
    PROMPTS_DIR,
    agentCwd,
    agentPublic,
    agentSession,
    operationHold,
    agents,
    answerPermission,
    deliver,
    ensureAgent,
    epicOrderWagons,
    genSlotPrompt, waveOfAgent, scenarioFor,
    interruptAgent,
    latestSession,
    push,
    readHistory,
    relays,
    sendUserText,
    sendWhenFree,
    setAgentModel,
    slotOf,
    slotAgentKey,
    startAgent,
    stopAgent,
} from "./agents.mjs";
import { routeDecision, autoChain, autoRan, autoTrainActive, frozenAfterCommit, jobsForState, manualChain, narrowBySuites, startManualChain } from "./autochain.mjs";
import { issueWagon, markLanded } from "./trains.mjs";
import { isTrain, normWave } from "./train-rules.mjs";
import { SENSITIVE, branchChanges, fileDiff, graphCaches, graphData, safeRel, withTrailer, workChanges } from "./changes.mjs";
import { ANSI, DATA, DRY, EVENTS_JSONL, usageRevision, FINAL, HERE, PORT, ROOT, SETTINGS_FILE, TOKEN, logEvent, logPath, settings } from "./config.mjs";
import { S } from "./state.mjs";
import { spawn as spawnChild, spawnSync } from "node:child_process";
import { restartSpawnArgs } from "./restart-rules.mjs";
import { brief } from "./epic-journal.mjs";
import { autoOwnerToggle, autoOwnerUntil } from "./auto-owner.mjs";
import { slotHistory } from "./slot-history.mjs";
import { JOURNAL_BYTES, epicJournalOp, epicProgressOp, readEventsSince } from "./epic-progress.mjs";
import { TOKEN_WINDOW_DAYS, tokenStatsOf } from "./token-stats.mjs";
import { retroGet, retroStart } from "./retro.mjs";
import { dispatcherState, dispatcherSend, dispatcherRunNow } from "./dispatcher-agent.mjs";
import { isDesk } from "./desk-rules.mjs";
import { activateEpic, closeEpicOp, drainState, enqueueProvision, epicsPublic, setDrain, setEpicStatus, slotMissing, syncReport, syncSlot, taskSpecMatches } from "./epics.mjs";
import { epicPaused, pauseRefusalFor, setEpicPaused } from "./epic-pause.mjs";
import { freezeEpic } from "./epic-freeze.mjs";
import { freezeSummary } from "./epic-pause-rules.mjs";
import { DIST_TASKS, buildStampOf, codeFp, fpLast, jobFresh } from "./fingerprint.mjs";
import { packageCheck, packageReadiness } from "./build-packages.mjs";
import { exists, git, pairs, pipelineState, treeState, withGitPriority } from "./git.mjs";
import { releaseNotes } from "./release-notes.mjs";
import { inboxCards, keepCards, saveInbox } from "./inbox.mjs";
import { memState, procRows, sampleMachine, slotUsageState, stackState, sysState } from "./monitor.mjs";
import {
    PIPELINE_ACTIONS,
    actionPin,
    TRAIN_FILE,
    clearTrain,
    markTrain,
    preflight,
    lastOk,
    recipe,
    releaseAcceptance,
    releaseAction,
    saveTrain,
    setOrder,
    sameActionPin,
    trainNow,
    trainPublic,
    trainLandingSteps,
    trainStart,
    trainValid,
} from "./pipeline.mjs";
import { SUITE_FAM, curSnapOf, flakyList, jobCovers, onlyStagingRed, realFail, specsPlan, stgRedMap, suiteRunArgs } from "./regress.mjs";
import { ganttView, treeView } from "./view.mjs";
import {
    FORCE_SOFT,
    agentCommit,
    buildReport,
    cancelMergeWait,
    doRelay,
    ownerStopsMergeWaits,
    drainQueued,
    failAdvice,
    inboxPublic,
    inboxSend,
    relaySentList,
    retryDeferredResults,
    sendBatch,
    slotFacts,
    testReqsPublic,
} from "./relay.mjs";
import { recentNotes, startReview } from "./review.mjs";
import { catalog as agentSettingsCatalog, save as saveAgentSettings, setEpicAgent as setAgentEpicAgent, setSlotModel as setAgentSlotModel } from "./agent-settings.mjs";
import { annotGet, annotPost, ownerAnswer } from "./annot.mjs";
import { backlogHttp, retroTriageBrief } from "./backlog.mjs";
import { enqueue, enqueueChecked, killJobProcs, killTree, procs, publicJob, pumpAll, queues, save } from "./runner.mjs";
import { isSyncing, dropSnap, kick, markMergedNow, rebuild, rebuildOne, rebuildingNow, snapNow, touchSnap, rebuildState } from "./snapshot.mjs";
import { bumpVer, sseClients, sseOpen, stateVerNow } from "./events.mjs";
import { digestBrief, digestStats } from "./digest-ledger.mjs";
import { sliceLog } from "./digest.mjs";
import { STATIONS, codeBoundStage, manualReviewStamp, markStage, redCache, stationInfo, wagonPlanFile } from "./stations.mjs";
import { UI_SHARED } from "./ui-shared.mjs";
import { INPUT_RE, TASKS, buildCache, stepOfTask } from "./tasks.mjs";
import { specAware } from "./parsers.mjs";
import { PRESETS, TREES, applyEpics, epicById, epicSlots, isOrch, openEpics, orchKey, orchOfKey, treeByKey, viewEpic } from "./trees.mjs";
import { insidePath } from "../paths.mjs";
import { hygieneNow, hygieneRefresh, hygieneRun } from "./worktree-hygiene.mjs";
import { slotReset } from "./slot-reset.mjs";
import { tgPublic, tgSettingsChanged } from "./tg.mjs";
import { pipelineAction, wordGrants } from "./owner-word.mjs";
import { caps, runtime, proxyEnv } from "../runtimes/index.mjs";
import { enabled, moduleHandler, moduleOfPath, modulesPublic, routeGate } from "./modules.mjs";
import { buildLineage } from "./lineage.mjs";
import { skillCatalog, skillCatalogCached } from "../skills-catalog.mjs";
import { workflowSummary } from "./workflow-rules.mjs";
import { slotStartCapacity } from "./verify-capacity-rules.mjs";
import { closeWindow } from "./monitor-win.mjs";
import { standStagesDef } from "./deploy-stages.mjs";
import { killPosixTree } from "./proc-tree.mjs";

/** Ответ: строка — как есть, иначе JSON. no-store — страница опрашивает состояние, кеш браузера показал бы старое. */
export const send = (res, code, body, type = "application/json; charset=utf-8") => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
};

/**
 * Тело POST как JSON. Больше 20 000 знаков — соединение рвётся: страница столько не шлёт, а память сервера не должна
 * зависеть от чужого запроса. Неразборчивое тело — пустой объект: обработчик сам ответит «неверные параметры».
 */
export const readBody = (req) => new Promise((r) => {
    req.setEncoding("utf8");
    let b = "", done = false;
    const finish = (v) => {
        if (done)
            return;
        done = true;
        r(v);
    };
    req.on("data", (d) => {
        if (done)
            return;
        b += d;
        if (b.length > 20000) {
            finish({});
            req.destroy();
        }
    });
    req.on("end", () => {
        try {
            finish(JSON.parse(b || "{}"));
        }
        catch {
            finish({});
        }
    });
    req.on("error", () => finish({}));
    req.on("aborted", () => finish({}));
    req.on("close", () => finish({}));
});

/**
 * Host — только 127.0.0.1 или localhost с нашим портом. Защита от подмены DNS: страница чужого сайта, чьё имя
 * разрешается в 127.0.0.1, пришлёт свой Host, и сервер её не обслужит.
 */
export const okHost = (req) => [`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host || "");

function frameUrl(z) {
    return f => "/api/accept-frame?t=" + encodeURIComponent(TOKEN) + "&z=" + encodeURIComponent(z) + "&f=" + encodeURIComponent(f);
}
function traceFrames(zip) {
    const frames = frameNames(zip);
    const trace = spawnSync("unzip", ["-p", zip, "test.trace"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout || "";
    const acts = [];
    let wall0 = 0, mono0 = 0;
    for (const line of trace.split("\n")) {
        let j;
        try {
            j = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (j.type === "context-options" && j.wallTime && j.monotonicTime) {
            wall0 = j.wallTime;
            mono0 = j.monotonicTime;
        }
        if (j.type === "before" && typeof j.startTime === "number" && j.title && !/^(Before|After) Hooks|Fixture/.test(j.title))
            acts.push({ at: wall0 + (j.startTime - mono0), title: j.title });
    }
    acts.sort((a, b) => a.at - b.at);
    const first = acts.length ? acts[0].at : 0;
    let prev = "";
    const items = [];
    for (const f of frames) {
        const at = Number((f.match(/-(\d+)\.jpeg$/) || [])[1] || 0);
        if (at < first) continue; // загрузка страницы — не показываем
        let cap = "";
        for (const a of acts) if (a.at <= at) cap = a.title;
        if (cap && cap === prev) continue; // одна и та же сцена подряд — без повторов
        prev = cap;
        items.push({ f, cap: cap || "экран" });
        if (items.length >= 120) break;
    }
    if (!items.length && frames.length) items.push({ f: frames.at(-1), cap: "Последний кадр" });
    return items;
}

// После завершения хода обновляем расход при первом запросе. Одновременные вкладки делят одно чтение.
let tokenCache;
let historyCache;
function historyTurns() {
    if (!historyCache || historyCache.rev !== usageRevision) {
        const rows = readEventsSince(EVENTS_JSONL,0,JOURNAL_BYTES).then(events=>events.filter(e=>e.type==="agent.turn" || (e.type==="agent.service" && e.jobId)));
        historyCache = {rev:usageRevision,rows};
    }
    return historyCache.rows;
}

async function tokenStatsCached(now = Date.now()) {
    if (tokenCache?.revision === usageRevision && now - tokenCache.at < 60e3)
        return tokenCache.data;
    const since = now - TOKEN_WINDOW_DAYS * 86400e3;
    const data = readEventsSince(EVENTS_JSONL, since).then(events => tokenStatsOf(events, now));
    tokenCache = { at: now, revision: usageRevision, data };
    return data;
}

// Идущий безопасный перезапуск (кнопка «Перезапуск»): второй поверх первого не запускается.
const safeRestart = { pid: 0, at: 0 };
const pidAlive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
};
/** Кто нажал: метка в журнале событий. Страница — одна; бот и команды ставят свою. */
const BY_PAGE = "страница";
/** Состояние для страницы: что за проект, рантайм и модули — то, чего нет в снимке git. */
export function projectPublic() {
    return {
        project: { name: PROJECT.name, upStaging: UP_STAGING, remote: REMOTE },
        runtime: { id: PROJECT.agent.runtime, caps: caps(), models: [...new Set(Object.values(PROJECT.agent.models).filter(Boolean))].map((id) => ({ id, label: id })) },
        modules: modulesPublic(),
        skills: skillCatalogCached({ runtimes: ["claude", "codex"] }),
        stations: { tests: PROJECT.stations.tests, guards: PROJECT.stations.guards, beforeBuild: PROJECT.stations.beforeBuild },
    };
}
/**
 * Сводка проекта (/api/summary). Подготовленную беседу без единого хода можно закрыть вместе с проектом без
 * потерь (очередь и сессии на диске). rssMB — память самого процесса диспетчерской, без агентов и прогонов.
 */
export function projectSummary() {
    const live = [...agents.values()].filter((a) => !a.dead), jobs = jobList();
    const running = jobs.filter((j) => j.status === "running").length, queued = jobs.filter((j) => ["queued", "waiting"].includes(j.status)).length;
    const asks = inboxCards().filter((x) => x.kind === "ownerq").length + live.reduce((n, a) => n + (a.pending ? a.pending.size : 0), 0);
    return {
        project: { name: PROJECT.name, file: PROJECT.file, mode: PROJECT.mode, upStaging: UP_STAGING },
        pid: process.pid,
        rssMB: Math.round(process.memoryUsage().rss / 1048576),
        uptimeS: Math.round(process.uptime()),
        booting: !snapNow(),
        drain: !!drainState(),
        dry: DRY,
        epics: openEpics().length,
        slots: epicSlots().filter((x) => !x.archived).length,
        agents: { live: live.length, busy: live.filter((a) => a.busy).length },
        jobs: { running, queued },
        waitingOwner: asks,
        limits: { slots: PROJECT.limits.slots, shared: PROJECT.limits.shared ? PROJECT.limits.shared.slots : null },
        idle: !running && !queued && live.every(a => isOrch(a.key) && a.preparedOnly && !a.busy && !a.pending?.size) &&
            !inboxCards().some(c => c.kind === "relay" && (c.queued || c.sending)),
    };
}
/** Задачи проекта для страницы: подпись, группа, ввод, разбор вывода, гейт. */
export const tasksPublic = () =>
    Object.fromEntries(
        Object.entries(TASKS).map(([k, v]) => [
            k,
            {
                label: v.label,
                group: v.group,
                input: v.input ? { label: v.input.label, placeholder: v.input.ph || v.input.placeholder || "" } : null,
                parser: typeof v.parser === "string" ? v.parser : v.parser ? "custom" : "exit-code",
                gate: !!v.gate,
            },
        ]),
    );

/** Эпик, который смотрит страница: ?epic= или заголовок x-dash-epic; неизвестный — эпик по умолчанию (или null). */
export function viewOf(req, url) {
    const v = url.searchParams.get("epic") || req.headers["x-dash-epic"] || "";
    return epicById(v) ? v : viewEpic() ? viewEpic().id : null;
}

/**
 * Неоднозначен ли ключ «orchestrator» в запросе → текст отказа или "". Однозначен: эпик назван (?epic= или заголовок
 * x-dash-epic — его шлёт страница) или открытый эпик один.
 */
export function orchAmbiguity(req, url, eps = openEpics()) {
    const named = url.searchParams.get("epic") || req.headers["x-dash-epic"] || "";
    if ((named && epicById(named)) || eps.length <= 1)
        return "";
    return "ключ «orchestrator» неоднозначен: открыто эпиков " + eps.length + " (" + eps.map((e) => e.id).join(", ") +
        ") — укажите ключ orchestrator@<эпик> или ?epic=<эпик>";
}

/** Поля запроса, где страница пишет «orchestrator» вместо ключа оркестратора своего эпика. */
export const ORCH_ALIAS_FIELDS = ["tree", "key", "to", "from", "slot"];

// Версия файлов страницы (uiVer) — наибольшее время изменения; страница сравнивает её со своей и перезагружается.
// Слежение за папками сбрасывает кеш сразу (с задержкой 300 мс: редактор пишет файл в несколько приёмов), а 5-секундный
// кеш — страховка там, где fs.watch не работает.
let uiVerCache = { at: 0, v: 0 }, uiWatch = null;
const uiFiles = () => [
    ...fs.readdirSync(HERE).filter((f) => /\.(html|js|css)$/.test(f)),
    ...fs
        .readdirSync(path.join(HERE, "ui"))
        .filter((f) => /\.(html|js|css)$/.test(f))
        .map((f) => "ui/" + f),
    ...Object.values(UI_SHARED).map((f) => path.relative(HERE, f)),
];

function uiWatchStart() {
    if (uiWatch)
        return;
    uiWatch = true;
    let t = null;
    const hit = (f) => {
        if (f && !/\.(html|js|css)$/.test(String(f)))
            return;
        clearTimeout(t);
        t = setTimeout(() => {
            uiVerCache.at = 0;
            bumpVer("ui");
        }, 300);
    };
    for (const d of [path.join(HERE, "ui"), HERE])
        try {
            fs.watch(d, (_, f) => hit(f)).on("error", () => { }).unref();
        }
        catch { }
    const shared = new Set(Object.values(UI_SHARED).map((f) => path.basename(f)));
    for (const d of new Set(Object.values(UI_SHARED).map((f) => path.dirname(f))))
        try {
            fs.watch(d, (_, f) => {
                if (f && shared.has(path.basename(String(f))))
                    hit(f);
            }).on("error", () => { }).unref();
        }
        catch { }
}

function uiVer() {
    uiWatchStart();
    if (Date.now() - uiVerCache.at > 5000) {
        try {
            uiVerCache = { at: Date.now(), v: Math.round(Math.max(...uiFiles().map((f) => fs.statSync(path.join(HERE, f)).mtimeMs))) };
        }
        catch {
            uiVerCache = { at: Date.now(), v: 0 };
        }
    }
    return uiVerCache.v;
}

function availableAttempt(t,balance) {
    if (!balance?.review?.renewable || !enabled("review") || !autoTrainActive(t.key) || drainState() || epicPaused(t.epic)) return;
    const a=agents.get(t.key);
    if (isSyncing(t.key) || t.fpHeldSince || engineerStatus(t.key)?.slot===t.key ||
        a?.busy || a?.switching || a?.pending?.size || a?.operation || agentSession(t.key)?.pausedTurn ||
        operationHold(t.key) || jobList().some(j=>(j.tree===t.key || j.slot===t.key) && !FINAL.includes(j.status))) return;
    const offer=reviewRenewal(t,balance,jobList());
    if (offer && routeDecision(t,balance).action==="hold") return offer;
}

/** Обработчик /api/*: порядок проверок — в шапке модуля. Host уже проверен в boot.mjs. */
/**
 * Что нельзя делать у эпика на паузе: ключ слота из тела запроса и вид операции.
 * "" — можно. Возвращает готовый текст отказа (один и тот же в журнале, в ответе и на странице).
 * Не блокируются: /api/epic (сама пауза), /api/cancel, /api/slot-stop, /api/inbox (снять карточку), /api/restart,
 * /api/drain, /api/settings и всё чтение.
 */
export function pauseBlocked(pathname, b, req, url) {
    const key = String(b.tree || b.key || b.slot || b.from || "");
    const P = pathname;
    if (P === "/api/epic" || P === "/api/cancel" || P === "/api/slot-stop" || P === "/api/restart" || P === "/api/drain")
        return "";
    // карточки: снять можно всегда (это не работа), отправить по карточке — работа эпика
    if (P === "/api/inbox")
        return b.op === "send" ? pauseRefusalFor(key, "передача по карточке") : "";
    if (P.startsWith("/api/agent/")) {
        const op = P.split("/")[3];
        if (["stop", "interrupt", "autowarm", "model"].includes(op))
            return "";
        return pauseRefusalFor(key, op === "send" ? "ход агента" : op === "start" ? "агент" : "операция с агентом");
    }
    if (P === "/api/run")
        return pauseRefusalFor(key, "прогон");
    if (P === "/api/accept") {
        // решение владельца по пункту (вердикт, заметка) — не работа: записать его можно и на паузе.
        // Всё остальное (заказ спек, перепрогон, отправка отчёта агенту) — работа эпика.
        const op = String(b.op || "");
        if (["item", "verdict", "comment", "reset"].includes(op))
            return "";
        return pauseRefusalFor(key, "приёмка и спеки");
    }
    if (P === "/api/force")
        return pauseRefusalFor(key, "принудительный запуск прогона");
    if (P === "/api/retro")
        // ретроспектива эпика — работа его агента: на паузе не запускается (посмотреть прошлый ответ можно, он в файле)
        return b.epic ? pauseRefusalFor("orchestrator@" + String(b.epic), "ретроспектива") : "";
    if (P === "/api/commit")
        return pauseRefusalFor(key, "коммит");
    if (P === "/api/agent-commit")
        return pauseRefusalFor(key, "коммит силами агента");
    if (P === "/api/agent-report")
        return pauseRefusalFor(key, "отчёт агенту");
    if (P === "/api/annot" || P === "/api/ownerq-answer" || P === "/api/relay")
        return pauseRefusalFor(key, "ход агента");
    if (P === "/api/slot-reset" || P === "/api/slot-sync" || P === "/api/provision")
        return pauseRefusalFor(key, P === "/api/provision" ? "подготовка слота" : "git-операция слота");
    if (P === "/api/train-wagon")
        return pauseRefusalFor(key, "выдача вагона");
    if (P === "/api/review-attempt") return pauseRefusalFor(key,"дополнительная попытка ревью");
    if (P === "/api/autochain")
        return b.on === false ? "" : pauseRefusalFor(key, "автопоезд");
    if (P === "/api/train" && (b.op === "start" || b.op === "merge")) {
        // поезд ведёт эпик, который смотрит страница (viewOf отдаёт id) — пауза его эпика останавливает и старт, и влив
        const id = viewOf(req, url) || "";
        return id ? pauseRefusalFor("orchestrator@" + id, b.op === "merge" ? "влив поездом" : "поезд") : "";
    }
    return "";
}

/** Загрузка проверки для решения о старте нового слота: очередь приёмки, ручные пункты, выкат/приёмка, живые агенты. */
function verificationCapacityNow() {
    if (!enabled("accept"))
        return null;
    const waves = (acceptPublic().waves || []).filter((w) => !w.verdict && (w.items || []).length);
    const waitingAcceptance = waves.length;
    const waitingManual = waves.reduce((n, w) => n + (w.items || []).filter((x) => x.how !== "auto" && x.state === "todo").length, 0);
    const jobs = jobList();
    const accepting = jobs.some((j) => (j.task === "accept-run" || j.task === "accept-shard") && ["queued", "waiting", "running"].includes(j.status));
    const deploying = jobs.some((j) => j.task === "deploy-staging" && ["queued", "waiting", "running"].includes(j.status));
    const activeSlots = [...agents.values()].filter((a) => !a.dead && !a.stopping && slotAgentKey(a.key) && (a.rt || a.ready)).length;
    return slotStartCapacity({ activeSlots, slotLimit: PROJECT.limits.slots, accepting, deploying, waitingAcceptance, waitingManual });
}

export async function api(req, res, url) {
    {
        const g = routeGate(url.pathname);
        if (g)
            return send(res, 404, { error: "нет такого адреса: " + g.why, module: g.id });
    }
    const VIEW = viewOf(req, url), VK = VIEW ? orchKey(VIEW) : null;
    // «orchestrator» без эпика однозначен, только если эпик назван (?epic=, заголовок страницы x-dash-epic) или открыт один:
    // иначе ключ значил «эпик, открытый сейчас на странице», и ночью сообщение чуть не ушло не тому оркестратору.
    const amb = orchAmbiguity(req, url);
    if (VK) {
        const aliased = /^\/api\/agent\/orchestrator(\/|$)/.test(url.pathname) || ORCH_ALIAS_FIELDS.some((f) => url.searchParams.get(f) === "orchestrator");
        if (amb && aliased) {
            if (req.method === "POST")
                return send(res, 409, { error: amb });
            res.setHeader("x-dash-warning", encodeURIComponent(amb));
        }
        url.pathname = url.pathname.replace(/^\/api\/agent\/orchestrator(\/|$)/, "/api/agent/" + encodeURIComponent(VK) + "$1");
        for (const f of ORCH_ALIAS_FIELDS)
            if (url.searchParams.get(f) === "orchestrator")
                url.searchParams.set(f, VK);
        // Обратная подмена в ответе — только для строки в кавычках и только когда эпик назван: запросу без эпика при
        // нескольких эпиках отвечаем явными ключами orchestrator@<эпик>.
        if (!amb) {
            const q = '"' + VK + '"', end = res.end.bind(res);
            res.end = (chunk, ...rest) => end(typeof chunk === "string" && chunk.includes(q) ? chunk.split(q).join('"orchestrator"') : chunk, ...rest);
        }
    }
    {
        const mid = moduleOfPath(url.pathname), h = mid ? moduleHandler(mid) : null;
        if (h && (await h(req, res, url, { send, readBody, token: TOKEN, view: VIEW })))
            return;
    }
    // Вложения сообщений: скриншот из буфера (POST с сырым телом, не JSON) и выдача файла странице по токену.
    if (url.pathname === "/api/attach")
        return attachHttp(req, res, url, { send, token: TOKEN });
    // ───────────────────────────── чтение (GET, без токена) ─────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/slot-facts") {
        const k = url.searchParams.get("tree") || "";
        if (!treeByKey(k))
            return send(res, 404, { error: "нет такого слота" });
        const text = await slotFacts(k, false);
        return send(res, 200, { text });
    }
    // Записи приёмки (видео/скриншоты/трассы): отдаём по токену в query — <video src> не умеет заголовки.
    if (req.method === "GET" && url.pathname === "/api/accept-rec") {
        if (String(url.searchParams.get("t") || "") !== TOKEN)
            return send(res, 403, { error: "нет токена" });
        const rel = String(url.searchParams.get("p") || ""), base = path.join(DATA, "accept-rec");
        // Без p, но с wave — страница просмотра всех записей волны: видео, скриншоты, трассы.
        const wave = String(url.searchParams.get("wave") || "");
        if (!rel && wave) {
            const dir = path.join(base, wave.replace(/[^\w.-]+/g, "_"));
            const files = [];
            const walk = (d, r) => {
                let ent = [];
                try {
                    ent = fs.readdirSync(d, { withFileTypes: true });
                }
                catch {
                    return;
                }
                for (const e of ent) {
                    if (e.name.startsWith(".")) continue;
                    const r2 = r ? r + "/" + e.name : e.name;
                    if (e.isDirectory()) walk(path.join(d, e.name), r2);
                    else if (/\.(webm|mp4|png|zip)$/i.test(e.name)) files.push(r2);
                }
            };
            if (!recordingBusy(jobList(), dir)) walk(dir, wave.replace(/[^\w.-]+/g, "_"));
            const q = (p2) => (/\.(webm|mp4)$/i.test(p2) ? "/api/accept-video" : "/api/accept-rec") + "?t=" + encodeURIComponent(TOKEN) + "&p=" + encodeURIComponent(p2);
            const h = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
            const waveUp = String(wave).toUpperCase();
            const wv = (() => {
                try {
                    const list = acceptPublic(VIEW).waves || [];
                    return list.find((x) =>
                        String(x.key || "").toUpperCase().includes(waveUp) ||
                        String(x.title || "").toUpperCase().includes(waveUp) ||
                        "WV-" + String(x.tag || "") === waveUp,
                    );
                }
                catch {
                    return null;
                }
            })();
            const acc = Object.entries(S.acc || {}).find(([k, v]) => String(k).toUpperCase().includes(waveUp) && v && (v.items || []).length);
            const chk = (wv && wv.items && wv.items.length ? wv.items : acc ? acc[1].items : []) || [];
            const chkItem = (it) => `<li><b>${h(it.id)}</b> ${h(it.todo || "")}${it.expect ? ` — <span class="exp">${h(it.expect)}</span>` : ""}</li>`;
            const checkHtml = chk.length
                ? `<details class="chk" open><summary>Что проверить: ${chk.length} пунктов</summary><ol>${chk.map(chkItem).join("")}</ol></details>`
                : "";
            // Не встраиваем все видео разом: список записей, каждая открывается отдельно.
            const byTest = new Map();
            for (const f of files) {
                const parts = f.split("/"), test = parts.length > 1 ? parts[1] : "общее";
                if (!byTest.has(test)) byTest.set(test, []);
                byTest.get(test).push(f);
            }
            const row = (f) => {
                const name = f.split("/").pop(), kind = /\.(webm|mp4)$/i.test(name) ? "▶ видео" : /\.png$/i.test(name) ? "🖼 скриншот" : "⬇ трасса";
                const href = `/api/accept-trace?t=${encodeURIComponent(TOKEN)}&p=${encodeURIComponent(f)}`;
                const film = /\.zip$/i.test(name)
                    ? `<a class="rec" href="${href}" target="_blank" rel="noopener">🎞 кадры действий <small>без ожидания загрузки</small></a>`
                    : "";
                return `<a class="rec" href="${q(f)}" target="_blank" rel="noopener">${kind} <small>${h(name)}</small></a>` + film;
            };
            const body = [...byTest.entries()]
                .map(([test, fs2]) => `<section><h4>${h(test)}</h4>${fs2.map(row).join("")}</section>`)
                .join("\n");
            const style =
                "<style>body{background:#14161a;color:#e6e8eb;font:14px system-ui;padding:16px}" +
                "figure{margin:14px 0}" +
                "section{margin:12px 0;padding:8px 10px;border:1px solid #2a2f36;border-radius:8px}" +
                "h4{margin:4px 0 8px;font-size:13px;color:#c9ced6}" +
                ".rec{display:block;color:#8ab4ff;text-decoration:none;padding:3px 0}" +
                ".rec small{color:#8b929c}" +
                "figcaption{color:#9aa3ad;font-size:12px;margin-bottom:4px}" +
                ".chk{margin:10px 0 14px;padding:10px 12px;border:1px solid #2a3038;border-radius:8px;background:#171b21}" +
                ".chk summary{cursor:pointer;color:#c9ced6;font-weight:600}" +
                ".chk ol{margin:8px 0 0 18px;padding:0;color:#c9ced6}" +
                ".chk li{margin:5px 0;font-size:12.5px}" +
                ".chk .exp{color:#9aa3ad}</style>";
            res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            return res.end(
                "<!doctype html><meta charset=utf-8><title>Записи " + h(wave) + "</title>" +
                style +
                "<h3>" + h(wave) + ": записей " + files.length + "</h3>" +
                checkHtml +
                (body || "<p>Записей нет</p>"),
            );
        }
        const full = path.resolve(base, rel);
        if (!full.startsWith(path.resolve(base) + path.sep))
            return send(res, 403, { error: "путь вне записей" });
        let buf;
        try {
            buf = fs.readFileSync(full);
        }
        catch {
            return send(res, 404, { error: "нет такого файла" });
        }
        const ext = path.extname(full).toLowerCase();
        const type = ext === ".webm" ? "video/webm"
            : ext === ".mp4" ? "video/mp4"
                : ext === ".png" ? "image/png"
                    : ext === ".zip" ? "application/zip"
                        : "application/octet-stream";
        res.writeHead(200, { "content-type": type, "content-length": buf.length, "cache-control": "private, max-age=60" });
        return res.end(buf);
    }
    // Плеер приёмки: над/рядом с видео — чек-лист этой волны, чтобы смотреть и понимать, что проверять.
    if (req.method === "GET" && url.pathname === "/api/accept-video") {
        if (String(url.searchParams.get("t") || "") !== TOKEN)
            return send(res, 403, "нет токена", "text/plain; charset=utf-8");
        const rel = String(url.searchParams.get("p") || ""), base = path.resolve(DATA, "accept-rec"), full = path.resolve(base, rel);
        if (!full.startsWith(base + path.sep) || !fs.existsSync(full))
            return send(res, 404, "нет такого файла", "text/plain; charset=utf-8");
        const waveId = String(rel.split("/")[0] || "").toUpperCase();
        let recordings;
        const waves = (() => {
            try {
                const view = acceptPublic(VIEW);
                recordings = view.records;
                return view.waves || [];
            }
            catch {
                return [];
            }
        })();
        const w = waves.find((x) => {
            const key = String(x.key || "").toUpperCase(), title = String(x.title || "").toUpperCase();
            return key.includes(waveId) || title.includes(waveId) || "WV-" + String(x.tag || "") === waveId;
        });
        // Волна уже принята и ушла из accWaves — чек-лист всё равно берём из acceptance.json по номеру.
        const acc = Object.entries(S.acc || {}).find(([k, v]) => String(k).toUpperCase().includes(waveId) && v && (v.items || []).length);
        const tree = acc ? treeByKey(String(acc[0]).split("#")[0]) : null;
        const title = (w && w.title) || (tree ? waveId + " · " + (tree.title || tree.tag || "") : waveId);
        const items = (w && w.items && w.items.length ? w.items : acc ? acc[1].items : []) || [];
        const h = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
        const standUrl = PROJECT.accept.standUrl || PROJECT.release.stand.url || "";
        const autoText = (st) => st === "ok" ? "✓ прошло" : st === "bad" || st === "fail" ? "✗ упало" : st === "run" ? "… идёт" : "";
        const autoCls = (st) => st === "ok" ? "ok" : st === "bad" || st === "fail" ? "bad" : st === "run" ? "run" : "";
        let captions = {};
        try { captions = JSON.parse(fs.readFileSync(path.join(DATA, "accept-captions.json"), "utf8"))[waveId] || {}; }
        catch { /* У проекта нет своих коротких подписей. */ }
        const current = (recordings?.[waveId] || []).find(r => r.rel === rel)?.id;
        const itemHtml = (it) => {
            const st = it.how === "auto" ? it.auto?.st : it.state, cls = autoCls(st), where = String(it.where || "");
            const whereUrl = standLink(where, standUrl);
            const link = standRoute(whereUrl, Object.keys(standRoutes()))
                ? `<button class="open" data-to="${h(whereUrl)}">Открыть на стенде ↗</button>`
                : whereUrl ? `<a class="ai-w" href="${h(whereUrl)}" target="_blank" rel="noreferrer">Открыть на стенде ↗</a>` : "";
            const source = /^\[визуал (i\d+[a-z]?)\]/i.exec(it.todo || "")?.[1];
            return `<li id="${h(it.id)}" data-source="${h(source)}" class="ai ${cls} ${current === it.id ? "current" : ""}"><details><summary>
                <div class="ai-h"><b>${h(it.id)}</b><span class="chip">${it.how === "auto" ? "авто" : "руками"}</span>${autoText(st) ? `<span class="st ${cls}">${autoText(st)}</span>` : ""}</div>
                <span class="caption">${h(videoCaption(it, captions[it.id]))}</span></summary>
                ${where && !link ? `<div class="ai-w">${h(where)}</div>` : ""}
                ${it.todo ? `<div class="ai-t">${h(it.todo)}</div>` : ""}
                ${it.expect ? `<div class="ai-e"><span>должно быть:</span> ${h(it.expect)}</div>` : ""}
                ${it.auto && it.auto.title ? `<div class="ai-a">прогон: ${h(it.auto.title)}</div>` : ""}
            </details>${link}</li>`;
        };
        const src = "/api/accept-rec?t=" + encodeURIComponent(TOKEN) + "&p=" + encodeURIComponent(rel);
        const records = recordings?.[waveId] || [];
        if (loginRecording(path.dirname(full))) {
            const other = records.find(r => r.rel !== rel);
            if (other) {
                res.writeHead(302, { location: "/api/accept-video?t=" + encodeURIComponent(TOKEN) + "&p=" + encodeURIComponent(other.rel) });
                return res.end();
            }
            return send(res, 200, "В записи только экран входа. Для проверки задачи нужен новый прогон.", "text/plain; charset=utf-8");
        }
        const picker = records.length ? '<div class="speed"><select aria-label="Запись" id="picker"><option disabled hidden value="">Нет записи</option>' + records.map((r, i) => {
            const label = r.label ? h(r.label) : r.kind === "video" ? "Видео" : r.kind === "trace" ? "Кадры" : "Снимок";
            const href = "/api/accept-video?t=" + encodeURIComponent(TOKEN) + "&p=" + encodeURIComponent(r.rel);
            return `<option data-item="${h(r.id)}" data-named="${r.label ? "1" : ""}" data-kind="${h(r.kind)}" value="${h(href)}"
                ${r.rel === rel ? "selected" : ""}>${i+1} / ${records.length} · ${label} ${h(r.id)}</option>`;
        }).join("") + "</select></div>" : "";
        let media;
        if (rel.endsWith("trace.zip")) {
            const q = frameUrl(rel);
            const options = traceFrames(full).map(({f, cap}, i) => `<option value="${h(q(f))}">${i+1}. ${h(cap)}</option>`);
            media = options.length ? '<img id="still" alt="Кадр действия"><div class="speed"><button id="prev">←</button>' +
                '<select id="strip" aria-label="Кадр">' + options.join("") + '</select><button id="next">→</button></div>' :
                '<p class="hint">В этой записи нет кадров интерфейса.</p>';
        } else if (/\.png$/i.test(rel)) {
            media = `<img alt="Снимок экрана" src="${h(src)}">`;
        } else {
            media = "<video controls autoplay muted playsinline preload=\"metadata\" src=\"" + h(src) + "\"></video>" +
            '<div class="speed"><label for="speed">Скорость</label><select id="speed">' +
            '<option value="0.25">0,25×</option><option value="0.5" selected>0,5×</option><option value="0.75">0,75×</option><option value="1">1×</option></select>' +
            '<button id="back3">↶ 3 с</button></div>';
        }
        const style =
            "<style>body{margin:0;background:#0f1216;color:#e6e8eb;font:14px/1.45 system-ui,sans-serif}" +
            ".wrap{max-width:1500px;margin:0 auto;padding:18px}" +
            ".head{display:flex;gap:12px;align-items:flex-start;margin-bottom:14px}" +
            ".head h1{margin:0;font-size:20px;line-height:1.25}" +
            ".head .sub{color:#9aa3ad;font-size:12.5px;margin-top:3px}" +
            ".back{margin-left:auto;color:#8ab4ff;text-decoration:none;font-size:12.5px;white-space:nowrap}" +
            ".grid{display:grid;grid-template-columns:minmax(290px,365px) minmax(0,1fr);gap:18px;align-items:start}" +
            ".check{background:#171b21;border:1px solid #2a3038;border-radius:14px;padding:14px 16px;max-height:calc(100vh - 120px);overflow:auto;position:sticky;top:18px}" +
            ".check h2{margin:0 0 8px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#9aa3ad}" +
            ".check ol{list-style:none;margin:0;padding:0}" +
            ".ai{border-top:1px solid #262c35;padding:10px 0}" +
            ".ai summary,.tools summary{cursor:pointer}" +
            ".ai-h{display:inline-flex!important}" +
            ".caption{display:block;margin:3px 0 0 16px}" +
            ".current{background:#203044}" +
            "#media{color:#cbd5e1;text-align:center;min-height:80px}#media:only-child{padding:10px}" +
            ".tools{margin-top:12px;color:#aab8ca}" +
            ".speed{display:flex;align-items:center;gap:8px;padding:8px 12px;color:#cfdae8;background:#171b21}" +
            ".speed select,.speed button{font:inherit;color:inherit;background:#262c35;border:1px solid #485363;border-radius:6px;padding:3px 6px}" +
            ".speed button{margin-left:auto;cursor:pointer}" +
            ".ai:first-child{border-top:0}" +
            ".ai-h{display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:#9aa3ad}" +
            ".ai-h b{color:#e6e8eb;font-size:12px}" +
            ".chip{border:1px solid #2a3038;border-radius:999px;padding:1px 7px;font-size:10.5px}" +
            ".st.ok{color:#3fcf7d}.st.bad{color:#ff6b6f}.st.run{color:#6ea0ff}" +
            ".ai-w{font-size:11.5px;color:#9aa3ad;margin-top:3px;overflow-wrap:anywhere}" +
            ".ai-w a{color:#8ab4ff}" +
            ".open{color:#8ab4ff;background:none;cursor:pointer;padding:0;border:0;text-decoration:underline}" +
            ".player img{display:block;width:100%;object-fit:contain;max-height:70vh}.speed{flex-wrap:wrap}.speed select{max-width:100%}a.ai-w{color:#8ab4ff}" +
            ".ai-t{font-size:13.5px;margin-top:4px}" +
            ".ai-e{font-size:12.5px;margin-top:5px;background:#1c222a;border-left:2px solid #3fcf7d;padding:6px 8px;border-radius:6px}" +
            ".ai.bad .ai-e{border-left-color:#ff6b6f}.ai.run .ai-e{border-left-color:#6ea0ff}" +
            ".ai-e span{color:#9aa3ad}" +
            ".ai-a{font-size:11px;color:#7b828d;margin-top:4px}" +
            ".player{background:#000;border:1px solid #2a3038;border-radius:14px;overflow:hidden}" +
            ".player video{display:block;width:100%;max-height:calc(100vh - 185px);background:#000}" +
            ".hint{padding:8px 11px;color:#7b828d;font-size:11px;overflow-wrap:anywhere}" +
            ".muted{color:#7b828d}.raw{white-space:pre-wrap;color:#c9ced6;font-size:12.5px}" +
            "@media(max-width:900px){.grid{grid-template-columns:1fr}.check{position:static;max-height:none}.player video{max-height:none}}</style>";
        const pageScript = `<script>
const TOKEN = ${JSON.stringify(TOKEN)};
document.addEventListener("click", async (e) => {
    const b = e.target.closest(".open");
    if (!b) return;
    const old = b.textContent;
    b.disabled = true;
    b.textContent = "… открываю";
    try {
        const r = await fetch("/api/accept-stand-open", {
            method: "POST",
            headers: { "content-type": "application/json", "x-dash-token": TOKEN },
            body: JSON.stringify({ to: b.dataset.to }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "не открылось");
        b.textContent = "✓ запуск запрошен";
        setTimeout(() => { b.textContent = old; b.disabled = false; }, 2500);
    } catch (err) {
        b.textContent = old;
        b.disabled = false;
        alert(err.message);
    }
});
let speedValue = "0.5";
function bindMedia() {
const movie = document.querySelector("video");
if (movie) {
const speed = document.getElementById("speed");
speed.value = speedValue;
function applySpeed() { speedValue = speed.value; movie.defaultPlaybackRate = movie.playbackRate = Number(speed.value); }
speed.onchange = applySpeed;
applySpeed();
movie.addEventListener("loadedmetadata", applySpeed);
document.getElementById("back3").onclick = () => { movie.currentTime = Math.max(0, movie.currentTime - 3); };
 }

const strip = document.getElementById("strip");
if (strip) {
    const frames = Array.from(strip.options);
    const img = document.getElementById("still");
    const show = () => {
        img.src = strip.value;
        document.getElementById("prev").disabled = strip.selectedIndex === 0;
        document.getElementById("next").disabled = strip.selectedIndex === frames.length - 1;
    };
    strip.onchange = show;
    for (const [id, delta] of [["prev",-1],["next",1]]) {
        document.getElementById(id).onclick = () => { strip.selectedIndex += delta; show(); };
    }
    show();
}
 }
bindMedia();
const picker = document.getElementById("picker");
const media = document.getElementById("media");
const rows = Array.from(document.querySelectorAll("li.ai"));
const choices = Array.from(picker?.options || []).filter(o => o.value);
let request = 0;
async function selectRecord(option, row) {
    const seq = ++request;
    for (const item of rows) {
        item.classList.toggle("current", item === row);
        item.querySelector("details").open = item === row;
    }
    row?.scrollIntoView({block:"nearest"});
    if (picker) picker.value = option?.value || "";
    if (media.dataset.record === option?.value && option) return;
    media.dataset.record = "";
    media.textContent = option ? "Загрузка…" : "Для этого пункта нет записи";
    if (!option) return;
    try {
        const response = await fetch(option.value);
        const doc = new DOMParser().parseFromString(await response.text(), "text/html");
        if (seq !== request) return;
        const next = doc.getElementById("media");
        if (!response.ok || !next) throw Error();
        media.replaceChildren(...next.childNodes);
        media.dataset.record = option.value;
        history.replaceState(null, "", option.value);
        bindMedia();
    } catch {
        if (seq === request) media.textContent = "Не удалось загрузить запись";
    }
}
if (picker) {
    media.dataset.record = picker.value;
    picker.onchange = () => {
        const option = picker.selectedOptions[0];
        selectRecord(option, rows.find(r => r.id === option.dataset.item));
    };
}
for (const row of rows) row.querySelector("summary").onclick = event => {
    if (row.classList.contains("current")) return;
    event.preventDefault();
    const best = id => id && (choices.find(o => o.dataset.item === id && o.dataset.named) ||
        ["video","screenshot","trace"].map(kind => choices.find(o => o.dataset.item === id && o.dataset.kind === kind)).find(Boolean));
    selectRecord(best(row.id) || best(row.dataset.source), row);
};
</script>`;
        const body = "<!doctype html><html lang=\"ru\"><meta charset=utf-8><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
            "<title>" + h(title) + "</title>" + style + "<div class=\"wrap\">" +
            "<div class=\"head\"><div><h1>" + h(title) + "</h1><div class=\"sub\">" +
            (items.length ? "Чек-лист · " + items.length + " пунктов" : "Запись приёмки") +
            "</div></div><a class=\"back\" href=\"/\" target=\"_blank\" rel=\"noopener\">Диспетчерская ↗</a></div>" +
            "<div class=\"grid\"><section class=\"check\">" + "<h2>Что проверить</h2>" +
            (items.length
                ? "<ol>" + items.map(itemHtml).join("") + "</ol>"
                : w && w.raw
                  ? "<pre class=\"raw\">" + h(w.raw) + "</pre>"
                  : "<p class=\"muted\">Пункты чек-листа не найдены. Откройте панель приёмки — там отметки и вердикт.</p>") +
            "</section><section class=player>" + picker + '<div id="media">' + media + "</div></section></div></div>" + pageScript + "</html>";
        return send(res, 200, body, "text/html; charset=utf-8");
    }
    // Кадр из трассы Playwright: без загрузки страницы, только экшены — видно клики и открытия.
    if (req.method === "GET" && url.pathname === "/api/accept-frame") {
        if (String(url.searchParams.get("t") || "") !== TOKEN)
            return send(res, 403, { error: "нет токена" });
        const z = String(url.searchParams.get("z") || ""), f = String(url.searchParams.get("f") || "");
        const base = path.resolve(DATA, "accept-rec"), zip = path.resolve(base, z);
        if (!zip.startsWith(base + path.sep) || !/^resources\/page@[\w-]+\.jpeg$/.test(f) || !fs.existsSync(zip))
            return send(res, 404, { error: "нет кадра" });
        const r = spawnSync("unzip", ["-p", zip, f], { maxBuffer: 8 * 1024 * 1024 });
        if (r.status !== 0 || !r.stdout || !r.stdout.length)
            return send(res, 404, { error: "нет кадра" });
        res.writeHead(200, { "content-type": "image/jpeg", "content-length": r.stdout.length, "cache-control": "private, max-age=600" });
        return res.end(r.stdout);
    }
    // Кинолента трассы: кадры экшенов (клики, открытия) без ожидания загрузки.
    if (req.method === "GET" && url.pathname === "/api/accept-trace") {
        if (String(url.searchParams.get("t") || "") !== TOKEN)
            return send(res, 403, { error: "нет токена" });
        const z = String(url.searchParams.get("p") || ""), base = path.resolve(DATA, "accept-rec"), zip = path.resolve(base, z);
        if (!zip.startsWith(base + path.sep) || !zip.endsWith("trace.zip") || !fs.existsSync(zip))
            return send(res, 404, { error: "нет трассы" });
        const items = traceFrames(zip);
        const h = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
        const q = frameUrl(z);
        const body = items.map((x, i) => {
            const cap = h(x.cap);
            return `<figure><figcaption>${i + 1}. ${cap}</figcaption><a href="${q(x.f)}" target="_blank"><img loading="lazy" src="${q(x.f)}"></a></figure>`;
        }).join("\n");
        const style =
            "<style>body{background:#14161a;color:#e6e8eb;font:13px system-ui;padding:14px}" +
            "figure{margin:12px 0}" +
            "img{max-width:100%;border-radius:8px;border:1px solid #2a2f36}" +
            "figcaption{color:#9aa3ad;margin-bottom:4px}</style>";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(
            "<!doctype html><meta charset=utf-8><title>Кадры " + h(z) + "</title>" +
            style +
            "<h3>Кадры действий: " + items.length + "</h3>" +
            (body || "<p>Кадров нет</p>"),
        );
    }
    if (req.method === "GET" && url.pathname === "/api/shard")
        return send(res, 200, shardApi().pub());
    if (req.method === "GET" && url.pathname === "/api/shard-log") {
        const t = await shardApi().log(String(url.searchParams.get("f") || ""));
        return t === null ? send(res, 404, "нет такого лога", "text/plain; charset=utf-8") : send(res, 200, t, "text/plain; charset=utf-8");
    }
    if (req.method === "GET" && url.pathname === "/api/events")
        return sseOpen(req, res, VK);
    if (req.method === "GET" && url.pathname === "/api/workflow") {
        const want = url.searchParams.get("epic") || VIEW || "";
        const epics = loadEpics().epics.filter((e) => !want || e.id === want).map((e) => {
            const rows = workflowPlanRows(e);
            return { id: e.id, title: e.title || e.id, status: e.status || "", summary: workflowSummary(rows), rows };
        });
        return send(res, 200, { epics });
    }
    if (req.method === "GET" && url.pathname === "/api/skills") {
        return send(res, 200, { skills: skillCatalog(["claude", "codex"]) });
    }
    if (req.method === "GET" && url.pathname === "/api/lineage") {
        const epics = loadEpics().epics.map((e) => ({ id: e.id, title: e.title || e.id, slots: (e.slots || []).map((s) => ({ slot: s.slot })) }));
        const ag = Object.fromEntries([...agents.keys()].map((k) => [k, agentPublic(k)]));
        return send(res, 200, buildLineage({ epics, trees: TREES, jobs: jobList(), agents: ag }));
    }
    if(req.method==="GET" && url.pathname==="/api/efficiency"){
        const scenarios=TREES.filter(t=>t.kind==="slot"&&!t.archived).flatMap(t=>scenarioCards(t,scenarioFor(t.key),wave=>scenarioFor(t.key,wave),epicPaused(t.epic)));
        return send(res,200,{dry:DRY,rows:reports(DATA),slow:slowJobs(jobList()),scenarios});
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
        // Снимка ещё нет (первые секунды после запуска): сборку запускаем, но не ждём — страница покажет «запуск».
        if (!snapNow()) {
            rebuild();
            // 04.12: честный ответ вместо «booting: true» без подробностей — страница скажет, сколько идёт сборка
            // и не пора ли перезагрузиться (boot-rules.mjs)
            const b = rebuildState();
            return send(res, 200, { booting: true, now: Date.now(), boot: { ms: b.ms, since: b.since, phase: b.phase, running: b.running } });
        }
        const codexQuota = !DRY && [PROJECT.agent.runtime, ...Object.values(PROJECT.agent.runtimes || {})].includes("codex") ? runtime("codex").quota(proxyEnv()) : null;
        // Версия состояния не изменилась — короткий ответ: страница опрашивает часто, полное состояние тяжёлое.
        if (url.searchParams.get("ver") && Number(url.searchParams.get("ver")) === (stateVerNow() || 0))
            return send(res, 200, { unchanged: true, codexQuota, ver: stateVerNow() || 0, now: Date.now() });
        const { pl } = snapNow(), mine = (t) => !t.epic || t.epic === VIEW, trees = snapNow().trees.filter(mine);
        const running = new Set(jobList().filter((j) => j.status === "running").map((j) => j.tree));
        const jobsNow = jobsForState(), ctx = { inbox: inboxPublic(), reqs: testReqsPublic() };
        const tokens = await tokenStatsCached();
        ctx.usage = tokens.byKey;
        let balances;
        try { balances = tokenBudget?.snapshot(); }
        catch { balances = () => ({error:true}); }
        const decomposed=new Set(loadEpics().epics.filter(e=>e.decomposition).map(e=>e.id));
        const views = trees.map((t) => ({ ...t, ...treeView(t, ctx), running: running.has(t.key),
            budget: t.epic && balances ? balances(t.epic,t.wagon || t.wave,decomposed.has(t.epic)) : undefined,
            presets: t.presets || PRESETS[t.key] || [], defaultWave: t.wave, tokens: tokens.byKey[t.key] || null }));
        for (const t of views) {
            const offer=availableAttempt(t,t.budget);
            if (offer) t.reviewAttempt=digestKey(offer);
            t.stagingRoute = !!settings.stagingSlots?.includes(t.key);
            const work = engineerStatus(t.key);
            if (work?.slot === t.key) {
                t.engineer = work;
                t.next = {kind:"info",text:("Оркестратор " + work.phase + " · " + (work.findings.join(", ") || "разбор исключения"))};
                t.group = "work";
                continue;
            }
            if (!t.stagingRoute || running.has(t.key) || t.next?.act === "slotsync" || t.after?.some(k => !t.deps?.find(d => d.key === k)?.present)) continue;
            const d = routeDecision(t,t.budget);
            t.completion = d;
            if (d.reason && d.action!=="wait" && !agents.get(t.key)?.busy)
                t.next = {kind:d.action==="checks" || d.action==="engineer" ? "info" : "warn",text:d.reason};
        }
        const workingSlots = new Set(views.filter(t => t.group === "work").map(t => t.key));
        for (const card of ctx.inbox)
            if (card.kind === "relay" && isOrch(card.to) && workingSlots.has(card.tree)) card.background = true;
        return send(res, 200, {
            ...projectPublic(),
            now: Date.now(),
            hygiene: { ...hygieneNow },
            ver: stateVerNow() || 0,
            snapAgeSec: Math.round((Date.now() - snapNow().at) / 1000),
            pulse: { at: S.pulseAt || null, ageSec: S.pulseAt ? Math.round((Date.now() - S.pulseAt) / 1000) : null },
            uiVer: uiVer(),
            shard: enabled("machines") ? shardApi().summary() : null,
            relays: relays.slice(-8),
            relaySent: relaySentList().slice(-200),
            agents: Object.fromEntries(
                TREES.filter((t) => mine(t) && exists(t.path)).map((t) => [t.key, agentPublic(t.key)]),
            ),
            serverOnline: shardApi().slotOnline(),
            trees: views,
            gantt: ganttView(views, VIEW, ctx),
            pipeline: { ...pl, pushDeploys: !!PROJECT.release.prod.pushDeploys,
                guardsCurrent: PROJECT.stations.guards.filter(g => TASKS[g]).every(g => lastOk("orchestrator-staging", g, pl.stagingTree)) },
            tokens: { days: TOKEN_WINDOW_DAYS, total: tokens.total, byKey: Object.fromEntries(trees.map((t) => [t.key, tokens.byKey[t.key] || null])) },
            jobs: jobsNow.map((j) => {
                const p = publicJob(j);
                // у законченных прогонов служебные поля странице не нужны — ответ /api/state меньше
                if (FINAL.includes(j.status)) {
                    delete p.cmd;
                    if (j.task !== "deploy-staging") delete p.prog;
                    delete p.treeSha;
                    delete p.cleanAtStart;
                    delete p.waitReason;
                    delete p.profileLabel;
                }
                if (j.status === "fail") {
                    try {
                        p.advice = failAdvice(j);
                    } catch {}
                }
                return p;
            }),
            settings,
            drain: drainState(),
            activeEpic: VIEW,
            codexQuota,
            dry: DRY,
            epics: epicsPublic(VIEW),
            testReqs: ctx.reqs,
            inbox: ctx.inbox,
            orderHints: (snapNow() && snapNow().orderHints) || [],
            train: trainPublic(VIEW),
            flaky: flakyList(),
            stagingRed: stgRedMap(),
            accept: enabled("accept")
                ? {
                      ...acceptBrief(VIEW),
                      runnable: !!PROJECT.accept.run,
                      specGlob: PROJECT.accept.specGlob,
                      standUrl: PROJECT.accept.standUrl || PROJECT.release.stand.url,
                  }
                : null,
            reminders: enabled("accept") ? remindersPublic(url.searchParams.get("reminders") === "all" ? "" : VIEW) : [],
            fresh: Object.fromEntries(
                jobsNow
                    .filter((j) => j.status === "ok" && trees.some((t) => t.key === j.tree))
                    .map((j) => [
                        j.id,
                        jobFresh(
                            j,
                            trees.find((t) => t.key === j.tree),
                        ),
                    ]),
            ),
            tasks: tasksPublic(),
            queue: Object.fromEntries(Object.entries(queues).map(([k, q]) => [k, q.length])),
            digest: digestBrief(settings),
            stateCorrupt: corruptList(),
            retroTriage: enabled("retro") ? retroTriageBrief() : null,
            tg: enabled("tg") ? tgPublic() : null,
        });
    }
    // Сводка проекта: лёгкая, без снимка git и без токена. Её опрашивает хаб дома (scripts/dev/hub) — состояние процесса,
    // простаивает ли он (по ней хаб останавливает проект «по требованию») и сколько памяти держит.
    if (req.method === "GET" && url.pathname === "/api/summary")
        return send(res, 200, projectSummary());
    if (req.method === "GET" && url.pathname === "/api/monitor")
        return send(res, 200, {
            now: Date.now(),
            hosts: (() => {
                const l = { ...(shardApi().load() || {}) };
                delete l.local;
                return l;
            })(),
            mem: memState().v,
            sys: sysState(),
            stack: stackState(shardApi().pub()?.machines),
            procs: procRows(),
            slotUsage: slotUsageState(),
            serverOnline: shardApi().slotOnline(),
            hostHealth: shardApi().hostHealth(),
            sshGate: sshGateStats(),
            sseClients: sseClients.size,
        });
    if (req.method === "GET" && url.pathname === "/api/epic-progress") {
        const r = await epicProgressOp(url.searchParams.get("epic") || "", url.searchParams.get("hours") || 24);
        return send(res, r.code, r.body);
    }
    if (req.method === "GET" && url.pathname === "/api/dispatcher-agent")
        return send(res, 200, await dispatcherState());
    if (req.method === "GET" && url.pathname === "/api/retro") {
        const r = retroGet(url.searchParams.get("epic") || "");
        return send(res, r.code, r.body);
    }
    if (req.method === "GET" && url.pathname === "/api/slot-history") {
        const t = TREES.find(x=>x.key===url.searchParams.get("tree") && x.kind==="slot" && (!x.epic || x.epic===VIEW));
        if (!t) return send(res,404,{error:"Нет такого слота в эпике"});
        return send(res,200,slotHistory(t,jobList(),await historyTurns(),url.searchParams.get("count"),!!tokenBudget?.config(t.epic).flash));
    }
    if (req.method === "GET" && url.pathname === "/api/epic-journal") {
        const q = url.searchParams;
        const r = await epicJournalOp(q.get("epic") || "", {
            from: q.get("from") || 0,
            to: q.get("to") || Infinity,
            types: q.get("types") || "",
            limit: q.get("limit") || 2000,
            format: q.get("format") || "json",
        });
        return send(res, r.code, r.body);
    }
    if (req.method === "GET" && url.pathname === "/api/digest-stats")
        return send(res, 200, digestStats(settings));
    if (req.method === "GET" && url.pathname === "/api/accept-state")
        return send(res, 200, acceptPublic(url.searchParams.get("epic") || req.headers["x-dash-epic"] || ""));
    if (req.method === "GET" && url.pathname.startsWith("/api/job/")) {
        const j = jobList().find((x) => x.id === url.pathname.split("/").pop());
        return j ? send(res, 200, publicJob(j, true)) : send(res, 404, { error: "нет такого запуска" });
    }
    if (req.method === "GET" && url.pathname === "/api/graph")
        return send(res, 200, await graphData(VIEW));
    if (req.method === "GET" && url.pathname.startsWith("/api/log/")) {
        const id = url.pathname.split("/").pop();
        const from = Number(url.searchParams.get("from") || 0);
        const j = jobList().find((x) => x.id === id);
        if (!j)
            return send(res, 404, { error: "нет такого запуска" });
        const q = (k) => url.searchParams.get(k);
        // Два режима. С grep/max/to — кусок лога текстом для агента (ручка «⤷ Полный лог»), не больше 60 000 знаков.
        // Без них — дочитывание для страницы с байта from порциями до 400 КБ; next — откуда читать в следующий раз.
        if (q("grep") != null || q("max") != null || q("to") != null) {
            let all = "";
            try {
                all = await fs.promises.readFile(logPath(id), "utf8");
            }
            catch {
                return send(res, 404, "лога нет (логи старше 7 суток удаляются)", "text/plain; charset=utf-8");
            }
            const r = sliceLog(all, { grep: q("grep") || "", ctx: Number(q("ctx") || 2), from: Math.max(1, from || 1), to: Number(q("to") || 0), max: Math.min(60000, Number(q("max") || 6000)) });
            return send(res, 200, r.text + "\n", "text/plain; charset=utf-8");
        }
        let text = "", next = from;
        try {
            const fh = await fs.promises.open(logPath(id), "r");
            try {
                const size = (await fh.stat()).size;
                if (size > from) {
                    const buf = Buffer.alloc(Math.min(size - from, 400000));
                    await fh.read(buf, 0, buf.length, from);
                    text = buf.toString("utf8").replace(ANSI, "");
                    next = from + buf.length;
                }
            }
            finally {
                await fh.close();
            }
        }
        catch { }
        return send(res, 200, { text, next, status: j.status, job: publicJob(j) });
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/agent/") && url.pathname.endsWith("/events")) {
        const key = decodeURIComponent(url.pathname.split("/")[3]), since = Number(url.searchParams.get("since") || 0);
        if (!agentCwd(key))
            return send(res, 404, { error: "нет такого слота" });
        const a = agents.get(key), pub = agentPublic(key);
        // Первый запрос без живой ленты — прошлые реплики сессии с диска и свежие ответы ревьюера: чат не пустой после
        // перезапуска диспетчерской.
        // Пульт не берёт чужую сессию из папки репозитория: история — только его собственная.
        const sidOf = agentSession(key) || (isDesk(key) ? null : latestSession(agentCwd(key))) || {};
        const hist = since === 0 && (!a || !a.items.length) ? [...(await readHistory(agentCwd(key), sidOf.id)), ...recentNotes(key)] : [];
        return send(res, 200, { ...pub, items: a ? a.items.filter((x) => x.rev > since) : [], history: hist, err: a && a.dead ? a.lastErr || "" : "" });
    }
    if (req.method === "GET" && url.pathname === "/api/station") {
        const t0 = treeByKey(url.searchParams.get("tree") || ""), sid = url.searchParams.get("id") || "";
        if (!t0 || !exists(t0.path) || !STATIONS.some((x) => x.id === sid))
            return send(res, 404, { error: "нет такой станции" });
        if (!snapNow())
            await rebuild();
        const t = snapNow().trees.find((x) => x.key === t0.key) || t0;
        return send(res, 200, await stationInfo(t, sid));
    }
    if (req.method === "GET" && url.pathname === "/api/changes") {
        const t = treeByKey(url.searchParams.get("tree") || "");
        if (!t || !exists(t.path))
            return send(res, 404, { error: "нет такого слота" });
        const [br, work, branch, log] = await Promise.all([
            git(t.path, ["rev-parse", "--abbrev-ref", "HEAD"]),
            workChanges(t.path),
            branchChanges(t.path),
            git(t.path, ["log", "--format=%h%x09%s", "-6"]),
        ]);
        return send(res, 200, { branch: br.out, work, branch_files: branch, recent: log.out ? log.out.split("\n").map((l) => l.split("\t")) : [] });
    }
    if (req.method === "GET" && url.pathname === "/api/filediff") {
        const t = treeByKey(url.searchParams.get("tree") || ""), p = url.searchParams.get("path") || "", scope = url.searchParams.get("scope") === "branch" ? "branch" : "work";
        if (!t || !exists(t.path) || !safeRel(p))
            return send(res, 400, { error: "неверные параметры" });
        return send(res, 200, { text: await fileDiff(t.path, scope, p) });
    }
    if (req.method === "GET" && url.pathname === "/api/wagon-plan") {
        const key = url.searchParams.get("tree") || "", wave = String(url.searchParams.get("wave") || "").toUpperCase(), t = treeByKey(key);
        if (!t || !t.train)
            return send(res, 404, { error: "нет такого поезда" });
        const w = (t.wagons || []).find((z) => z.wave === wave);
        if (!w)
            return send(res, 404, { error: "в поезде нет вагона " + wave });
        const f = wagonPlanFile(t, wave);
        if (!f)
            return send(res, 404, { error: "файла плана " + wave + " нет" });
        let text = "";
        try {
            text = fs.readFileSync(f, "utf8");
        }
        catch (e) {
            return send(res, 500, { error: "план не читается: " + e.message });
        }
        return send(res, 200, { wave, title: w.title || "", after: w.after || [], file: f.split(path.sep).join("/"), text });
    }
    if (req.method === "GET" && url.pathname === "/api/annot") {
        const r = await annotGet(url.searchParams.get("tree") || "", url.searchParams.get("doc") || "plan");
        return send(res, r.code, r.body);
    }
    // Каталог настроек агента: харнесы, провайдеры и модели для окна настроек; чтение — без токена.
    if (req.method === "GET" && url.pathname === "/api/reliability") {
        const items = currentCases().flatMap(t => caseEntry(caseKey(t))?.items || []);
        const result = agentReport(DATA,localProfiles,items);
        if (feature("routes")) result.quota = quotaHealth(quotaState(null));
        result.factory = overview(agents.values(),jobList());
        return send(res,200,factory("redact") ? scrub(result) : result);
    }
    if (req.method === "GET" && url.pathname === "/api/agent-settings")
        return send(res, 200, agentSettingsCatalog());
    // бэклог сам различает чтение и запись и сам проверяет токен на записи — поэтому до общей проверки ниже
    if (url.pathname === "/api/backlog")
        return backlogHttp(req, res, { send, readBody, token: TOKEN, gate: () => null });
    // ───────────────────────────── изменения (POST с токеном страницы) ─────────────────────────────
    if (req.method !== "POST")
        return send(res, 404, { error: "нет такого адреса" });
    // Токен новый при каждом запуске сервера и есть только в index.html, которую отдаёт этот же сервер: запрос со страницы
    // чужого сайта его не знает. После перезапуска старая вкладка получает 403 и просьбу обновиться.
    if (req.headers["x-dash-token"] !== TOKEN)
        return send(res, 403, { error: "нет токена запуска: обновите страницу" });
    const b = await readBody(req);
    if (VK)
        for (const f of ORCH_ALIAS_FIELDS)
            if (b[f] === "orchestrator") {
                if (amb)
                    return send(res, 409, { error: amb });
                b[f] = VK;
            }
    // 04.12: пауза эпика — полный запрет операций. Отказ стоит до маршрутов и отвечает 409 с причиной: страница
    // показывает её тостом, а не молча ничего не делает. Снятие работы (стоп, отмена, пауза) не блокируется никогда.
    {
        const why = pauseBlocked(url.pathname, b, req, url);
        if (why)
            return send(res, 409, { error: why, paused: true });
    }
    // Сухой режим (пробный экземпляр на копии данных): имитация влива для проверок страницы, а из настоящих мутаций —
    // только те, что не трогают git, агентов и прогоны.
    if (DRY && url.pathname === "/api/dry/merge-sim") {
        const t = snapNow() && snapNow().trees.find((x) => x.key === String(b.key || "") && x.kind === "slot");
        if (!t)
            return send(res, 404, { error: "нет такого слота в снимке" });
        const keys = markMergedNow({
            task: "merge",
            status: "ok",
            endedAt: Date.now(),
            steps: [{ cmd: "git", args: ["merge", "--no-ff", t.branch] }],
            mergeSha: /^[0-9a-f]{40}$/.test(String(b.sha || "")) ? { [t.branch]: String(b.sha) } : {},
        });
        return send(res, 200, { keys, message: keys.length ? "влив сымитирован: " + keys.join(", ") : "впереди staging ничего — отмечать нечего" });
    }
    if (
        DRY &&
        url.pathname !== "/api/drain" &&
        !(url.pathname === "/api/epic" && b.op === "activate") &&
        !(url.pathname === "/api/accept" && ["item", "verdict", "comment"].includes(String(b.op))) &&
        !["/api/annot", "/api/ownerq-answer", "/api/retro"].includes(url.pathname)
    )
        return send(res, 403, { error: "сухой режим: это действие в пробном экземпляре не выполняется" });
    if (url.pathname === "/api/dispatcher-agent") {
        const r = b.op === "send" ? dispatcherSend(b.text) : b.op === "run" ? await dispatcherRunNow({ force: b.force === true }) : { code: 400, body: { error: "op: send или run" } };
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/retro") {
        const r = await retroStart(String(b.epic || ""), { by: "кнопка", force: !!b.force });
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/shard/limits") {
        const api = shardApi();
        if (!api.updateLimits) return send(res, 409, {error:"Модуль машин выключен"});
        let limits;
        try { limits = api.updateLimits(b); }
        catch (e) { return send(res, 400, {error:e.message}); }
        logEvent("machine.limits", {machine:b.id, limits});
        pumpAll();
        return send(res, 200, {ok:true, limits});
    }
    if (url.pathname === "/api/shard") {
        try {
            if (b.op === "pause" || b.op === "resume") {
                const api = shardApi();
                if (typeof api[b.op] !== "function") return send(res, 409, {error:"Полный прогон не настроен"});
                const result = await api[b.op](b.runId);
                return send(res, result.ok ? 200 : 409, result);
            }
            if (b.op === "start" || b.op === "prep" || b.op === "rerun") {
                const r = await shardApi().start({ prepOnly: b.op === "prep", rerunRed: b.op === "rerun" });
                const fallback = b.op === "prep" ? "подготовка машин начата" : b.op === "rerun" ? "перепрогон красных частей начат" : "прогон начат";
                return send(res, 200, { ...r, message: r.error ? "" : r.message || fallback, error: r.error || "" });
            }
            if (b.op === "cancel")
                return send(res, 200, { ...(await shardApi().cancel()), message: "остановлено" });
            if (b.op === "forget") {
                if (typeof shardApi().forget !== "function")
                    return send(res, 400, { error: "историю полного прогона чистить нечем: это не полный прогон" });
                const r = await shardApi().forget();
                if (r.ok === false)
                    return send(res, 409, { error: r.error });
                return send(res, 200, { ...r, message: "история полного прогона очищена: " + (r.count || 0) });
            }
            if (b.op === "clean") {
                const r = await shardApi().clean();
                const parts = Object.entries(r).map(([k, v]) => k + (v && v.ok ? ": " : " ✗: ") + String(v && v.log != null ? v.log : v).replace(/\n/g, " · "));
                return send(res, 200, { message: parts.join("  |  ") || "чистить нечего" });
            }
            if (b.op === "check") {
                const r = await shardApi().check();
                return send(res, 200, { message: Object.entries(r).map(([k, v]) => k + (v && v.ok ? ": " : " ✗: ") + String(v && v.log != null ? v.log : v).replace(/\n/g, " · ")).join("  |  ") });
            }
            return send(res, 400, { error: "op: start, prep, rerun, cancel, forget, clean или check" });
        }
        catch (e) {
            return send(res, 409, { error: e.message });
        }
    }
    // После любой мутации (кроме предпросмотра проверок) — новый снимок и новая версия состояния: страница увидит
    // результат нажатия, не дожидаясь планового обхода. preflight ничего не меняет — лишний снимок не нужен.
    if (url.pathname !== "/api/preflight")
        res.on("finish", () => {
            kick();
            bumpVer("post:" + url.pathname.slice(5));
        });
    if (url.pathname === "/api/review-attempt") {
        const key=String(b.tree || "");
        if (!tokenBudget || !VIEW || treeByKey(key)?.epic!==VIEW || !b.attempt)
            return send(res,409,{error:"Проверьте эпик и слот ревью"});
        let added;
        try {
            const t=await rebuildOne(key);
            const offer=t?.epic===VIEW && availableAttempt(t,tokenBudget.status(VIEW,t.wagon || t.wave));
            if (!offer || digestKey(offer)!==b.attempt) return send(res,409,{error:"Попытка уже добавлена или условия ревью изменились. Обновите страницу."});
            added=tokenBudget.renewReview(offer);
        } catch(e) { return send(res,409,{error:e.message}); }
        retryDeferredResults(key).catch(e=>console.error("возврат замечаний после продления:",e.message));
        const note=added.flash && added.astra ? "Добавлено по одной попытке Flash и Astra" : "Добавлена попытка "+(added.flash ? "Flash" : "Astra");
        return send(res,200,{ok:true,message:note+". Автопоезд продолжит работу."});
    }
    if (url.pathname === "/api/run" && b.task === "review") {
        if (!enabled("review"))
            return send(res, 404, { error: "модуль «review» выключен" });
        try {
            return send(res, 200, publicJob(await startReview(String(b.tree || ""), !!b.force)));
        }
        catch (e) {
            return send(res, 400, { error: e.message });
        }
    }
    if (url.pathname === "/api/run") {
        if (Array.isArray(b.specs) && b.fam) {
            const a = suiteRunArgs(String(b.fam), b.specs.map(String).slice(0, 400));
            b.task = a.task;
            b.input = a.input;
        }
        const tree = treeByKey(b.tree), task = TASKS[b.task];
        if (!tree || !task || !exists(tree.path))
            return send(res, 400, { error: "неизвестный слот или задача" });
        if (task.input && !INPUT_RE.test(String(b.input || "")))
            return send(res, 400, { error: `нужен ввод: ${task.input.label}` });
        if (!b.force && factory("proof") && tree.kind === "slot") {
            const current = snapNow()?.trees.find(t => t.key === tree.key);
            if (deferRegression(current,b.task,task.input ? String(b.input || "") : ""))
                return send(res,409,{ error:"Регрессия ждёт успешных проверок плана. Для диагностики доступен принудительный запуск." });
        }
        let steps;
        if (task.dynamic) {
            steps = await task.dynamic(tree.path);
            if (!steps)
                return send(res, 200, { notNeeded: true, label: task.label, message: "Сборка не нужна: ветка не меняет областей со сборкой." });
        }
        else
            steps = [stepOfTask(task, tree.path, b.input)];
        // Тот же прогон уже ждёт в очереди — отдаём его, а не ставим второй (двойное нажатие, кнопка и автопоезд разом).
        {
            const dup = jobList().find((j) => j.tree === tree.key && j.task === b.task && (j.input || "") === String(task.input ? b.input || "" : "") && ["queued", "waiting"].includes(j.status));
            if (dup)
                return send(res, 200, { ...publicJob(dup), duplicate: true });
        }
        // Ворота прогона (без force): после коммита волны код заморожен; прогон не нужен, если на этом же коде он уже
        // зелёный или дважды красный (runGate); из набора берутся только незелёные спеки (narrowBySuites).
        if (!b.force) {
            const inp = task.input ? String(b.input || "") : "",
                fpNow = await codeFp(tree.path, true),
                who =
                    (tree.tag || tree.key) +
                    ": «" +
                    task.label +
                    (inp ? " " + inp.slice(0, 60) + (inp.length > 60 ? "…" : "") : "") +
                    "» — ";
            // Сборка лежит вне Git. Утрата её выходов не меняет отпечаток исходников.
            const needsDist = (DIST_TASKS.has(b.task) || b.task==="build") && snapNow()?.trees.find(t=>t.key===tree.key)?.buildNeeded;
            const missingBuild = tree.kind==="slot" && !tree.readOnly && !tree.archived &&
                ((needsDist && buildStampOf(tree.key,tree.path)?.fp!==fpNow) ||
                (packageCheck(b.task) && !(await packageReadiness({dir:tree.path})).ready));
            const frozen = !missingBuild && !NO_GATE.has(b.task) && frozenAfterCommit(tree.key, fpNow, b.task, inp);
            if (frozen)
                return send(res, 200, { gated: true, label: task.label, message: who + "не запускаю: " + frozen });
            // Один и тот же набор приходит и списком спек, и фильтром: сравниваем по спекам. Что уже зелёное на
            // нынешнем коде или уже в работе — второй раз не ставим, а из набора оставляем только недостающее
            // (02.12.2026: 18 спек ехали дважды за 23 с под разными строками ввода).
            if (!missingBuild) {
                const plan = specsPlan(tree, b.task, inp, { cur: await curSnapOf(tree).catch(() => null) });
                if (plan && !plan.todo.length)
                    return send(res, 200, { gated: true, label: task.label, message: who + "не запускаю: все спеки этого ввода уже зелёные на нынешнем коде или уже в работе" });
                if (plan && plan.todo.length < plan.all.length) {
                    const run = suiteRunArgs(SUITE_FAM[b.task], plan.todo), tk = run && TASKS[run.task];
                    if (tk) {
                        const job = await enqueue({
                            treeKey: tree.key,
                            cwd: tree.path,
                            label: tk.label,
                            taskId: run.task,
                            input: tk.input ? run.input : "",
                            lane: tk.lane,
                            profile: b.profile,
                            steps: [stepOfTask(tk, tree.path, run.input)],
                            extra: { by: BY_PAGE + " (только незелёные спеки)" },
                        });
                        return send(res, 200, { ...publicJob(job), narrowed: true, message: who + "только незелёные спеки: " + plan.todo.length + " из " + plan.all.length });
                    }
                }
            }
            const g = runGate({
                jobs: jobList(),
                tree: tree.key,
                task: b.task,
                input: inp,
                fp: fpNow,
                manualTypecheck: b.manualTypecheck === true && tree.kind === "slot" && !tree.readOnly && !tree.archived,
                dist: DIST_TASKS.has(b.task),
                missingBuild,
                covers: (k) => jobCovers(k, { task: b.task, input: inp }),
                realFail,
                inherited: (k) => onlyStagingRed(k.id),
                freshOk: (k) => {
                    const tt = snapNow() && snapNow().trees.find((x) => x.key === tree.key);
                    return !!tt && tt.fp === fpNow && jobFresh(k, tt) === "ok";
                },
            });
            if (!g.run)
                return send(res, 200, { gated: true, label: task.label, job: g.job ? publicJob(g.job) : null, message: who + "не запускаю: " + g.why });
            const nr = !missingBuild && narrowBySuites(tree.key, b.task, inp, fpNow);
            if (nr && nr.skip)
                return send(res, 200, { gated: true, label: task.label, message: who + "не запускаю: " + nr.why });
            if (nr && nr.runs) {
                const out = [];
                for (const r of nr.runs) {
                    const tk = TASKS[r.task];
                    out.push(
                        await enqueue({
                            treeKey: tree.key,
                            cwd: tree.path,
                            label: tk.label,
                            taskId: r.task,
                            input: tk.input ? r.input : "",
                            lane: tk.lane,
                            profile: b.profile,
                            steps: [stepOfTask(tk, tree.path, r.input)],
                            extra: { by: BY_PAGE + " (только незелёные)" },
                        }),
                    );
                }
                return send(res, 200, {
                    ...publicJob(out[0]),
                    narrowed: true,
                    message:
                        who +
                        "только незелёные спеки: " +
                        nr.n +
                        " из " +
                        nr.total +
                        (out.length > 1 ? ", частями: " + out.length : ""),
                });
            }
        }
        // Ввод не совпал ни с одной спекой — прогон вернул бы «нет тестов», и это легко принять за зелёное.
        if (task.input && specAware(b.task) && taskSpecMatches(tree.path, b.task, b.input) === 0)
            return send(res, 200, {
                notNeeded: true,
                label: task.label,
                message:
                    (tree.tag || tree.key) +
                    ": по вводу «" +
                    b.input +
                    "» в ветке нет ни одной спеки задачи «" +
                    task.label +
                    "» — прогон дал бы «нет тестов». Красный тест ещё не написан или ввод неверен.",
            });
        const job = await enqueue({
            treeKey: tree.key,
            cwd: tree.path,
            label: task.label,
            taskId: b.task,
            input: task.input ? b.input : "",
            lane: task.lane,
            profile: b.profile,
            steps,
            extra: { by: BY_PAGE },
        });
        return send(res, 200, publicJob(job));
    }
    if (url.pathname === "/api/run-staging") {
        const task = TASKS[b.task];
        if (!task)
            return send(res, 400, { error: "задача — одна из: " + Object.keys(TASKS).join(", ") });
        if (task.input && !INPUT_RE.test(String(b.input || "")))
            return send(res, 400, { error: `нужен ввод: ${task.input.label}` });
        const job = await enqueue({
            treeKey: "orchestrator-staging",
            cwd: MAIN,
            label: task.label + " · staging",
            taskId: b.task,
            input: task.input ? String(b.input) : "",
            lane: task.lane,
            profile: b.profile,
            steps: [stepOfTask(task, MAIN, b.input)],
            extra: { by: BY_PAGE },
        });
        return send(res, 200, publicJob(job));
    }
    if (url.pathname === "/api/run-staging-guards") {
        const ids = PROJECT.stations.guards.filter((id) => TASKS[id] && !TASKS[id].input);
        if (!ids.length)
            return send(res, 400, { error: "у проекта нет гардов без ввода (stations.guards или задачи с gate: true)" });
        const out = [];
        for (const id of ids)
            out.push(
                await enqueue({
                    treeKey: "orchestrator-staging",
                    cwd: MAIN,
                    label: TASKS[id].label + " · staging",
                    taskId: id,
                    lane: TASKS[id].lane,
                    profile: b.profile,
                    steps: [stepOfTask(TASKS[id], MAIN)],
                    extra: { by: BY_PAGE },
                }),
            );
        return send(res, 200, { ...publicJob(out[0]), jobs: out.map((j) => j.id), message: "Гарды на staging поставлены: " + ids.map((id) => TASKS[id].label).join(", ") });
    }
    if (url.pathname === "/api/cancel") {
        const j = jobList().find((x) => x.id === b.id);
        if (!j)
            return send(res, 404, { error: "нет такого запуска" });
        logEvent("job.cancel", { id: j.id, tree: j.tree, status: j.status, by: BY_PAGE });
        // В очереди — просто снять. Ждущий и идущий — отметка cancelled: итог запишет сам раннер, когда процесс выйдет;
        // удалённый прогон сначала снимается на машине, потом гасится местный процесс связи с ней.
        if (j.status === "queued") {
            for (const q of Object.values(queues)) {
                const i = q.indexOf(j);
                if (i >= 0)
                    q.splice(i, 1);
            }
            j.status = "cancelled";
            j.endedAt = Date.now();
            save();
        }
        else if (j.status === "waiting")
            j.cancelled = true;
        else if (j.status === "running") {
            j.cancelled = true;
            save();
            kick(50);
            if (j.runOn)
                await shardApi().slotCancel(j.id, j.runOn).catch(() => { });
            killJobProcs(j.id);
        }
        return send(res, 200, { ok: true });
    }
    if (url.pathname.startsWith("/api/agent/")) {
        const op = url.pathname.split("/")[3], key = String(b.key || ""), cwd = agentCwd(key);
        if (!cwd)
            return send(res, 404, { error: "нет такого слота" });
        if (op === "start") {
            const a = await startAgent(key, { resume: !!b.resume, model: String(b.model || "").replace(/[^a-z0-9.\-]/gi, "") });
            return send(res, 200, agentPublic(key));
        }
        // Стартовое сообщение слота: готовый файл из папки промптов, иначе собранное из персоны и плана волны.
        if (op === "prompt") {
            const f = fs.existsSync(PROMPTS_DIR) ? fs.readdirSync(PROMPTS_DIR).find((x) => x.includes(key)) : null;
            if (f)
                return send(res, 200, { text: fs.readFileSync(path.join(PROMPTS_DIR, f), "utf8") });
            const g = genSlotPrompt(key);
            return g ? send(res, 200, { text: g, generated: true }) : send(res, 404, { error: "файла промпта нет" });
        }
        let a = agents.get(key);
        if (op === "send") {
            // Новый слот не стартует поверх перегруженной проверки: работа встаёт в очередь и поднимется сама,
            // когда очередь приёмки/ручных пунктов спадёт. Сообщения уже живому агенту не трогаем.
            if (!a || a.dead) {
                const cap = verificationCapacityNow();
                if (cap && !cap.ok)
                    return send(res, 202, { waiting: true, why: cap.why, message: cap.why });
            }
            const byDispatcher = b.from === "dispatcher";
            const text0 = String(b.text || "").trim();
            if (!text0)
                return send(res, 400, { error: "пустое сообщение" });
            // Сообщение от окна диспетчерской помечается: агент не должен принять его за слово владельца (коммит, влив).
            const text = byDispatcher && !/^\[Диспетчерская/.test(text0) ? "[Диспетчерская, не слово владельца]\n" + text0 : text0;
            const operationId = b.operationId;
            if (feature("attempts") && operationId) {
                if (typeof operationId !== "string" || !/^[a-z0-9._:-]{1,128}$/i.test(operationId))
                    return send(res,400,{error:"Неверный ID операции"});
                const old = lookup(DATA,key,operationId);
                if (old) {
                    if (old.wave !== waveOfAgent(key) || old.inputHash !== digestKey(text) || old.kind !== (byDispatcher ? "user" : "owner"))
                        return send(res,409,{error:"Под этим ID уже было другое задание"});
                    if (old.state !== "returned") return send(res,409,{error:"Операция уже выдавалась. Состояние " + old.state, attempt:old.attempt});
                    return send(res,200,{...agentPublic(key),duplicate:true,operationId});
                }
            }
            if (feature("attempts") && waveOfAgent(key) && (a?.busy || a?.operation || a?.switching || operationPending(DATA,key)))
                return send(res,409,{ error:"Дождитесь завершения хода слота" });
            // При отказе сохранить и карточку запуска, и вопросы. Выдачу регистрируем только после приёма текста.
            a = await sendUserText(key, text, { operationId, owner: !byDispatcher, by: byDispatcher ? "dispatcher" : "", model: String(b.model || "").replace(/[^a-z0-9.\-]/gi, "") });
            logEvent(byDispatcher ? "dispatcher.message" : "owner.message", { key, chars: text.length, brief: brief(text) });
            // Сообщение в чате запускает слот. Открытые вопросы закрывает ответ с идентификатором карточки.
            if (!byDispatcher && a.turnKind !== "discussion") {
                const n0 = inboxCards().length;
                keepCards((x) => !(x.tree === key && x.kind === "slotstart"));
                if (inboxCards().length !== n0)
                    saveInbox();
            }
            // Режим «без владельца» включается и выключается словами в чате («я тут»), не только переключателем.
            if (!byDispatcher) {
                const au = autoOwnerToggle(text);
                if (au !== null) {
                    settings.autoOwnerUntil = au;
                    saveJson(SETTINGS_FILE, settings);
                    logEvent("auto.owner.mode", { on: au > 0, until: au });
                    push(a, {
                        id: "auo-" + a.rev,
                        t: "status",
                        text: au
                            ? "Режим «без владельца» включён до " +
                              new Date(au).toLocaleString("ru-RU", {
                                  day: "2-digit",
                                  month: "2-digit",
                                  hour: "2-digit",
                                  minute: "2-digit",
                              }) +
                              ": вопросы владельцу получают рекомендованный ответ (кроме денег, прав и прода). Выключить — «я тут»."
                            : "Режим «без владельца» выключен.",
                    });
                }
            }
            if (!byDispatcher && isOrch(key)) {
                const off = ownerStopsMergeWaits(key, text);
                if (off.length)
                    push(a, { id: "mwoff-" + a.rev, t: "status", text: "Ожидание ВЛИТЬ снято словом владельца: " + off.join(", ") + "." });
            }
            return send(res, 200, agentPublic(key));
        }
        if (op === "model") {
            const r = setAgentModel(key, String(b.model || "").replace(/[^a-z0-9.\-]/gi, ""));
            return send(res, 200, { ok: true, message: r.live ? "Модель " + r.model + ": со следующего сообщения" : "Агент не запущен: модель «" + r.model + "» возьмётся при запуске" });
        }
        if (!a || a.dead)
            return send(res, 409, { error: "агент не запущен" });
        if (op === "perm") {
            if (!answerPermission(key, b.reqId, { allow: !!b.allow }))
                return send(res, 404, { error: "запрос уже закрыт" });
            return send(res, 200, agentPublic(key));
        }
        if (op === "interrupt") {
            interruptAgent(key);
            return send(res, 200, agentPublic(key));
        }
        if (op === "stop") {
            stopAgent(a, "кнопка: остановить агента");
            return send(res, 200, agentPublic(key));
        }
        return send(res, 400, { error: "неизвестная операция" });
    }
    if (url.pathname === "/api/agent-report") {
        const j = jobList().find((x) => x.id === b.id);
        if (!j)
            return send(res, 404, { error: "нет такого запуска" });
        if (["queued", "waiting", "running"].includes(j.status))
            return send(res, 409, { error: "прогон ещё идёт" });
        const t = treeByKey(j.tree) || TREES[0], key = isOrch(b.to) || b.to === "orchestrator" ? orchOfKey(t.key) : t.key;
        if (!agentCwd(key))
            return send(res, 404, { error: "у слота нет папки" });
        // Слоту отчёт уходит пачкой (sendBatch: итоги нескольких прогонов одним сообщением, повторно — нельзя);
        // оркестратору и отчёт о сжатии базовой линии — сразу этим текстом.
        const text = buildReport(j, { to: key, record: !b.preview && (isOrch(key) || j.note === "baseline-shrunk") });
        if (b.preview)
            return send(res, 200, { text, key });
        if (!isOrch(key) && j.note !== "baseline-shrunk") {
            if (j.reported)
                return send(res, 409, {
                    error:
                        "этот прогон уже отправлен агенту" +
                        (j.reportedAt
                            ? " в " +
                              new Date(j.reportedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
                            : ""),
                });
            const r = await sendBatch(t.key, [j.id]);
            return send(res, r.code, r.code === 200 ? { ...agentPublic(t.key), key: t.key, batched: r.body.batched } : r.body);
        }
        j.reported = true;
        j.reportedAt = Date.now();
        j.reportedVia = "button";
        save();
        let a = agents.get(key);
        if (!a || a.dead)
            a = await ensureAgent(key);
        deliver(a, text, "report", { by: "button" });
        return send(res, 200, { ...agentPublic(key), key });
    }
    if (url.pathname === "/api/slot-stop") {
        const key = String(b.tree || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(key))
            return send(res, 400, { error: "неверный слот" });
        const done = [];
        const a = agents.get(key);
        if (a && !a.dead) {
            stopAgent(a, "кнопка: остановить агента");
            done.push("агент остановлен (сессия сохранена)");
        }
        if (b.cancelJobs) {
            let n = 0;
            for (const j of jobList().filter((x) => x.tree === key && ["running", "queued", "waiting"].includes(x.status))) {
                if (j.status === "queued") {
                    for (const q of Object.values(queues)) {
                        const i = q.indexOf(j);
                        if (i >= 0)
                            q.splice(i, 1);
                    }
                    j.status = "cancelled";
                    j.endedAt = Date.now();
                }
                else {
                    j.cancelled = true;
                    if (j.status === "running") {
                        if (j.runOn)
                            shardApi().slotCancel(j.id, j.runOn).catch(() => { });
                        killJobProcs(j.id);
                    }
                }
                n++;
            }
            if (n) {
                save();
                done.push("прогонов отменено: " + n);
            }
        }
        if (enabled("win-desktop"))
            for (const w of ((slotUsageState() || {}).windows || []).filter((x) => x.slot === key)) {
                await closeWindow(w.hwnd).catch(() => { });
                done.push("окно редактора закрывается (несохранённое редактор спросит сам)");
            }
        setTimeout(sampleMachine, 1500);
        return send(res, 200, { ok: true, message: done.length ? done.join("; ") : "у слота нечего останавливать" });
    }
    if (url.pathname === "/api/autochain") {
        const key = String(b.tree || "");
        if (!treeByKey(key))
            return send(res, 404, { error: "нет такого слота" });
        if (b.on === false || b.on === true) {
            const off = { ...(settings.autoTrainOff || {}) };
            if (b.on)
                delete off[key];
            else {
                off[key] = Date.now();
                manualChain.delete(key);
            }
            settings.autoTrainOff = off;
            saveJson(SETTINGS_FILE, settings);
            logEvent("autochain.toggle", { tree: key, on: b.on });
            if (!b.on)
                return send(res, 200, { ok: true, on: false, message: "Автопоезд ветки выключен: станции, коммит, влив и поезд — вручную" });
        }
        // Кнопка владельца: забыть, какие станции автопоезд уже ставил на этой ветке, и прогнать его один раз для этой
        // волны без изменения глобальной настройки settings.autoTrain.
        for (const k of [...autoRan])
            if (k.startsWith(key + "|chain|"))
                autoRan.delete(k);
        startManualChain(key, "кнопка владельца").catch((e) => console.error("автопоезд:", e.message));
        if (settings.stagingSlots?.includes(key))
            return send(res,200,{ok:true,message:"Автопоезд проверит станции и при полном допуске вольёт ветку в локальный staging."});
        return send(res, 200, { ok: true, message: "Автопоезд пошёл с первой непройденной станции; доедет до коммита (если автокоммит включён), влив — за вами" });
    }
    if (url.pathname === "/api/train-wagon") {
        const t = snapNow() && snapNow().trees.find((x) => x.key === String(b.tree || ""));
        if (!t || !t.train)
            return send(res, 404, { error: "нет такого поезда" });
        const wave = String(t.head || ""), w = (t.wagons || []).find((z) => z.wave === wave);
        if (!w)
            return send(res, 409, { error: "в очереди нет вагонов — все влиты в staging" });
        if (b.wave && String(b.wave).toUpperCase() !== wave)
            return send(res, 409, { error: "вагоны идут по очереди: следующий — " + wave + " (порядок меняется перетаскиванием в очереди)" });
        if (w.state === "wait" && !b.force)
            return send(res, 409, { error: "вагон " + wave + " ждёт " + (w.waitFor || []).join(", ") + " — запустить в обход: в окне вагона «Запустить сейчас»" });
        if (t.issued === wave)
            return send(res, 409, { error: "вагон " + wave + " уже у агента поезда" });
        const r = await issueWagon(t, wave, { by: "кнопка владельца" });
        return send(res, r.ok ? 200 : 409, r.ok ? { ok: true, message: r.why } : { error: r.why });
    }
    if (url.pathname === "/api/order-wagons") {
        const t = snapNow() && snapNow().trees.find((x) => x.key === String(b.tree || ""));
        if (!t || !t.train)
            return send(res, 404, { error: "нет такого поезда" });
        const waves = (Array.isArray(b.waves) ? b.waves : []).map((w) => String(w).toUpperCase()).filter((w) => /^WV-[0-9]{4}$/.test(w));
        if (!waves.length)
            return send(res, 400, { error: "нет списка вагонов" });
        // Порядок пишет команда реестра epic.mjs (одна реализация на страницу и оркестратора), затем реестр перечитывается.
        const r = await epicOrderWagons(t.tag, waves, t.epic || "");
        if (r.status !== 0)
            return send(res, 409, { error: (r.stderr || r.stdout || "epic.mjs order-wagons не сработал").trim().split(/\r?\n/).pop() });
        logEvent("train.order", { tree: t.key, waves });
        try {
            applyEpics();
            await rebuildOne(t.key);
        }
        catch (e) {
            console.error("порядок депо, пересборка:", e.message);
        }
        return send(res, 200, { ok: true, message: (r.stdout || "").trim() || "порядок депо обновлён" });
    }
    if (url.pathname === "/api/slot-archive") {
        {
            const t0 = snapNow() && snapNow().trees.find((x) => x.key === String(b.tree || ""));
            if (t0 && t0.train && (t0.wagons || []).some((w) => w.state !== "staging"))
                return send(res, 409, {
                    error:
                        "у поезда остались невлитые вагоны (" +
                        t0.wagons
                            .filter((w) => w.state !== "staging")
                            .map((w) => w.wave)
                            .join(", ") +
                        ") — поезд живёт до закрытия эпика, в архив нельзя",
                });
        }
        const r = await archiveSlotOp(String(b.tree || ""));
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/merge-wait") {
        const t = treeByKey(String(b.slot || ""));
        if (!t || t.kind !== "slot")
            return send(res, 404, { error: "нет такого слота" });
        if (b.op !== "cancel")
            return send(res, 400, { error: "op: cancel" });
        return send(res, 200, { ok: true, message: cancelMergeWait(t.key, "владелец") ? t.tag + ": ожидание влива снято, слово владельца по нему погашено" : t.tag + ": ожидания влива нет" });
    }
    if (url.pathname === "/api/slot-sync") {
        const t = treeByKey(String(b.tree || ""));
        if (!t || t.kind !== "slot" || !exists(t.path))
            return send(res, 404, { error: "нет такого слота" });
        const tt = { ...t, ...((snapNow() && snapNow().trees.find((x) => x.key === t.key)) || {}) };
        const r = await syncSlot(tt, { ffOnly: false, why: "кнопка владельца" });
        kick();
        syncReport(tt, r);
        if (r.ok)
            return send(res, 200, { ok: true, message: t.tag + ": " + r.text });
        if (r.dirty && r.dirty.length)
            return send(res, 409, {
                error:
                    t.tag +
                    ": в слоте незакоммиченные правки в файлах, которые правит и staging (" +
                    r.dirty.slice(0, 3).join(", ") +
                    "): влив не начат, агент получил просьбу закоммитить",
            });
        if (r.conflict)
            return send(res, 409, { error: t.tag + ": конфликт с staging в " + r.conflict.length + " файл(ах) — влив откатан, агент получил список: " + r.conflict.slice(0, 4).join(", ") });
        return send(res, 409, { error: t.tag + ": " + (r.skip || r.fail) });
    }
    if (url.pathname === "/api/slot-reset") {
        const r = await slotReset({ key: String(b.tree || ""), to: String(b.to || "staging"), dry: b.dry === true, by: b.by === "epic.mjs" ? "epic.mjs reset-slot" : "кнопка владельца" });
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/slot-start") {
        const key = String(b.tree || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(key))
            return send(res, 400, { error: "неверный слот" });
        const ws = path.join(WT, "_workspaces", (isOrch(key) ? "orchestrator" : key) + ".code-workspace"), dir = isOrch(key) ? (treeByKey(key) || {}).path : path.join(WT, key);
        const target = fs.existsSync(ws) ? ws : dir && fs.existsSync(dir) ? dir : null;
        if (!target)
            return send(res, 404, { error: "нет ни файла окна, ни папки слота" });
        spawn("code", [JSON.stringify(target)], { shell: true, detached: true, stdio: "ignore", windowsHide: true }).unref();
        setTimeout(sampleMachine, 4000);
        return send(res, 200, { ok: true, message: "окно открывается: " + path.basename(target) });
    }
    if (url.pathname === "/api/kill") {
        const pid = Number(b.pid), p = procRows().find((x) => x.pid === pid);
        if (!p)
            return send(res, 404, { error: "процесса уже нет в списке — обновите страницу" });
        // pid берётся только из списка монитора с отметкой killable: страница не может остановить произвольный процесс
        if (!p.killable || pid === process.pid)
            return send(res, 409, { error: "этот процесс останавливать нельзя" });
        await killPid(pid);
        const a = [...agents.values()].find((x) => x.proc && x.proc.pid === pid);
        if (a) {
            a.stopping = true;
        }
        setTimeout(sampleMachine, 600);
        return send(res, 200, { ok: true, killed: p.name + " " + pid });
    }
    if (url.pathname === "/api/reminders") {
        const r = await remindersOp(b);
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/accept") {
        const r = await acceptOp(b, String(req.headers["x-dash-epic"] || ""));
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/stand-checklist") {
        const t0 = treeByKey(String(b.tree || ""));
        if (!t0 || !agentCwd(t0.key))
            return send(res, 404, { error: "нет такого слота" });
        if (!snapNow())
            await rebuild();
        const t = snapNow().trees.find((x) => x.key === t0.key) || t0;
        let a = agents.get(t.key);
        if (!a || a.dead)
            a = await ensureAgent(t.key);
        if (a.busy)
            return send(res, 409, { error: "агент сейчас отвечает — дождитесь конца ответа" });
        // capture — следующий ответ агента перехватит приёмка как чек-лист (accept.mjs captureReply), а не передача
        a.capture = { kind: "stand-checklist", tree: t.key, branch: t.branch, startRev: a.rev };
        deliver(a, STAND_ASK, "accept", { by: "dispatcher" });
        return send(res, 200, { ...agentPublic(t.key), key: t.key });
    }
    // Подготовка к перезапуску (restart-dashboard.mjs): новые прогоны и передачи не начинаются, ответ — занят ли сервер.
    // Агент, который больше 5 минут ждёт разрешения, перезапуск не держит: человек может не ответить вовсе.
    if (url.pathname === "/api/drain") {
        const busyJobs = jobList().filter((j) => ["running", "waiting"].includes(j.status)).map((j) => ({ id: j.id, task: j.task, tree: j.tree, status: j.status }));
        for (const t of TREES) if (engineerStatus(t.key)?.slot === t.key)
            busyJobs.push({id:"разбор "+t.key,task:"exception",tree:t.key,status:"running"});
        const permStuck = (a) => a.pending.size > 0 && Date.now() - (a.permAt || 0) > 5 * 60e3;
        const busyAgents = [...agents.values()].filter((a) => !a.dead && (a.busy || a.pending.size) && !permStuck(a)).map((a) => ({ key: a.key, pending: a.pending.size }));
        const fr = (() => {
            try {
                const p = shardApi().pub(), r = p && (p.run || p);
                return r && ["prep", "running"].includes(r.status) ? { id: r.id || "", status: r.status } : null;
            }
            catch {
                return null;
            }
        })();
        if (fr)
            busyJobs.push({ id: "полный прогон " + fr.id, task: "shard", tree: "staging", status: fr.status });
        const idle = !busyJobs.length && !busyAgents.length;
        // Проверка и захват окна — в одном обороте цикла, без паузы работающего эпика.
        if (b.on && b.ifIdle && !idle)
            return send(res, 200, { drain: drainState(), idle, busyJobs, busyAgents, queued: jobList().filter(j => j.status === "queued").length });
        const was = !!drainState();
        if (b.on) {
            if (!drainState()) {
                setDrain({ since: Date.now(), by: String(b.by || "restart").slice(0, 60) });
                console.log("подготовка к перезапуску:", drainState().by);
            }
        }
        else if (drainState()) {
            setDrain(null);
            console.log("подготовка к перезапуску снята");
            pumpAll();
            for (const to of new Set(inboxCards().filter((x) => x.kind === "relay" && x.queued).map((x) => x.to)))
                drainQueued(to);
        }
        if (was !== !!drainState())
            logEvent("drain", { on: !!b.on, by: String(b.by || "restart").slice(0, 60) });
        return send(res, 200, { drain: drainState(), idle: !busyJobs.length && !busyAgents.length, busyJobs, busyAgents, queued: jobList().filter((j) => j.status === "queued").length });
    }
    // Безопасный перезапуск с кнопки: tools/restart-dashboard.mjs отдельным процессом — дождаться конца полного прогона,
    // подготовка (drain), дождаться конца задач, перезапуск; новый сервер стартует без подготовки и поднимает агентов сам.
    // Под службой systemd процессу нужен запуск вне группы службы: DASH_RESTART_SPAWN="systemd-run --user --collect --quiet".
    if (url.pathname === "/api/restart") {
        if (DRY)
            return send(res, 200, { ok: false, message: "сухой режим: перезапуск не запускается" });
        if (safeRestart.pid && Date.now() - safeRestart.at < 120 * 60e3 && pidAlive(safeRestart.pid))
            return send(res, 200, { ok: false, message: "безопасный перезапуск уже идёт (pid " + safeRestart.pid + ", журнал restart.log в папке данных)" });
        const by = String(b.by || "страница").slice(0, 60), waitMin = Number(b.waitMin) || 0;
        const [cmd, args] = restartSpawnArgs({ node: process.execPath, script: path.join(HERE, "..", "..", "..", "tools", "restart-dashboard.mjs"),
            prefix: process.env.DASH_RESTART_SPAWN || "", reason: "безопасный перезапуск (" + by + ")", waitMin });
        const log = fs.openSync(path.join(DATA, "restart.log"), "a");
        let c;
        try {
            c = spawnChild(cmd, args, { cwd: path.join(HERE, "..", "..", ".."), detached: true, stdio: ["ignore", log, log], env: process.env, windowsHide: true });
        }
        finally {
            try {
                fs.closeSync(log);
            }
            catch { /* уже закрыт */ }
        }
        c.on("error", (e) => console.error("безопасный перезапуск:", e.message));
        c.unref();
        Object.assign(safeRestart, { pid: c.pid || 0, at: Date.now() });
        logEvent("restart.safe", { by, pid: c.pid || 0, cmd: [cmd, ...args].join(" ").slice(0, 300) });
        return send(res, 200, { ok: true, pid: c.pid || 0, message: "Безопасный перезапуск начат: жду конца полного прогона и задач, потом перезапуск. Журнал — restart.log в папке данных." });
    }
    if (url.pathname === "/api/relay") {
        logEvent("relay.button", { from: String(b.from || ""), to: String(b.to || ""), force: b.force === true });
        // Маршрут зовёт только кнопка страницы над блоком в чате: передача подписывается «кнопкой владельца».
        const r = await doRelay(String(b.from || ""), String(b.to || ""), String(b.text || ""), b.force === true, b.force === true, "owner");
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/annot") {
        try {
            const r = await annotPost(b);
            return send(res, r.code, r.body);
        }
        catch (e) {
            return send(res, e.code || 500, { error: e.message });
        }
    }
    if (url.pathname === "/api/ownerq-answer") {
        try {
            const r = await ownerAnswer(String(b.tree || ""), String(b.text || ""), b.id ? String(b.id) : "");
            return send(res, r.code, r.body);
        }
        catch (e) {
            return send(res, 500, { error: e.message });
        }
    }
    if (url.pathname === "/api/inbox") {
        const op = String(b.op || ""), id = String(b.id || "");
        if (op === "send") {
            const it = inboxCards().find((x) => x.id === id);
            logEvent("relay.button", { id, kind: it ? it.kind : "", from: it ? it.tree || "" : "", to: it ? it.to || "" : "" });
            const r = await inboxSend(id, true, "owner");
            return send(res, r.code, r.body);
        }
        if (op === "dismiss") {
            keepCards((x) => x.id !== id);
            saveInbox();
            return send(res, 200, { ok: true });
        }
        return send(res, 400, { error: "op: send или dismiss" });
    }
    if (url.pathname === "/api/agent-settings") {
        // Запись в конфиг проекта: рантайм, бинарник и модели; прокси не трогается. Неверный патч — 400 с текстом.
        try {
            return send(res, 200, saveAgentSettings(b));
        }
        catch (e) {
            return send(res, 400, { error: e.message });
        }
    }
    if (url.pathname === "/api/epic-agent") {
        // настройки агента конкретного эпика: свои харнесы и модели ролей поверх конфига проекта
        try {
            return send(res, 200, setAgentEpicAgent(b.epic, b));
        }
        catch (e) {
            return send(res, 400, { error: e.message });
        }
    }
    if (url.pathname === "/api/slot-model") {
        // модель конкретного слота: сравнить модели на тестовых слотах, не меняя модель роли
        try {
            return send(res, 200, setAgentSlotModel(b.slot, b.model, b.runtime));
        }
        catch (e) {
            return send(res, 400, { error: e.message });
        }
    }
    if (url.pathname === "/api/settings") {
        // ночной режим: autoOwner — вкл/выкл, autoOwnerHours — срок в часах от сейчас (без него — 12 ч; 0 — выключить)
        if (typeof b.autoOwner === "boolean" || b.autoOwnerHours !== undefined) {
            settings.autoOwnerUntil = b.autoOwner === false ? 0 : autoOwnerUntil(b.autoOwnerHours);
            logEvent("auto.owner.mode", { on: settings.autoOwnerUntil > 0, until: settings.autoOwnerUntil, hours: b.autoOwnerHours ?? null, via: "settings" });
        }
        if (typeof b.autoCommit === "boolean")
            settings.autoCommit = b.autoCommit;
        if (typeof b.autoMerge === "boolean") {
            settings.autoMerge = b.autoMerge;
            logEvent("merge.auto.toggle", { on: b.autoMerge });
        }
        if (typeof b.autoSyncConflict === "boolean") {
            settings.autoSyncConflict = b.autoSyncConflict;
            logEvent("slot.sync.auto.toggle", { on: b.autoSyncConflict });
        }
        if (typeof b.autoResults === "boolean")
            settings.autoResults = b.autoResults;
        if (typeof b.autoTrain === "boolean")
            settings.autoTrain = b.autoTrain;
        if (typeof b.fullPermissions === "boolean")
            settings.fullPermissions = b.fullPermissions;
        logEvent("settings", { by: BY_PAGE, ...b });
        if (typeof b.selfCommit === "string" && ["word", "station", "free"].includes(b.selfCommit))
            settings.selfCommit = b.selfCommit;
        if (typeof b.commitTrailer === "string")
            settings.commitTrailer = b.commitTrailer.replace(/\r/g, "").slice(0, 300);
        for (const k of ["modelOrch", "modelSlot", "modelBacklog", "modelRetro"])
            if (typeof b[k] === "string")
                settings[k] = b[k].replace(/[^a-z0-9.\-]/gi, "") || (k === "modelBacklog" || k === "modelRetro" ? "" : DEFAULT_MODEL[k === "modelOrch" ? "orch" : "slot"]);
        if (typeof b.retroAuto === "boolean")
            settings.retroAuto = b.retroAuto;
        if (typeof b.tgBot === "boolean") {
            settings.tgBot = b.tgBot;
            if (enabled("tg"))
                tgSettingsChanged();
        }
        saveJson(SETTINGS_FILE, settings);
        return send(res, 200, { ok: true, settings });
    }
    if (url.pathname === "/api/hygiene") {
        const keep = settings.keepWorktrees;
        if (b.op === "run") {
            if (hygieneNow.running)
                return send(res, 409, { error: "уборка уже идёт" });
            hygieneNow.running = true;
            // План строится до фоновой уборки: если `git worktree list` упал, флаг нельзя оставлять поднятым, иначе
            // кнопка навсегда отвечает «уборка уже идёт» до перезапуска сервера.
            let p;
            try {
                p = await hygieneRefresh({ keep });
            }
            catch (e) {
                hygieneNow.running = false;
                throw e;
            }
            logEvent("hygiene.run", { extra: p.extra.length, by: BY_PAGE });
            const active = (w) => {
                const matches = (dir) => dir && insidePath(dir, w.p);
                const jobs = jobList().some((j) => ["queued", "waiting", "running"].includes(j.status)
                    && (matches(j.cwd) || matches(treeByKey(j.tree)?.path)));
                const live = [...agents.values()].some((a) => !a.dead && (matches(a.cwd) || matches(agentCwd(a.key))));
                const registry = loadEpics().epics.some((e) => e.status !== "closed" && !e.repo
                    && (matches(e.orch?.path) || (e.slots || []).some((s) => matches(path.join(WT, s.slot)))));
                return jobs || live || registry;
            };
            hygieneRun(p, { isActive: active }).then((r) => {
                logEvent("hygiene.done", { removed: r.removed, branches: r.branches, stashed: r.stashed, failed: r.failed });
                return hygieneRefresh({ keep });
            }).catch((e) => console.error("уборка папок:", e.message)).finally(() => {
                hygieneNow.running = false;
                kick();
            });
            return send(res, 200, { ok: true, message: "Убираю " + p.extra.length + " лишних папок слотов: занятые и несохранённые папки, а также все ветки остаются. Займёт несколько минут." });
        }
        const p = await hygieneRefresh({ keep });
        // Чужие или неподтверждённые копии — только чтобы показать: уборка их не трогает.
        const view = (w) => ({ path: w.p, branch: w.br, ahead: w.ahead });
        return send(res, 200, { total: p.total, extra: p.extra.map(view), foreign: p.foreign.map((w) => ({ ...view(w), why: w.own })) });
    }
    if (url.pathname === "/api/agent-commit") {
        const r = await agentCommit(String(b.tree || ""));
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/commit") {
        const t = treeByKey(String(b.tree || ""));
        if (!t || !exists(t.path))
            return send(res, 404, { error: "нет такого слота" });
        const msg = String(b.message || "").trim(), paths = Array.isArray(b.paths) ? b.paths.map(String) : [];
        // Коммит со страницы: только явно выбранные файлы, которые git сейчас считает изменёнными, без похожих на секреты,
        // не в staging/main; git commit --only — в коммит не попадёт то, что агент успел добавить в индекс сам.
        if (msg.length < 5 || msg.length > 2000)
            return send(res, 400, { error: "сообщение коммита: от 5 до 2000 знаков" });
        if (!paths.length || paths.length > 600 || !paths.every(safeRel))
            return send(res, 400, { error: "не выбраны файлы" });
        const br = (await git(t.path, ["rev-parse", "--abbrev-ref", "HEAD"])).out;
        if (!br || ["staging", "main", "HEAD"].includes(br))
            return send(res, 409, { error: `в ветку «${br || "?"}» коммитить отсюда нельзя` });
        const work = await workChanges(t.path), known = new Set(work.map((f) => f.path));
        const unknown = paths.filter((p) => !known.has(p));
        if (unknown.length)
            return send(res, 409, { error: "файлы уже не числятся изменёнными: " + unknown.slice(0, 3).join(", ") + ". Обновите список." });
        if (factory("proof")) await protect(DATA,t.path);
        const bad = paths.filter((p) => SENSITIVE.test(p) || (factory("proof") && guardedPath(p)));
        if (bad.length)
            return send(res, 409, { error: "похоже на секреты, не коммичу: " + bad.slice(0, 3).join(", ") });
        const full = withTrailer(msg);
        const job = await enqueue({ treeKey: t.key, cwd: t.path, label: `Коммит в ${br}`, taskId: "commit", lane: "ops", extra: { pipeline: true, commitFiles: paths.length }, steps: [
                { cmd: "git", args: ["add", "--", ...paths], show: `git add -- (${paths.length} файлов поимённо)`, cwd: t.path },
                { cmd: "git", args: ["commit", "--only", "-m", full, "--", ...paths], show: `git commit --only -m "${msg.split("\n")[0].slice(0, 80)}" -- (${paths.length} файлов)`, cwd: t.path },
                { cmd: "git", args: ["log", "-1", "--stat", "--format=%h %s"], show: "git log -1 --stat", cwd: t.path },
            ] });
        return send(res, 200, publicJob(job));
    }
    if (url.pathname === "/api/stage") {
        const tree = treeByKey(b.tree);
        if (
            !tree ||
            !exists(tree.path) ||
            !STATIONS.some((s) => s.id === b.stage) ||
            (b.value !== undefined && ![true, false, null].includes(b.value)) ||
            (b.value === undefined && typeof b.note !== "string")
        )
            return send(res, 400, { error: "неизвестный слот или станция" });
        const br = (await withGitPriority(() => git(tree.path, ["rev-parse", "--abbrev-ref", "HEAD"]))).out;
        const k = `${tree.key}|${br}`;
        if (PROJECT.stations.beforeBuild.includes(b.stage) && b.value !== undefined)
            return send(res, 409, {error:"Эта станция закрывается результатом проверки текущего кода"});
        if (b.stage === "review" && b.value === true && snapNow()?.trees?.find(t => t.key === tree.key)?.reviewProofIssue)
            return send(res, 409, { error: "Нужен независимый отчёт. Откройте станцию «Ревью» для повторного запуска." });
        const stamp = b.stage === "review" && b.value === true ? await manualReviewStamp(tree.path) : "";
        if (b.stage === "review" && b.value === true && (!stamp || b.reviewStamp !== stamp))
            return send(res, 409, { error: "Дифф изменился или недоступен. Откройте текущий дифф и проверьте его снова." });
        const needsCodeStamp = b.value === true && codeBoundStage(b.stage);
        const codeStamp = needsCodeStamp ? await codeFp(tree.path, true) : "";
        if (needsCodeStamp && (!codeStamp || b.codeStamp !== codeStamp))
            return send(res, 409, { error: "Код изменился или недоступен. Откройте проверку заново." });
        markStage(k, b.stage, b.value, b.note, stamp, codeStamp);
        logEvent("stage.mark", { tree: tree.key, stage: b.stage, value: b.value ?? null, note: !!b.note, by: BY_PAGE });
        if (b.stage === "review" && b.value === true && autoTrainActive(tree.key))
            setTimeout(() => autoChain(tree.key, "ревью принято вручную").catch((e) => console.error("автопоезд:", e.message)), 1500);
        await withGitPriority(() => rebuildOne(tree.key)).catch(() => { });
        // Если в это время шла полная сборка снимка, она могла взять отметку до нажатия и затереть её — пересобрать
        // слот ещё раз после неё.
        {
            const inflight = rebuildingNow();
            if (inflight)
                inflight.then(() => withGitPriority(() => rebuildOne(tree.key))).catch(() => { });
        }
        return send(res, 200, { ok: true });
    }
    if (url.pathname === "/api/force") {
        const j = jobList().find((x) => x.id === b.id && (x.status === "waiting" || (x.status === "queued" && x.waitReason)));
        if (!j)
            return send(res, 404, { error: "запуск ничего не ждёт" });
        j.force = true;
        j.waitReason = "";
        logEvent("job.force", { id: j.id, tree: j.tree });
        pumpAll();
        return send(res, 200, { ok: true });
    }
    if (url.pathname === "/api/provision") {
        const x = slotOf(String(b.tree || ""));
        if (!x)
            return send(res, 404, { error: "нет такого слота в активном эпике" });
        const lastUp = [...jobList()].reverse().find((j) => j.task === "slot-up" && j.tree === x.slot);
        if (!slotMissing(x) && (!lastUp || lastUp.status === "ok"))
            return send(res, 409, { error: "слот уже подготовлен: папка есть, подготовка прошла" });
        if (jobList().some((j) => j.task === "slot-up" && j.tree === x.slot && ["queued", "waiting", "running"].includes(j.status)))
            return send(res, 409, { error: "подготовка уже идёт" });
        return send(res, 200, publicJob(await enqueueProvision(x)));
    }
    if (url.pathname === "/api/epic" && b.op === "close") {
        const id = String(b.id || ""), r = await closeEpicOp(id, { force: !!b.force });
        if (r.code === 200 && enabled("retro") && settings.retroAuto !== false) {
            const rt = await retroStart(id, { by: "закрытие эпика", force: true }).catch((e) => ({ code: 500, body: { error: e.message } }));
            r.body.retro = rt.body.retro || null;
            r.body.retroMsg = rt.body.message || rt.body.error || "";
        }
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/epic") {
        const op = String(b.op || ""), id = String(b.id || "");
        // 04.12: пауза и плей вкладки эпика. Пауза сразу останавливает то, что уже идёт (агенты, прогоны, карточки),
        // а не только запрещает новое: иначе «нажал паузу» означало бы «дождись, пока доработает».
        if (op === "activate" && process.env.DASH_FACTORY) {
            const check = await preflightFactory();
            if (!check.ok) return send(res,409,{error:check.errors.join(". ")});
        }
        if (op === "pause" || op === "resume") {
            const r = setEpicPaused(id, op === "pause", { by: String(b.by || "вкладка эпика") });
            if (r.code === 200) epicStateChanged();
            if (r.code === 200 && op === "pause") {
                const f = await freezeEpic(id, { why: "эпик на паузе" });
                r.body.frozen = f;
                r.body.message = r.body.message + " · " + freezeSummary(f);
            }
            return send(res, r.code, r.body);
        }
        const r =
            op === "activate"
                ? activateEpic(id)
                : op === "archive"
                  ? setEpicStatus(id, "closed")
                  : op === "restore"
                    ? setEpicStatus(id, "open")
                    : { code: 400, body: { error: "op: activate, pause, resume, archive или restore" } };
        return send(res, r.code, r.body);
    }
    if (url.pathname === "/api/rebuild") {
        fpLast.clear();
        graphCaches.clear();
        buildCache.clear();
        redCache.clear();
        for (const t of TREES)
            touchSnap(t.key);
        await rebuild();
        return send(res, 200, { ok: true });
    }
    // Догнать удалённый staging: только в чистой основной папке на staging; разошлись — merge --no-ff, иначе перемотка.
    if (url.pathname === "/api/sync-staging") {
        const br = (await git(MAIN, ["rev-parse", "--abbrev-ref", "HEAD"])).out;
        if (br !== "staging")
            return send(res, 409, { error: "основная папка не на staging (сейчас " + br + ")" });
        const st = (await git(MAIN, ["status", "--porcelain", "--untracked-files=no"])).out;
        if (st)
            return send(res, 409, { error: "в основной папке есть изменения отслеживаемых файлов: сначала разберитесь с ними" });
        await git(MAIN, ["fetch", REMOTE], 60000);
        const [behind, ahead] = pairs((await git(MAIN, ["rev-list", "--left-right", "--count", UP_STAGING + "...staging"])).out);
        if (!behind)
            return send(res, 200, { ok: true, message: "локальный staging уже содержит " + UP_STAGING });
        const steps = ahead
            ? [
                  {
                      cmd: "git",
                      args: ["merge", "--no-ff", UP_STAGING, "-m", "merge: " + UP_STAGING + " в локальный staging"],
                      show:
                          "git merge --no-ff " +
                          UP_STAGING +
                          " (ветки разошлись: своих " +
                          ahead +
                          ", чужих " +
                          behind +
                          ")",
                      cwd: MAIN,
                  },
              ]
            : [
                  {
                      cmd: "git",
                      args: ["merge", "--ff-only", UP_STAGING],
                      show: "git merge --ff-only " + UP_STAGING + " (перемотка на " + behind + ")",
                      cwd: MAIN,
                  },
              ];
        const job = await enqueue({
            treeKey: "orchestrator-staging",
            cwd: MAIN,
            label: ahead ? "Слить " + UP_STAGING + " в локальный staging" : "Догнать " + UP_STAGING,
            taskId: "sync-staging",
            lane: "ops",
            steps,
            extra: { pipeline: true },
        });
        return send(res, 200, { ok: true, id: job.id, message: (ahead ? "Слияние" : "Перемотка") + " поставлено: " + job.id + (enabled("release") ? ". Пуш staging — при выкате стенда." : "") });
    }
    if (url.pathname === "/api/fetch") {
        const r = await git(MAIN, ["fetch", REMOTE], 60000);
        return send(res, r.ok ? 200 : 500, { ok: r.ok, message: r.err || REMOTE + " обновлён" });
    }
    if (url.pathname === "/api/order") {
        try {
            setOrder(String(b.a || ""), String(b.b || ""), b.op === "none" ? "none" : "after");
        }
        catch (e) {
            return send(res, 400, { error: e.message });
        }
        dropSnap();
        kick();
        return send(res, 200, { ok: true });
    }
    if (url.pathname === "/api/train") {
        if (b.op === "start" && !enabled("trains"))
            return send(res, 404, { error: "поезда выключены в настройках проекта" });
        if (b.op === "start") {
            try {
                const j = await trainStart(viewOf(req, url));
                return send(res, 200, {
                    ok: true,
                    job: publicJob(j),
                    message:
                        "Поезд: " +
                        trainNow()
                            .keys.map((k) => treeByKey(k).tag)
                            .join(" + ") +
                        " — проверка на staging + все вместе поставлена",
                });
            }
            catch (e) {
                return send(res, 400, { error: e.message });
            }
        }
        if (b.op === "stop") {
            if (trainNow()) {
                for (const r of trainNow().runs) {
                    const j = jobList().find((x) => x.id === r.id);
                    if (j && ["queued", "waiting", "running"].includes(j.status)) {
                        if (j.status === "queued") {
                            for (const q of Object.values(queues)) {
                                const i = q.indexOf(j);
                                if (i >= 0)
                                    q.splice(i, 1);
                            }
                            j.status = "cancelled";
                            j.endedAt = Date.now();
                        }
                        else {
                            j.cancelled = true;
                            if (j.status === "running") {
                                if (j.runOn)
                                    shardApi().slotCancel(j.id, j.runOn).catch(() => { });
                                killJobProcs(j.id);
                            }
                        }
                    }
                }
                markTrain({ status: "stopped" });
                saveTrain();
                save();
            }
            return send(res, 200, { ok: true });
        }
        if (b.op === "merge") {
            const v = await trainValid();
            if (!v.ok)
                return send(res, 409, { error: v.why });
            const pl = await pipelineState(), sf = pl.stagingFolder;
            if (sf.branch !== "staging" || sf.dirtyTracked)
                return send(res, 409, { error: "основная папка не на staging или в ней изменения" });
            for (const k of v.keys) {
                const t = await treeState(treeByKey(k));
                if (t.dirtyTracked)
                    return send(res, 409, { error: t.tag + ": появились незакоммиченные изменения" });
            }
            const steps = trainLandingSteps(v);
            const job = await enqueue({
                treeKey: "orchestrator-staging",
                cwd: MAIN,
                label: "Влить поездом: " + v.keys.map((k) => treeByKey(k).tag).join(" + "),
                taskId: "merge",
                lane: "ops",
                steps,
                extra: { pipeline: true, trainMerge: trainNow().id },
            });
            markTrain({ status: "merging", mergeJob: job.id });
            saveTrain();
            return send(res, 200, publicJob(job));
        }
        // Отметить вагон влитым вручную (влив сделан мимо диспетчерской): sha обязан быть в истории staging.
        if (b.op === "landed") {
            const x = treeByKey(String(b.key || "")), wave = normWave(b.wave), sha = String(b.sha || "").trim();
            if (!x || !isTrain(x))
                return send(res, 400, { error: "нет такого поезда" });
            if (!wave || !(x.wagons || []).some((z) => z.wave === wave))
                return send(res, 400, { error: "в поезде " + x.tag + " нет вагона " + (wave || b.wave) });
            if (!/^[0-9a-f]{7,40}$/.test(sha))
                return send(res, 400, { error: "sha влива — 7–40 hex" });
            const anc = await git(MAIN, ["merge-base", "--is-ancestor", sha, "staging"], 30000, true);
            if (!anc.ok)
                return send(res, 409, { error: sha + " не в staging — отметить вагон влитым нельзя" });
            const ct = await git(MAIN, ["show", "-s", "--format=%ct", sha], 30000, true);
            markLanded(x.key, wave, sha, Number(String(ct.out || "").trim()) * 1000 || Date.now());
            await rebuildOne(x.key).catch(() => { });
            return send(res, 200, { ok: true, message: x.tag + ": вагон " + wave + " отмечен влитым (" + sha.slice(0, 10) + ")" });
        }
        if (b.op === "clear") {
            clearTrain();
            try {
                fs.unlinkSync(TRAIN_FILE);
            }
            catch { }
            return send(res, 200, { ok: true });
        }
        return send(res, 400, { error: "op: start | stop | merge | landed | clear" });
    }
    if (url.pathname === "/api/preflight") {
        if (releaseAction(b.action) && !enabled("release"))
            return send(res, 404, { error: "модуль «release» выключен" });
        const p = await preflight(b.action, b.slot);
        return send(res, 200, { checks: p.checks, ok: p.ok, pin: p.pin || null, cmd: preflightCmd(b.action, b.slot, p.pin) });
    }
    // Открыть адрес стенда в браузере с сессией персоны приёмки. Сессию кладёт accept-run (storageState):
    // cookies HttpOnly для домена стенда; из 127.0.0.1 их не поставить, поэтому открываем отдельное окно Playwright.
    if (url.pathname === "/api/accept-stand-open") {
        const standUrl = PROJECT.accept.standUrl || PROJECT.release.stand.url || "";
        if (!standUrl)
            return send(res, 400, { error: "не задан адрес стенда (accept.standUrl)" });
        let target;
        try {
            target = new URL(String(b.to || standUrl), standUrl);
        }
        catch {
            return send(res, 400, { error: "плохой адрес" });
        }
        const stand = new URL(standUrl);
        if (target.host !== stand.host || target.protocol !== "https:")
            return send(res, 400, { error: "можно открывать только адреса стенда" });
        const routes = standRoutes();
        const persona = String(routes[standRoute(target.href, Object.keys(routes))] || b.persona || "");
        if (!/^[a-z0-9][a-z0-9-]{1,40}$/i.test(persona))
            return send(res, 400, { error: "Не задана тестовая роль для этого экрана" });
        const session = path.join(DATA, "secrets", "stand-sessions", persona + ".json");
        if (!fs.existsSync(session))
            return send(res, 404, { error: "нет сессии персоны " + persona + " — прогоните приёмку с записью" });
        const script = path.join(ROOT, "project", PROJECT.name, "open-stand.mjs");
        if (!fs.existsSync(script))
            return send(res, 404, { error: "нет project/" + PROJECT.name + "/open-stand.mjs" });
        const child = spawnChild(process.execPath, [script, "--session", session, "--url", target.toString(), "--main", MAIN, "--log", path.join(DATA, "stand-open.log")], {
            detached: true,
            stdio: "ignore",
            env: childEnv("job", { extra: { DISPLAY: process.env.DISPLAY || ":0", XAUTHORITY: process.env.XAUTHORITY } }),
        });
        child.unref();
        logEvent("accept.stand.open", { persona, to: target.toString() });
        return send(res, 200, { ok: true, message: "Открываю стенд как " + persona });
    }
    if (url.pathname === "/api/pipeline") {
        const r = await pipelineStart(b, { view: VIEW, requirePin: true });
        return send(res, r.code, r.body);
    }
    send(res, 404, { error: "нет такого адреса" });
}

/**
 * Действие конвейера (влив слота в staging, выкат стенда, выкат в прод) со страницы или из бота (via: "tg").
 * Проверки preflight повторяются в момент запуска (enqueueChecked), а не только при нажатии: между нажатием и очередью
 * мог появиться конфликт, коммит или смена ветки. → { code, body }
 */
export async function pipelineStart(b, { view = null, via = "", requirePin = false } = {}) {
    const action = b.action;
    if (!PIPELINE_ACTIONS.includes(action))
        return { code: 400, body: { error: "неизвестное действие" } };
    // сначала право источника слова (бот выкатывать не может никогда), потом — есть ли модуль выката
    if (!wordGrants(via, pipelineAction(action, b.force === true)))
        return { code: 403, body: { error: "из бота — только влив в staging без «всё равно»: выкат стенда, прода и принудительный влив — на странице" } };
    if (releaseAction(action) && !enabled("release"))
        return { code: 404, body: { error: "модуль «release» выключен" } };
    const VIEW = view;
    if (action === "release" && (b.confirm !== "ВЫКАТ" || b.accepted !== true || typeof b.observedSha !== "string" ||
        !/^[0-9a-f]{40}$/.test(b.observedSha)))
        return { code: 400, body: { error: "Нужны полный SHA с работающего стенда, отметка приёмки и слово ВЫКАТ." } };
    const t = action === "merge" ? treeByKey(b.slot) : null;
    if (action === "merge" && !t)
        return { code: 404, body: { error: "нет такого слота" } };
    const pin = await actionPin(action, b.slot);
    if (!pin || ((requirePin || b.pin) && !sameActionPin(pin, b.pin)))
        return { code: 409, body: { error: "Коммит или подтверждённый выкат изменились. Откройте проверку заново." } };
    if (action === "release") {
        if (b.observedSha !== pin.source)
            return { code: 409, body: { error: "SHA с работающего стенда не совпадает с кандидатом на выкат." } };
        const { rejected } = releaseAcceptance();
        if (rejected.length)
            return { code: 409, body: { error: "Выкат запрещён: отклонена приёмка " + rejected.join(", ") } };
    }
    const branch = pin.branch;
    const r = recipe(action, { slotKey: b.slot, branch, pin });
    if (!r)
        return {
            code: 400,
            body: {
                error:
                    "нет рецепта: " +
                    (action === "deploy-staging"
                        ? "не задано release.stand.run"
                        : action === "release"
                          ? "нет прод-ветки (repo.upstream.main)"
                          : "нет ветки слота"),
            },
        };
    if (action === "deploy-staging") {
        const wagons = ((snapNow() && snapNow().trees) || []).filter((x) => x.kind === "slot" && x.merge && !((x.stages || []).find((s) => s.id === "stand") || {}).done)
            .map((x) => ({ key: x.key, tag: x.tag, color: x.color, title: x.title }));
        r.extra = { wagons, stagesDef: standStagesDef(PROJECT.release.stand.stages), epic: VIEW || null };
    }
    if (via === "tg")
        r.extra = { ...(r.extra || {}), by: "владелец через бота" };
    logEvent("pipeline", { action, slot: String(b.slot || ""), by: via === "tg" ? "бот" : BY_PAGE });
    const check = async () => {
        const p = await preflight(action, b.slot);
        if (!sameActionPin(pin, p.pin)) return { ok: false, why: "Код изменился после подтверждения" };
        // «Всё равно» снимает только мягкие проверки (список FORCE_SOFT в relay.mjs); есть красная жёсткая — отказ всегда.
        const forced = action === "merge" && b.force === true ? p.checks.filter((c) => c.ok === false && FORCE_SOFT.has(c.id)) : [];
        if (!p.ok && !(forced.length && p.checks.every((c) => c.ok !== false || FORCE_SOFT.has(c.id))))
            return { ok: false, why: p.checks.filter((c) => c.ok === false).map((c) => c.text + (c.detail ? " (" + String(c.detail).slice(0, 160) + ")" : "")).join("; ") };
        // вливается ветка, которую видел владелец при нажатии; в папке слота она могла смениться
        if (t) {
            const live = (p.trees || []).find((x) => x.key === t.key);
            if (live && live.branch && live.branch !== branch)
                return { ok: false, why: "ветка слота сменилась: ждали " + branch + ", в папке " + live.branch };
        }
        const extra = { ...(r.extra || {}) };
        if (action === "release") {
            const rn = await releaseNotes().catch(() => null);
            Object.assign(extra, { version: (rn && rn.version) || null, wagons: ((rn && rn.waves) || []).map((w) => ({ key: w.branch, tag: w.tag, color: w.color, title: w.title || w.branch })) });
        }
        return {
            ok: true,
            label: r.label + (forced.length ? " (всё равно: снято — " + forced.map((c) => c.id).join(", ") + ")" : ""),
            extra: { ...extra, ...(forced.length ? { forced: forced.map((c) => c.text) } : {}) },
        };
    };
    const job = await enqueueChecked({ treeKey: r.treeKey, cwd: r.cwd, label: r.label, taskId: action, lane: r.lane, steps: r.steps, extra: { pipeline: true, actionPin: pin } }, check);
    return { code: 200, body: publicJob(job) };
}

/** Текст команды для окна подтверждения: что именно сделает действие конвейера. */
export function preflightCmd(action, slotKey, pin = null) {
    try {
        const t = action === "merge" ? treeByKey(slotKey) : null;
        const snapT = t ? ((snapNow() || {}).trees || []).find((x) => x.key === t.key) : null;
        const r = recipe(action, { slotKey, branch: pin?.branch || (t ? (snapT && snapT.branch) || t.plannedBranch : undefined), pin });
        return r ? r.steps.filter((x) => x.show && (x.cmd || x.text)).map((x) => x.show).join("\n") : "";
    }
    catch {
        return "";
    }
}

/** Остановить процесс со страницы (только из списка «можно остановить» монитора) вместе с потомками: на Windows —
 *  taskkill /T, на остальных ОС — обход дерева процессов (proc-tree.mjs), иначе дети остались бы сиротами. */
function killPid(pid) {
    return new Promise((r) => {
        if (process.platform === "win32")
            return execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => r());
        killPosixTree(pid);
        r();
    });
}

/**
 * Убрать слот в архив: запись реестра получает archived и пропадает из рабочего вида. Папка и ветка не трогаются —
 * их убирает уборка папок слотов. Нельзя, пока у слота идут прогоны, работает агент или ветка не влита.
 */
export async function archiveSlotOp(key) {
    const reg = loadEpics(), e = reg.epics.find((x) => (x.slots || []).some((s) => s.slot === key)), s = e && e.slots.find((x) => x.slot === key);
    if (!s)
        return { code: 404, body: { error: "нет такого слота" } };
    if (s.archived)
        return { code: 200, body: { ok: true, message: s.tag + ": уже в архиве" } };
    const a = agents.get(key);
    if (a && !a.dead)
        return { code: 409, body: { error: s.tag + ": сначала остановите агента (сессия сохранится)" } };
    if (jobList().some((j) => j.tree === key && ["running", "queued", "waiting"].includes(j.status)))
        return { code: 409, body: { error: s.tag + ": идут прогоны слота — дождитесь" } };
    const t = snapNow() && snapNow().trees.find((x) => x.key === key);
    if (t && t.exists && t.ahead > 0 && !(t.verdict && t.verdict.merged))
        return { code: 409, body: { error: s.tag + ": в ветке есть невлитые коммиты (" + t.ahead + ") — сначала влейте или сбросьте" } };
    s.archived = true;
    s.archivedAt = new Date().toISOString();
    saveEpics(reg);
    applyEpics();
    logEvent("slot.archive", { tree: key, by: BY_PAGE });
    return { code: 200, body: { ok: true, message: s.tag + ": в архиве (папка и ветка остались — их уберёт уборка папок слотов)" } };
}
