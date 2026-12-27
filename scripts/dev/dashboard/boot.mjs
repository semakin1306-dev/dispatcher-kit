import { restoredReview } from "./review-findings.mjs"
import { manualOrch } from "./settings.mjs";
import {createOrchStart, observeStarts, epicStateChanged} from "./orch-start.mjs"
import { slotAlreadyStarted } from "./slot-rules.mjs";
import {factory} from "../factory.mjs"
import {loadEpics} from "../slots.mjs"
import {monitorEfficiency} from "./efficiency-store.mjs"
// boot.mjs — порядок запуска сервера: файлы состояния, пульс, таймеры ядра, включённые модули, HTTP-сервер.
//
// Вызовы нижних модулей вверх (late.mjs) подключает wiring.mjs — он импортируется первым, до кода этого файла.
// Модули из каталога (modules-catalog.mjs) регистрируют здесь свой запуск через onModuleBoot; стартуют только включённые
// (modules.mjs startModules). Выключенный модуль загружен, но ничего не делает, его маршруты отвечают 404.
//
// Кто зовёт: server.mjs (точка входа процесса) — импортом; всё ниже выполняется один раз при загрузке модуля.
// Файлы данных (папка DATA): pulse.json — пульс для внешнего сторожа, last-exit.json — причина прошлой остановки,
// состояние модулей-владельцев (прогоны, карточки, сессии агентов, настройки) — их load*-функциями.
// Инварианты порядка:
//   - всё состояние загружено с диска до первого таймера, который его читает, и до HTTP-сервера;
//   - таймеры, которые будят агентов, запускают прогоны или трогают git, ставятся с задержкой (десятки секунд после
//     запуска): сначала снимок и реестр, потом действия — и сразу после перезапуска не стартует всё одновременно;
//   - в сухом режиме (DRY, пробный экземпляр) таймеры с действиями не ставятся: агенты, прогоны и git не трогаются;
//   - все интервалы — unref(): процесс держит только HTTP-сервер.
import "./wiring.mjs"
import { afterMergeTick } from "./after-merge.mjs"
import { trizWatch } from "./triz-watch.mjs"
import { readEventsSince } from "./epic-progress.mjs"
import { EPIC_FILE, PROJECT, fwd } from "../slots.mjs"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { flushSync, readJson, saveJson, setCorruptHook, sweepTmp, writeJsonSync } from "./store.mjs"
import { appendEvent, readEventJournal } from "./event-journal.mjs"
import { S } from "./state.mjs"
import { jobList, keepLastJobs, loadJobs } from "./jobs.mjs"
import { infraFailure } from "./host-health.mjs"
import * as acceptMod from "./accept.mjs"
import { loadTg, startTg, tgAnswered } from "./tg.mjs"
import { mergeKey } from "./tg-rules.mjs"
import {
    AGENT_IDLE_MIN,
    adoptJournalLive,
    agentPublic,
    agentSession,
    agents,
    deliver,
    ensureAgent,
    holdForOrch,
    loadOrchHeld,
    loadSessions,
    push,
    resumeInterrupted,
} from "./agents.mjs"
import { kickStalled, waitWatch, watchConflicts } from "./autochain.mjs"
import { budget as reviewBudget } from "./service-usage.mjs"
import { readSettings } from "./settings.mjs"
import { DATA, DRY, EVENTS_JSONL, FINAL, HERE, HOST, KEEP_JOBS, LOGS, PORT, SETTINGS_FILE, TOKEN, logEvent, rotateLogs, setEventEpicOf, settings } from "./config.mjs"
import { autoSyncSlots, drainState, loadSyncMarks, orchFollow, provisionMissing, setDrain } from "./epics.mjs"
import { pauseWatch } from "./epic-freeze.mjs"
import { pausedEpicIds } from "./epic-pause.mjs"
import { reviewRouteError, stallDigestDue } from "./loops.mjs"
import { loadBuildStamps } from "./fingerprint.mjs"
import { gitLoad } from "./git.mjs"
import { waitsForOwner, addCard, ibId, inboxCards, loadInbox, saveInbox } from "./inbox.mjs"
import { api, okHost, pipelineStart, send } from "./http.mjs"
import { onOwnerAnswer, ownerAnswer } from "./annot.mjs"
import { readyStg, stagesView } from "./view.mjs"
import { MACHINE_SAMPLE_MS, memState, sampleMachine, sampleStack, startCpuSampler } from "./monitor.mjs"
import { resetVer, startHeartbeat } from "./events.mjs"
import { activity, startLoopWatch } from "./loopwatch.mjs"
import { loadOrderDismissed, loadTrain } from "./pipeline.mjs"
import { SUITE_FAM, SAFE_HOOKS, STAGING_BASELINE_RUNS, foreignRedBaseline, loadSpecHist, loadStgRed, recordSpecs, specHistMap } from "./regress.mjs"
import {
    RELAY_FACTS_FILE,
    drainQueued,
    lastRelay,
    loadRelaySent,
    loadTestReqs,
    mergeExtraPresets,
    mergeWaitTick,
    nudgeIdleSlots,
    retryDeferredResults,
    restorePendingResults,
    orchAfterBoot,
    relayAfterPrep,
    slotPromptText,
    startOffered,
    startQueuedSlots,
    testReqsPublic,
} from "./relay.mjs"
import { TASKS as TASK_DEFS } from "./tasks.mjs"
import { autoSyncConflicts } from "./auto-merge.mjs"
import { loadMergeWait } from "./merge-wait.mjs"
import { loadOrchLog } from "./orchlog.mjs"
import { loadReviewNotes } from "./review.mjs"
import { loadTrains } from "./trains.mjs"
import { loadSlotDone } from "./slot-done.mjs"
import { RETRO_AUTO_MS, loadRetro, retroAuto } from "./retro.mjs"
import {archiveTick} from "./audit-archive.mjs"
import { hygieneNow, hygieneRefresh, retireCompleted } from "./worktree-hygiene.mjs"
import { quarantineTick } from "./quarantine.mjs"
import { enqueue, flushRuns, killTree, loadRuns, procs, pumpAll, queues, requeueInterrupted, runsSeen, save, sweepPhantomStations } from "./runner.mjs"
import { kick, rebuildFresh, rebuildingNow, snapNow, startSnapshotLoop, touchSnap } from "./snapshot.mjs"
import { loadStationMarks, loadSummaries, planExists } from "./stations.mjs"
import { TREES, applyEpics, epicOfKey, epicSlots, openEpics, orchKey, viewEpic } from "./trees.mjs"
import { UI_SHARED } from "./ui-shared.mjs"
import { PULSE_MS, bootSeen, liveAtStop, markBootInterrupted, startReason } from "./restart-rules.mjs"
import { hangsSince } from "./deadline.mjs"
import { classifyPrevStop, exitRecord, pcGap, safeRestartStop } from "./lifecycle-rules.mjs"
import { setSshGateHook } from "./spawner.mjs"
import { epicRulesCheck } from "./epic-rules.mjs"
import { setShardApi, shardApi } from "./shard.mjs"
import { createFullRun } from "./full-run.mjs"
import { installViewer, startLaptopView } from "./laptop-view.mjs"
import { initMachines } from "./machines.mjs"
import { enabled, onModuleBoot, startModules } from "./modules.mjs"
import { standDeployDue } from "./train-rules.mjs"
import { latest, standBatchDecision } from "./deploy-batch-rules.mjs"
import { lostStagingMerges } from "./staging-watch-rules.mjs"
import { installShutdown, shutdownNow } from "./shutdown.mjs"
import { identityOf, publishLocalControl, sameProof, stopProof } from "./local-control.mjs"

const persistedSettings = readSettings(SETTINGS_FILE)
if (persistedSettings.status === "invalid") {
    console.error("settings.json: " + persistedSettings.issues.join("; ") + ". Сервер не запущен; исправьте файл и повторите запуск.")
    process.exit(1)
}
if (persistedSettings.unknown.length) console.warn("settings.json: неизвестные ключи: " + persistedSettings.unknown.join(", "))
Object.assign(settings, persistedSettings.values)
if (settings.stagingSlots?.length && (!factory("proof") || !process.env.DASH_TOKEN_BUDGET)) {
    console.error("Маршрут stagingSlots выключен. Требуются строгие доказательства и бюджет токенов.")
    settings.stagingSlots = []
}

// ── папка данных и файлы состояния ──
fs.mkdirSync(LOGS, { recursive: true })
setEventEpicOf(epicOfKey)
// Битый файл состояния не превращается молча в {}: он откладывается рядом, событие state.corrupt, плашка на странице.
setCorruptHook((r) => logEvent("state.corrupt", { file: r.file, movedTo: r.movedTo, error: r.error, bytes: r.bytes, held: !!r.held }))
sweepTmp(DATA)

// ── пульс и причина остановки ──
// При запуске — событие server.start (версия, причина, когда замолчал прошлый экземпляр); раз в минуту — pulse.json для
// внешнего сторожа и событие server.pulse с задержкой цикла событий и очередью git. При выходе причина пишется синхронно.

const PULSE_FILE = path.join(DATA, "pulse.json"), BOOT_STARTED = Date.now()
// сухой экземпляр на общей папке данных не перетирает пульс настоящего сервера; со своей папкой (DASH_DATA) — пишет
const pulseWrite = !DRY || !!process.env.DASH_DATA
const CODE_SHA = (() => {
    try {
        return String(
            spawnSync("git", ["-C", HERE, "rev-parse", "--short", "HEAD"], {
                encoding: "utf8",
                windowsHide: true,
                timeout: 5000,
            }).stdout || "",
        ).trim()
    } catch {
        return ""
    }
})()
const EXIT_FILE = path.join(DATA, "last-exit.json")
let bootStop = null
{
  const prev = readJson(PULSE_FILE, null), prevExit = readJson(EXIT_FILE, null)
  let stop = classifyPrevStop({ prev, prevExit, bootAt: BOOT_STARTED, envReason: String(process.env.DASH_START_REASON || "").trim() })
  // restart-dashboard оставляет маркер: служба убивает процесс SIGINT, и без маркера это не отличить от Ctrl+C.
  const safeFile = path.join(DATA, "restart-safe.json"), safe = readJson(safeFile, null)
  const safeStop = safeRestartStop(safe, BOOT_STARTED, stop), safeLaunch = safeStop !== stop
  if (safeLaunch) {
    stop = safeStop
    // Устанавливаем ожидание до восстановления агентов и первого запуска автоматики.
    if (safe.keepDrain === true) setDrain({ since: BOOT_STARTED, by: "restart-dashboard", standby: true })
    try { fs.unlinkSync(safeFile) } catch { /* уже снят */ }
  }
  bootStop = stop
  const launchWhy = safeLaunch ? stop.why : startReason(process.env)
  logEvent("server.start", {
      pid: process.pid,
      port: PORT,
      sha: CODE_SHA,
      reason: launchWhy,
      dry: DRY,
      stop,
      prev:
          prev && prev.at
              ? { pid: prev.pid, at: prev.at, sha: prev.sha, silentS: Math.round((BOOT_STARTED - prev.at) / 1000) }
              : null,
      ...(prevExit && prevExit.pid === (prev && prev.pid) ? { prevExit } : {}),
  })
  console.log(
      "запуск: версия " +
          (CODE_SHA || "?") +
          ", причина: " +
          launchWhy +
          (prev && prev.at
              ? "; прошлый пульс " + new Date(prev.at).toLocaleTimeString("ru-RU") + " (pid " + prev.pid + ")"
              : "") +
          "; прошлый экземпляр: " +
          stop.why,
  )
}
// Причина выхода пишется синхронно (writeJsonSync, appendFileSync): в обработчике exit асинхронная запись не успеет.
// Один раз: uncaughtExceptionMonitor и следом exit не должны перезаписать причину кодом выхода.
let exitNoted = false
const noteExit = (extra) => {
  if (DRY || exitNoted) return
  exitNoted = true
  const rec = exitRecord({ pid: process.pid, now: Date.now(), ...extra })
  try { writeJsonSync(EXIT_FILE, rec) } catch { /* диск недоступен */ }
  try {
      appendEvent(EVENTS_JSONL, {
          at: rec.at,
          type: "server.exit",
          pid: process.pid,
          code: rec.code,
          signal: rec.signal,
          ...(rec.error ? { error: rec.error, origin: rec.origin } : {}),
      })
  } catch (e) {
      console.error("событие завершения не записано:", e.message)
  }
}
process.on("exit", (code) => noteExit({ code }))
process.on("uncaughtExceptionMonitor", (err, origin) => noteExit({ err, origin, code: 1 }))
// Единая остановка по сигналам (SIGINT, SIGTERM, SIGHUP, SIGBREAK — где есть на ОС): синхронно снять деревья прогонов
// и агентов в главном потоке, дописать журналы и только потом выйти.
installShutdown({ procs, agents, noteExit, flushRuns, flushSync })
// очередь к ssh переполнена — событие не чаще раза в 30 с, иначе журнал эпика забьётся одинаковыми строками
setSshGateHook((x) => { const now = Date.now(); if (now - (setSshGateHook.last || 0) < 30000) return; setSshGateHook.last = now; logEvent("ssh.gate", x) })
const pulseRec = (lagMs) => ({ at: Date.now(), pid: process.pid, port: PORT, sha: CODE_SHA, startedAt: BOOT_STARTED, lagMs })
{
  const p0 = pulseRec(0)
  S.pulseAt = p0.at
  if (pulseWrite) writeJsonSync(PULSE_FILE, p0)
}
{
  // lagMs — насколько тик опоздал против расписания: задержка цикла событий или сон машины (pcGap отличает второе)
  let due = Date.now() + PULSE_MS, last = Date.now()
  setInterval(() => {
    const now = Date.now(), lagMs = Math.max(0, now - due); due = now + PULSE_MS
    { const g = pcGap(lagMs); if (g) logEvent("pc.gap", g) }
    const pr = pulseRec(lagMs)
    S.pulseAt = pr.at
    if (pulseWrite) saveJson(PULSE_FILE, pr)
    const sn = snapNow(), hangs = hangsSince(last); last = now
    logEvent("server.pulse", {
        lagMs,
        git: gitLoad(),
        snapAgeS: sn ? Math.round((now - sn.at) / 1000) : null,
        jobs: jobList().filter((j) => j.status === "running").length,
        busy: [...agents.values()].filter((a) => !a.dead && a.busy).length,
        drain: !!drainState(),
        ...(hangs.length ? { hangs: hangs.map((h) => h.what) } : {}),
    })
  }, PULSE_MS).unref()
}

// ── эпики, станции, отпечатки ──
applyEpics()
loadStationMarks()
loadBuildStamps()
try { fs.mkdirSync(SAFE_HOOKS, { recursive: true }) } catch { /* есть */ }
if (process.env.DASH_EXIT_AFTER) setTimeout(() => process.exit(0), Number(process.env.DASH_EXIT_AFTER) * 1000) // замеры: выйти через N секунд

// ── прогоны ──
// Что застал перезапуск — событием restart.interrupted. Прогон, упавший из-за связи с удалённой машиной, — не красный:
// он переводится в «не дошёл до запуска» и уходит в очередь заново, когда машина на связи.
let unsafeRestart = null
{
  const { runs, cut } = markBootInterrupted(loadRuns()); loadJobs(runs.map(restoredReview))
  if (cut.length) logEvent("restart.interrupted", { n: cut.length, jobs: cut.slice(0, 40) })
  // Перезапуск не через restart-dashboard оборвал прогоны: restart-dashboard сначала сливает очередь (drain), и тогда
  // сюда не попадает ни один живой прогон. Это внимание владельцу, а не строка в журнале (75 перезапусков, 13 обрывов).
  const graceful = bootStop && ["restart-script", "clean", "first"].includes(bootStop.kind)
  // Тревожим только об оборванных выполнявшихся: стоявшие в очереди вернутся в неё сами (bootInterrupted).
  const runningCut = cut.filter((c) => c.was === "running")
  if (runningCut.length && !graceful) {
    unsafeRestart = { n: runningCut.length, why: (bootStop && bootStop.why) || "причина не записана", at: Date.now() }
    logEvent("restart.unsafe", { n: runningCut.length, cut: cut.length, kind: (bootStop && bootStop.kind) || "", why: unsafeRestart.why })
  }
}
// Снимок прогонов как они прочитаны с диска: после правок ниже записываются только изменённые (bootSeen → runsSeen).
const bootLoaded = new Map(jobList().map((j) => [j.id, JSON.stringify(j)]))
// Сверочные прогоны на staging, оставшиеся в очереди при выключенной сверке, снимаются — иначе встали бы навсегда.
{
    let n = 0
    for (const j of jobList()) {
        if (
            (j.baseline || (j.tree === "orchestrator-staging" && j.by === "сверка со staging")) &&
            ["queued", "waiting"].includes(j.status) &&
            !STAGING_BASELINE_RUNS
        ) {
            j.status = "cancelled"
            j.cancelled = true
            j.endedAt = Date.now()
            j.summary = "снята: сверочные прогоны на staging выключены"
            n++
            continue
        }
        if (j.status !== "fail" || j.infra || !j.runOn || j.runOn === "local") continue
        const sm = String(j.summary || "")
        if (sm.length > 300 || !sm.startsWith("✗")) continue
        const f = infraFailure(sm, { runOn: j.runOn })
        if (!f) continue
        j.status = "interrupted"
        j.infra = f.kind
        j.infraWhy = f.label
        j.requeued = true
        j.summary = "машина недоступна: " + f.label + " — не поломка кода"
        n++
    }
    if (n) {
        logEvent("jobs.infra-migrated", { n })
        console.log("прогоны, упавшие из-за связи с машиной, сняты с красного:", n)
    }
}
for (const [id, line] of bootSeen(jobList(), bootLoaded)) runsSeen.set(id, line)
if (jobList().some((j) => !runsSeen.has(j.id))) save()
loadInbox()
keepLastJobs(KEEP_JOBS,inboxCards(),runsSeen)
if (!DRY) { setTimeout(rotateLogs, 60000).unref(); setInterval(rotateLogs, 24 * 3600e3).unref() }
// Автоуборка работает только в свободное окно. Ручная уборка сохраняет свой список.
if (!DRY) {
    const hy = () =>
        hygieneRefresh({ keep: settings.keepWorktrees }).catch((e) => console.error("папки слотов:", e.message))
    setTimeout(hy, 180000).unref()
    setInterval(hy, 6 * 3600e3).unref()
    const registry=()=>loadEpics().epics
    const idle=()=>!drainState() && !jobList().some(j=>!FINAL.includes(j.status)) &&
        ![...agents.values()].some(a=>!a.dead && (a.busy || a.pending?.size))
    const maintain=async()=>{
        if (hygieneNow.running || !idle()) return
        hygieneNow.running=true
        try {
            const busy=w=>{
                const name=w.p.split(/[\\/]/).pop()
                return !idle() || [...agents.values()].some(a=>!a.dead && (a.key===name || a.cwd===w.p)) ||
                    inboxCards().some(c=>c.tree===name || c.to===name) ||
                    jobList().some(j=>j.tree===name && (j.reviewPending || j.resultPending || (j.retryAt && !j.requeued)))
            }
            const result=await retireCompleted({registry,keep:settings.keepWorktrees,busy})
            if (result.removed || result.failed) {
                logEvent("hygiene.done",{removed:result.removed,failed:result.failed,auto:true})
                await hy()
            }
            const row=await archiveTick(DATA,registry,idle)
            if(row) logEvent("audit.archived",{epic:row.source[0],tree:row.source[1],wave:row.source[2],hash:row.hash,net:row.net})
        } catch(e) { console.error("Фоновая уборка:",e.message) }
        finally { hygieneNow.running=false }
    }
    setTimeout(maintain,10*60000).unref()
    setInterval(maintain,3600000).unref()
}

// ── агенты ──
// остановить процесс агента: у рантайма без постоянного процесса он есть только во время хода — снимает адаптер
const killAgent = (a) => { try { if (a.rt && a.rt.kill) a.rt.kill(); else killTree(a.proc) } catch { /* уже остановлен */ } }
loadSessions()
// отметки «жил к остановке» — ещё и по журналу событий: прошлый запуск мог быть кодом без отметки live
if (!DRY) {
  try {
    const ks = adoptJournalLive(liveAtStop(readEventJournal(EVENTS_JSONL, 8e6).rows, BOOT_STARTED))
    if (ks.length) console.log("жили к остановке (по журналу):", ks.join(", "))
  } catch (e) { console.error("журнал при запуске:", e.message) }
}
// простой агентов: остановить давно молчащего (сессия сохраняется) и самого давнего при нехватке памяти
setInterval(() => {
  const now = Date.now(), live = [...agents.values()].filter((a) => !a.dead)
  const idleOf = (a) => now - (a.lastReal || a.lastActive || now)
  const stopIdle = (a, why) => { push(a, { id: "idle-" + a.rev, t: "status", text: why }); a.stopping = true; a.stopWhy = why; killAgent(a) }
  for (const a of live)
      if (!a.busy && a.pending.size === 0 && idleOf(a) > AGENT_IDLE_MIN * 60000)
          stopIdle(
              a,
              "Остановлен по простою (" +
                  Math.round(AGENT_IDLE_MIN / 60) +
                  " ч), чтобы вернуть память. Сессия сохранена — следующее сообщение продолжит её.",
          )
  // мало памяти — за проход останавливается один агент, молчащий дольше всех (не меньше 30 мин): по одному, чтобы
  // не снять всех разом из-за кратковременного всплеска
  const m = memState().v
  if (m && m.freeCommitGB < 3) {
    const cand = live.filter((a) => !a.dead && !a.busy && a.pending.size === 0 && idleOf(a) > 30 * 60000).sort((x, y) => idleOf(y) - idleOf(x))[0]
    if (cand) stopIdle(cand, "Остановлен: мало памяти (свободно " + m.freeCommitGB.toFixed(1) + " ГБ). Сессия сохранена.")
  }
}, 60000).unref()
// после перезапуска агенты, которых он застал посреди хода, продолжают сами — оркестратор первым; через 45 с, когда
// снимок и реестр уже прочитаны; при подготовке к следующему перезапуску (drain) — не будить
if (!DRY)
    setTimeout(() => {
        if (settings.autoResume === false || drainState()) return
        // все открытые эпики, а не только открытый на странице: ночью агенты второго эпика оставались остановленными
        resumeInterrupted(TREES.filter((t) => (t.kind === "orch" || t.kind === "slot") && !t.archived).map((t) => t.key), { idle: false })
            .then((ks) => {
                if (ks.length) console.log("возобновлены после перезапуска:", ks.join(", "))
            })
            .catch((e) => console.error("возобновление:", e.message))
    }, 45000).unref()
const BOOT_AT = Date.now()
// Таймер только восстанавливает потерянные передачи. Тупики конкретных станций разбирает waitWatch.
setInterval(() => {
  try {
    if (DRY || settings.idleWatch === false || drainState() || !settings.autoTrain) return
    const paused = pausedEpicIds(), now = Date.now()
    const targets = new Set(openEpics().filter(e => !paused.has(e.id)).map(e => orchKey(e.id)))
    const requeued = new Map()
    for (const x of inboxCards()) {
      if (x.kind !== "relay" || !targets.has(x.to) || x.note || x.queued || x.sending || now - (x.at || now) <= 10 * 60e3) continue
      x.queued = now
      x.note = "не ушла сама — сторож простоя поставил в очередь к оркестратору"
      requeued.set(x.to, (requeued.get(x.to) || 0) + 1)
    }
    if (requeued.size) saveInbox()
    for (const [key, n] of requeued) logEvent("idle.requeue", { key: key, n })
  } catch (e) { console.error("сторож простоя:", e.message) }
}, 60000).unref()

/**
 * «Эпик стоит» — владельцу одним сообщением: ни прогонов, ни ходов, очередь пуста. Раньше при «все слоты ждут
 * владельца» сторож молчал: 03.12 полный прогон кончился в 11:11, а движение началось в 13:48, когда владелец сам
 * нажал приёмку. Ключ включает время последней работы: новый простой — новое сообщение, тот же — без повторов.
 */
let stallAccAt = 0, stallAccN = 0
function stallAcceptPending(id) {
  if (Date.now() - stallAccAt < 30e3) return stallAccN
  stallAccAt = Date.now()
  stallAccN = 0
  try {
    stallAccN = acceptMod.accWaves().filter((t) => t.epic === id).filter((t) => {
      const e = acceptMod.accEntry(acceptMod.accKey(t))
      return e && (e.items || []).length && !e.verdict
    }).length
  } catch { stallAccN = 0 }
  return stallAccN
}
function stallNotices() {
  const out = [], now = Date.now(), cards = inboxCards()
  for (const ep of openEpics()) {
    const id = ep.id || ep
    if (!id || pausedEpicIds().has(id)) continue
    const slots = TREES.filter((t) => t.kind === "slot" && t.epic === id && !t.archived).map((t) => t.key)
    if (!slots.length) continue
    const ags = [...slots, orchKey(id)].map((k) => agents.get(k)).filter(Boolean)
    const jobs = jobList().filter((j) => j.epic === id || slots.includes(j.tree))
    const live = jobs.filter((j) => ["running", "queued", "waiting"].includes(j.status)).length
    const mine = cards.filter((x) => slots.includes(x.tree) || x.tree === orchKey(id))
    // Отсчёт простоя — не раньше запуска: сразу после перезапуска агенты ещё поднимаются, ложная тревога не нужна.
    const lastWork = Math.max(BOOT_AT, ...ags.map((a) => a.realEndAt || 0), ...jobs.map((j) => j.endedAt || 0))
    const due = stallDigestDue({
      now,
      busy: ags.some((a) => !a.dead && a.busy),
      liveJobs: live,
      queued: mine.some((x) => x.kind === "relay" && x.queued),
      lastWork,
      lastDigest: 0,
      slotsWithSession: slots.filter((k) => agentSession(k)).length,
    })
    if (!due.due) continue
    const qs = mine.filter((x) => x.kind === "ownerq").length, acc = stallAcceptPending(id)
    const min = Math.max(1, Math.round((now - lastWork) / 60000))
    out.push({
      key: "stall|" + id + "|" + lastWork,
      text: "⏸ Эпик " + id + " стоит " + min + " мин: ни прогонов, ни ходов агентов." +
        "\nЖдут вашего действия: карточек " + mine.length + (qs ? ", из них вопросов " + qs : "") +
        (acc ? ", готовы к приёмке: " + acc + " волн" : "") + ".",
    })
  }
  return out
}

// ── передачи, карточки, настройки ──
if (!DRY) restorePendingResults()
loadOrchHeld()
loadMergeWait()
if (!DRY) setTimeout(() => setInterval(() => { if (!drainState()) mergeWaitTick().catch((e) => console.error("ожидание влива:", e.message)) }, 60000).unref(), 90000).unref()
// старые карточки с общим адресом «orchestrator» — на ключ оркестратора их эпика (иначе передача не найдёт агента)
for (const x of inboxCards()) { const ep = x.epic || (viewEpic() && viewEpic().id); if (x.to === "orchestrator" && ep) x.to = orchKey(ep); if (x.tree === "orchestrator" && ep) x.tree = orchKey(ep) }
for (const [k, v] of Object.entries(readJson(RELAY_FACTS_FILE, {}) || {})) lastRelay.set(k, v)
loadRelaySent()
loadOrchLog()
// прерванные перезапуском команды оркестратора — отказом; законченный, но не разобранный ход — исполнить
if (!DRY) setTimeout(() => orchAfterBoot().catch((e) => console.error("команды оркестратора после старта:", e.message)), 30000).unref()

// ── регресс ──
loadStgRed()
// красные прогоны последних 12 ч — сверка с красным самого staging (чужое красное не вменяется слоту)
if (!DRY)
    setTimeout(() => {
        const since = Date.now() - 12 * 3600e3
        for (const j of jobList())
            if (j.status === "fail" && (j.endedAt || 0) > since) {
                try {
                    foreignRedBaseline(j)
                } catch {
                    /* следующий */
                }
            }
    }, 120000).unref()
loadSpecHist()
if (!DRY) setInterval(() => {
    const idle = () => !drainState() && ![...agents.values()].some(a => !a.dead && a.busy);
    quarantineTick(idle, enqueue).catch(e => console.error("карантин:", e.message))
}, 60000).unref()
// первый запуск: история спек из уже сохранённых логов, иначе карантин стартовал бы пустым
setTimeout(() => {
    if (Object.keys(specHistMap()).length) return
    let n = 0
    for (const j of jobList()) {
        try {
            recordSpecs(j)
            n++
        } catch {
            /* лог мог не сохраниться */
        }
    }
    if (n) console.log("история спек: из логов", n, "прогонов, спек", Object.keys(specHistMap()).length)
}, 5000).unref()

// ── конвейер, ревью, поезда, ретро ──
loadOrderDismissed()
loadReviewNotes()
loadTrains()
loadSyncMarks()
loadSlotDone()
loadRetro()
loadSummaries()
loadTrain()
// приёмка: данные чек-листов читают станции ядра, поэтому они загружаются всегда; прогоны и напоминания — модуль accept
if (typeof acceptMod.loadAcceptance === "function") acceptMod.loadAcceptance()
if (typeof acceptMod.loadReminders === "function") acceptMod.loadReminders()

// Диагностика ТРИЗ использует готовый снимок. В ручном режиме и на паузе не будит агентов.
if (!DRY) {
  const file = path.join(DATA, "triz-seen.json")
  const scan = trizWatch({
    seen: readJson(file, {}), save: data => saveJson(file, data), record: logEvent,
    checks: new Set(["build", ...PROJECT.stations.guards, ...PROJECT.stations.tests, ...Object.keys(SUITE_FAM)]),
    readEvents: since => readEventsSince(EVENTS_JSONL, since),
    localOnly:manualOrch(),
    ensure: epic => ensureAgent(orchKey(epic)),
    send: (agent, text) => deliver(agent, text, "triz"),
    state() {
      const snap = snapNow()
      if (!snap || drainState() || !settings.autoTrain) return []
      const paused = pausedEpicIds()
      return openEpics().filter(e => !paused.has(e.id)).map(e => {
        const key = orchKey(e.id), a = agents.get(key)
        const waiting = inboxCards().some(c => waitsForOwner(c, key))
        const trees = snap.trees.filter(t => t.epic === e.id && t.kind === "slot" && !t.archived && !settings.autoTrainOff?.[t.key])
        return { epic: e.id, trees, jobs: jobList(), busy: waiting || !!(a && !a.dead && (a.busy || a.pending?.size || a.stopping)) }
      }).filter(x => !x.busy && x.trees.some(t => t.train ? t.head : !t.verdict?.merged))
    },
  })
  const check = () => scan().catch(e => console.error("ТРИЗ:", e.message))
  setTimeout(check, 60000).unref()
  setInterval(check, 180000).unref()
}

// ── карточка «запустить агента слота», передачи после подготовки ──
setInterval(() => {
  try {
    if (!openEpics().length || !snapNow()) return
    for (const x of epicSlots()) {
      if (pausedEpicIds().has(x.__epic)) continue // 04.12: эпик на паузе — карточку «запустить слот» не предлагаем
      const t = snapNow().trees.find((z) => z.key === x.slot), ap = agentPublic(x.slot)
      // После паузы папка могла появиться без завершения задания slot-up. Не ждём истечения кеша git.
      if (t && !t.exists && t.path && fs.existsSync(path.join(t.path, ".git"))) { touchSnap(x.slot); kick(); continue }
      if (!t || !t.exists || t.unbuilt || slotAlreadyStarted(ap,t) || startOffered.has(x.slot)) continue
      if (jobList().some((j) => j.tree === x.slot && j.task === "slot-up" && !FINAL.includes(j.status))) continue
      // без плана волны и стартового сообщения агенту нечего делать — карточку не предлагать
      if (!planExists(t) || !slotPromptText(x.slot)) continue
      if (inboxCards().some((z) => z.kind === "relay" && z.to === x.slot)) continue
      startOffered.add(x.slot)
      if (!inboxCards().some((z) => z.kind === "slotstart" && z.tree === x.slot)) { addCard({ id: ibId(), kind: "slotstart", epic: x.__epic, tree: x.slot, tag: x.tag, at: Date.now() }); saveInbox() }
    }
  } catch (e) { console.error("карточка запуска слота:", e.message) }
  try { relayAfterPrep() } catch (e) { console.error("передачи после подготовки:", e.message) }
  retryDeferredResults().catch(e=>console.error("возврат отложенных результатов:",e.message))
  try { nudgeIdleSlots() } catch (e) { console.error("толчок по готовому слоту без агента:", e.message) }
}, 30000).unref()
// очередь старта слотов: карточки «слот готов», которым не хватило места агента. Предел отпускает по одному ходу,
// поэтому проверяем часто и поднимаем столько, сколько влезет, — без повторного нажатия владельца.
setInterval(() => { startQueuedSlots().catch((e) => console.error("очередь старта слотов:", e.message)) }, 15000).unref()
// очередь передач к агенту: страховка на случай, если ход кончился без результата или сервер перезапускался
setInterval(() => { for (const to of new Set(inboxCards().filter((x) => x.kind === "relay" && x.queued).map((x) => x.to))) drainQueued(to) }, 20000).unref()
// ── пауза эпика (04.12) ──
// Сторож: у эпика на паузе ничего не идёт. Запрет «вперёд» стоит на каждом входе (agents/runner/trains/epics), а этот
// круг добивает то, что пережило нажатие: пауза из терминала (epic.mjs pause), пауза перед перезапуском, ручной старт
// из другого окна. Без эпиков на паузе — одна проверка множества, без работы.
if (!DRY) {
    const pauseTick = () => pauseWatch().catch((e) => console.error("сторож паузы:", e.message))
    setTimeout(pauseTick, 4000).unref() // сразу после перезапуска: эпик, поставленный на паузу до него, не оживает ни на круг
    setInterval(pauseTick, 15000).unref()
}

// Один обработчик заказов на общий регресс, в том числе после перезапуска.
if (!DRY) setInterval(() => afterMergeTick().catch(e=>console.error("регресс staging:",e.message)),15000).unref()

// ── автопоезд ──
// Первый толчок — через 45 с; через 90 с — ещё раз, после свежей пересборки снимка (rebuildFresh), чтобы станции
// судились по нынешнему коду. Правила сессий эпика (epicRulesCheck) — через 2 мин и раз в час.
setTimeout(() => rebuildFresh().then(() => kickStalled("после запуска диспетчерской")).catch(() => { }), 90000).unref()
{ const rules = () => { try { epicRulesCheck() } catch (e) { console.error("правила сессий эпика:", e.message) } }; setTimeout(rules, 120000).unref(); setInterval(rules, 3600e3).unref() }
setInterval(() => kickStalled("проверка простоя"), 180000).unref()
// «агент ждёт, а ждать нечего»: сначала недостающие станции, потом оркестратор с причиной (autochain.mjs waitWatch)
setInterval(() => {
    try { waitWatch() } catch (e) { console.error("тупик ожидания:", e.message) }
    try { reviewBudget?.expireScreens() } catch (e) { console.error("очистка ответов Flash:", e.message) }
}, 60000).unref()
if (manualOrch()) console.log("Режим оркестратора",process.env.DASH_ORCH_MODE)
setInterval(() => watchConflicts().catch(e=>console.error("Конфликты веток:",e.message)),60000).unref()
// Фантомные станции «Регресс»/«Ревью»: очередь или прогон без вывода слишком долго — снимаем сами (BL-0216)
setInterval(() => { if (!DRY) sweepPhantomStations().catch((e) => console.error("фантомная станция:", e.message)) }, 60000).unref()
// Сторож staging: merge-коммит волны, который был в staging, исчез (откат/force-push) — тревога (BL-0215).
// Сверяем с acceptance.json: там переживают перезапуск вливы, которые станции уже считают «в staging».
const stgLostTold = new Set()
function stagingLostWatch() {
  const merges = (snapNow() || {}).merges || []
  if (!merges.length)
    return
  const present = new Set(merges.map((m) => m.sha))
  const known = []
  for (const [k, e] of Object.entries(acceptMod.accAll()))
    for (const sha of (e && e.merges) || []) known.push({ sha, key: k, wave: String(k).split("|")[0] })
  for (const x of lostStagingMerges(known, present)) {
    if (stgLostTold.has(x.sha))
      continue
    stgLostTold.add(x.sha)
    logEvent("staging.lost", { key: x.key, sha: x.sha })
    const ep = viewEpic()
    const card = {
      id: ibId(), kind: "stglost", epic: ep ? ep.id : null,
      tree: "orchestrator-staging", to: ep ? orchKey(ep.id) : "orchestrator", toTag: "ОРК",
      sha: x.sha, wave: x.wave, slot: x.key, at: Date.now(),
    }
    addCard(card)
    saveInbox()
  }
}
setTimeout(() => { try { stagingLostWatch() } catch (e) { console.error("сторож staging:", e.message) } }, 120000).unref()
setInterval(() => { try { stagingLostWatch() } catch (e) { console.error("сторож staging:", e.message) } }, 15 * 60000).unref()
setTimeout(() => kickStalled("после запуска диспетчерской"), 45000).unref()
setInterval(() => { if (Object.values(queues).some(q => q.length)) pumpAll() }, 2000).unref()

// ── автовыкат стенда: когда все слоты с работой дошли до staging ──
// Владелец 05.12.2026: «когда первая волна вагончиков со всех слотов дошла — стенд выкатывается, дальше приёмка».
// По умолчанию выключено (release.stand.autoDeploy): выкат — действие с живым стендом. Очередь следующего вагона
// выкат не ждёт, он едет параллельно; ждём только код, который ещё не влит.
let standAuto = { sig: "", at: 0 };
async function autoStandTick() {
  if (DRY || !PROJECT.release.stand.autoDeploy || !enabled("release") || drainState())
    return;
  const snap = snapNow();
  if (!snap)
    return;
  const dep = jobList().filter((j) => j.task === "deploy-staging");
  const deploying = dep.some((j) => ["queued", "waiting", "running"].includes(j.status));
  const lastOkJob = dep.filter((j) => j.status === "ok").sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0)).slice(-1)[0];
  const lastOkAt = lastOkJob ? lastOkJob.endedAt || 0 : 0;
  // Тот же sha уже стоит на стенде — второй выкат ничего не меняет (BL-0239).
  const standSha = lastOkJob ? String(lastOkJob.standSha || lastOkJob.treeSha || "").slice(0, 12) : "";
  if (standSha && snap.staging && String(snap.staging).startsWith(standSha))
    return;
  if (!standDeployDue(snap.trees || [], { deploying, lastOkAt }))
    return;
  const waves = (snap.trees || []).filter((t) => t.kind === "slot" && t.merge && !((t.stages || []).find((s) => s.id === "stand") || {}).done).map((t) => t.wagon || t.tag || t.key);
  // Автовыкат не на каждый влив и не во время приёмки: иначе получается петля «выкат → приёмка → красный → выкат».
  // 08.12 так вышло 43 выката и 128 нарезок приёмки за сутки; правила — deploy-batch-rules.mjs.
  const accJobs = jobList().filter((j) => j.task === "accept-run" || j.task === "accept-shard");
  const accepting = accJobs.some((j) => ["queued", "waiting", "running"].includes(j.status));
  const seeding = jobList().some((j) => j.task === "reminder" && ["queued", "waiting", "running"].includes(j.status));
  const lastAcc = [...accJobs].reverse().find((j) => j.status === "ok" || j.status === "fail");
  const batch = standBatchDecision({
    due: true, deploying, accepting, seeding, pending: waves.length,
    lastOkAt, lastAttemptAt: latest(dep),
    lastAcceptAt: latest([lastAcc]), lastAcceptRed: !!lastAcc && lastAcc.status === "fail",
  });
  if (!batch.ok) {
    // Журнал не засоряем: причина видна в карточке выката, а событий за сутки и так много.
    return;
  }
  const sig = waves.slice().sort().join(",") + "|" + String(snap.staging || "");
  if (sig === standAuto.sig && Date.now() - standAuto.at < 10 * 60000)
    return; // та же волна и тот же staging: после отказа ждём 10 минут, а не долбим каждую минуту
  standAuto = { sig, at: Date.now() };
  logEvent("stand.auto", { tree: "orchestrator-staging", waves });
  const r = await pipelineStart({ action: "deploy-staging" }, { view: null });
  if (r.code !== 200)
    console.error("автовыкат стенда:", (r.body && r.body.error) || r.code);
}
if (!DRY) {
  setTimeout(() => autoStandTick().catch((e) => console.error("автовыкат стенда:", e.message)), 30000).unref();
  setInterval(() => autoStandTick().catch((e) => console.error("автовыкат стенда:", e.message)), 60000).unref();
}

// ── проверки, заказанные агентами ──
loadTestReqs()
mergeExtraPresets()

if (!DRY && !manualOrch() && factory("economy") && settings.orchKickoff === true) {
  observeStarts(createOrchStart({
    list:openEpics,
    blocked:id=>!!drainState() || pausedEpicIds().has(id) || !!agents.get(orchKey(id))?.busy,
    ensure:id=>ensureAgent(orchKey(id)),
    send:(agent,text)=>deliver(agent,text,"msg",{reason:"epic-start"}),
    log:logEvent
  }))
  setInterval(epicStateChanged,4000).unref()
}

// ── подготовка слотов и слежение за реестром эпиков ──
setTimeout(() => provisionMissing().catch(() => { }), 15000).unref()
setInterval(() => provisionMissing().catch(() => { }), 60000).unref()
// Реестр эпиков правят команды epic.mjs из другого процесса — сервер замечает это по времени изменения файла (опрос
// раз в 4 с) и перечитывает реестр, наборы проверок и снимок, затем готовит новые папки слотов.
// время реестра, который прочитал запуск; -1 — файла не было: его появление — тоже перемена
S.epicMtime = (() => { try { return fs.statSync(EPIC_FILE).mtimeMs } catch { return -1 } })()
setInterval(() => {
  try {
    const m = fs.statSync(EPIC_FILE).mtimeMs
    if (m !== S.epicMtime) {
      applyEpics(); mergeExtraPresets(); kick(); setTimeout(() => provisionMissing().catch(() => { }), 1500)
      if (!DRY && enabled("retro")) setTimeout(() => retroAuto().catch((e) => console.error("ретро:", e.message)), 3000)
    }
    S.epicMtime = m
  } catch { S.epicMtime = -1 /* реестра пока нет */ }
}, 4000).unref()
setTimeout(() => orchFollow("запуск диспетчерской").catch(() => { }), 20000).unref()
// перемотка слотов вперёд по staging, затем — подтягивание staging в слоты с конфликтом (по порядку, не параллельно)
setInterval(() => {
    autoSyncSlots()
        .catch((e) => console.error("автоперемотка слотов:", e.message))
        .then(() => autoSyncConflicts())
        .catch((e) => console.error("автоподтягивание при конфликте:", e.message))
}, 30000).unref()

// ── модули ──
onModuleBoot("machines", () => {
  initMachines()
  // полный прогон по частям (страница /shard): поверх реализации машин, если в конфиге есть fullRun
  if (PROJECT.fullRun) {
    // Полный прогон закончился: сводку — в копилку оркестратору (уедет с его следующим настоящим поводом, без
    // отдельного платного хода) и толчок автопоезду — «ждём прогона» больше не висит молча.
    const fullRunDone = (run, sm) => {
      const ep = viewEpic()
      const text = "Полный прогон staging закончен: " + sm.ok + " зелёных, " + sm.fail + " красных" +
        (sm.notrun ? ", не дошло " + sm.notrun : "") + " из " + sm.total + ". Файл прогона: " + String((run && run.id) || "")
      logEvent("fullrun.wake", { id: run && run.id, ok: sm.ok, fail: sm.fail, notrun: sm.notrun })
      if (ep) { try { holdForOrch(orchKey(ep.id || ep), text, { kind: "fullrun" }) } catch { /* копилка не должна ронять */ } }
      kickStalled("полный прогон staging закончен")
    }
    const base = shardApi(), fr = createFullRun({ ...base, onDone: fullRunDone }, { tickMs: DRY ? 0 : 5000 })
    setShardApi({ ...base, ...fr })
  }
  // экран прогонов на удалённых машинах с view: true — HTTP только для чтения 127.0.0.1:4779 + обратный ssh-туннель
  if (!DRY) for (const m of Object.values(PROJECT.machines).filter((x) => x.view && x.ssh)) {
    startLaptopView({ machine: m.id, host: m.ssh, source: () => ({ jobs: jobList(), shard: shardApi().pub() }) })
    installViewer(m.ssh, (code, out) => console.log("экран " + m.id + ":", code ? "клиент не поставлен (" + out.split("\n").pop() + ")" : out.replace(/\n/g, " · ")))
  }
  // уборка папок прогонов слотов, которых больше нет, на удалённых машинах
  if (!DRY) {
      const prune = async () => {
          const live = epicSlots()
              .filter((x) => !x.archived)
              .map((x) => x.slot)
              .concat(["orchestrator-staging"])
          await shardApi()
              .slotPrune(live)
              .then((r) => console.log("уборка папок прогонов на машинах:", r))
              .catch((e) => console.error("уборка папок прогонов:", e.message))
      }
      setTimeout(prune, 300000).unref()
      setInterval(prune, 6 * 3600e3).unref()
  }
})
onModuleBoot("retro", () => {
  if(!DRY && factory("economy")) monitorEfficiency({data:DATA,epics:()=>loadEpics().epics,jobs:jobList,log:logEvent})
  if (!DRY) { const rt = () => retroAuto().catch((e) => console.error("ретро:", e.message)); setTimeout(rt, 240000).unref(); setInterval(rt, RETRO_AUTO_MS).unref() }
})
onModuleBoot("accept", () => { if (typeof acceptMod.startAccept === "function") acceptMod.startAccept({ DRY }) })
onModuleBoot("tg", () => {
  // вопросы агентов и ветки, готовые к вливу, — в Телеграм с кнопками; ответ идёт тем же путём, что со страницы
  loadTg()
  const label = (t) => [t.tag, t.wave ? String(t.wave).toUpperCase() : "", t.title || ""].filter(Boolean).join(" · ")
  startTg({
      cards: () => inboxCards(),
      who: (k) => {
          const t = TREES.find((x) => x.key === k) || {}
          let ep = null
          try {
              ep = epicOfKey(k)
          } catch {
              /* реестр ещё не прочитан */
          }
          return (t.kind === "orch" ? "Оркестратор" : label({ ...t, tag: t.tag || k })) + (ep ? " · эпик " + ep : "")
      },
      readyMerges: () =>
          ((snapNow() && snapNow().trees) || [])
              .filter((t) => t.kind === "slot" && !t.archived)
              .filter((t) => {
                  try {
                      return readyStg(t, stagesView(t, agentPublic(t.key)))
                  } catch {
                      return false
                  }
              })
              .map((t) => ({ mkey: mergeKey(t), slot: t.key, who: label(t) + (t.epic ? " · эпик " + t.epic : "") })),
      ownerAnswer: (tree, text, id) => ownerAnswer(tree, text, id, { via: "tg" }),
      merge: (slot) => pipelineStart({ action: "merge", slot }, { via: "tg" }),
      dashUrl: process.env.DASH_PUBLIC_URL || "",
      // Всё, что ждёт владельца, кроме вопросов агентов и вливов (их бот шлёт с кнопками сам): ключ — устойчивый, текст — одна мысль.
      notices: () => {
          const out = [], whoOf = (k) => {
              const t = TREES.find((x) => x.key === k) || {}
              return (t.kind === "orch" ? "Оркестратор" : label({ ...t, tag: t.tag || k })) + (t.epic ? " · эпик " + t.epic : "")
          }
          for (const c of inboxCards()) {
              if (c.kind === "deadlock") {
                  const why = "«" + (c.what || "") + "» отклонено " + (c.n || "?") + " раза подряд на том же коде: " + (c.why || "")
                  out.push({ key: "dl|" + c.id, text: "⛔ Тупик правил — " + whoOf(c.tree) + "\n" + why + "\nНужно ваше решение." })
              }
              else if (c.kind === "slotstart") out.push({ key: "ss|" + c.id, text: "▶ " + whoOf(c.tree) + "\nПапка слота готова, план есть — агент ещё не запущен. Запустить слот — на странице." })
              else if (c.kind === "provider") {
                  const why = String(c.why || c.text || "нет баланса или лимит").slice(0, 300)
                  out.push({ key: "pv|" + c.id, text: "⚡ Провайдер моделей не отвечает: " + why + "\nХоды агентов стоят; после починки они продолжатся сами." })
              }
              else if (c.kind === "verify") out.push({ key: "vf|" + c.id, text: "🔎 " + whoOf(c.tree) + "\nАгент изменил файлы (правок: " + (c.edits || "?") + ") — нужна проверка: сборка и тесты." })
          }
          try {
              for (const g of testReqsPublic() || []) {
                  const left = (g.items || []).filter((x) => !["ok", "skip", "run"].includes(x.status))
                  if (!left.length) continue
                  const names = left.map((x) => (TASK_DEFS[x.task] || {}).label || x.task).join(", ")
                  const text = "🧪 " + whoOf(g.tree) + "\nАгент назвал прогоны — не запущено " + left.length + " из " + g.items.length + ": " + names + "."
                  out.push({ key: "tr|" + g.tree + "|" + left.map((x) => x.id || x.task).join(","), text })
              }
          } catch { /* реестр просьб ещё не прочитан */ }
          // упавшие гейты (задачи с gate) за 6 ч, если после них на том же слоте эта задача не позеленела
          const recent = jobList().filter((j) => j.endedAt && Date.now() - j.endedAt < 6 * 3600e3)
          for (const j of recent) {
              const d = TASK_DEFS[j.task]
              if (!d || !d.gate || j.status !== "fail" || /^orchestrator/.test(j.tree || "")) continue
              if (recent.some((x) => x.tree === j.tree && x.task === j.task && x.status === "ok" && (x.endedAt || 0) > j.endedAt)) continue
              out.push({ key: "gf|" + j.id, text: "✗ " + whoOf(j.tree) + "\nУпал гейт «" + (d.label || j.task) + "» (" + j.id + ")" + (j.summary ? ": " + String(j.summary).slice(0, 200) : "") })
          }
          // Ревьюер не стартует из-за маршрута модели: одно сообщение на дерево, снимается первым живым ревью.
          const lastRev = new Map()
          for (const j of recent.filter((x) => x.task === "review")) lastRev.set(j.tree, j)
          for (const [tree, j] of lastRev)
              if (reviewRouteError(j)) {
                  const why = String(j.summary || "").replace(/\s+/g, " ").slice(0, 200)
                  const head = "🧭 " + whoOf(tree) + "\nРевьюер не стартует: похоже, сломан маршрут модели (нет ключа/профиля)."
                  out.push({ key: "rv|" + tree, text: head + "\nЭто не замечание к коду — поправьте маршрут, ревью пойдёт само.\n" + why })
              }
          for (const n of stallNotices()) out.push(n)
          if (unsafeRestart) {
              const why = String(unsafeRestart.why).slice(0, 200)
              const head = "⚠️ Диспетчерскую перезапустили не через restart-dashboard: оборвано прогонов " + unsafeRestart.n + ".\n"
              out.push({ key: "restart|" + unsafeRestart.at, text: head + why + "\nСледующий раз — кнопкой или node tools/restart-dashboard.mjs (сливает очередь)." })
          }
          return out
      },
      summary: (title) => {
          const trees = ((snapNow() && snapNow().trees) || []).filter((t) => !t.archived)
          const eps = openEpics()
          const jobs = jobList().filter((j) => j.endedAt && Date.now() - j.endedAt < 24 * 3600e3)
          const ok = jobs.filter((j) => j.status === "ok").length, bad = jobs.filter((j) => j.status === "fail").length
          const L = [title, "Прогонов за сутки: " + ok + " зелёных, " + bad + " красных. Ждут вашего действия: " + inboxCards().length + "."]
          for (const e of eps) {
              const id = e.id || e
              L.push("", "Эпик " + id + (e.title ? " — " + e.title : "") + ":")
              for (const t of trees.filter((x) => x.kind === "slot" && x.epic === id)) {
                  const st = t.verdict && t.verdict.merged ? "влита ✅" : "впереди staging " + (t.ahead || 0)
                  L.push("• " + label(t) + " — " + st + (t.next && t.next.text ? ". " + String(t.next.text).slice(0, 160) : "") + (t.summary ? "\n  " + String(t.summary).slice(0, 200) : ""))
              }
          }
          return L.join("\n")
      },
  })
  onOwnerAnswer(tgAnswered)
})
// машины ставят свою реализацию до первого возврата прерванных прогонов в очередь (через 7 с): иначе прогон,
// прерванный связью с удалённой машиной, вернулся бы в очередь без знания о машинах
{ const r = startModules({ DRY }); if (r.started.length) console.log("модули:", r.started.join(", ")) }
if (!DRY) setTimeout(() => requeueInterrupted().catch(() => { }), 7000).unref()
if (!DRY) setInterval(() => requeueInterrupted().catch(() => { }), 30000).unref()

// ── монитор машины ──
startCpuSampler()
sampleMachine(); setInterval(sampleMachine, MACHINE_SAMPLE_MS).unref()
sampleStack(); setInterval(sampleStack, 15000).unref()

// ── снимок (git по всем папкам и станции) ──
resetVer()
startSnapshotLoop(); startHeartbeat(); startLoopWatch()
// Восстановленные итоги выдаём после первого снимка, со сверкой ветки и вагона.
if (!DRY) rebuildingNow()?.then(() => retryDeferredResults()).catch(e => console.error("результаты после запуска:", e.message))

// ── HTTP ──
// Сервер — последним: к первому запросу состояние уже загружено. Слушает только HOST (127.0.0.1); Host проверяется на
// каждом запросе (okHost), токен страницы подставляется в index.html и нужен всем изменяющим запросам (http.mjs).
// uiStamp — отметка версии в путях файлов страницы: новая версия файлов получает новый адрес и не берётся из кеша.
const uiStamp = () => {
    try {
        return Math.round(
            Math.max(
                ...[
                    ...["index.html", ...fs.readdirSync(path.join(HERE, "ui")).map((f) => "ui/" + f)].map((f) =>
                        path.join(HERE, f),
                    ),
                    ...Object.values(UI_SHARED),
                ].map((f) => fs.statSync(f).mtimeMs),
            ),
        )
    } catch {
        return 0
    }
}
const UI_TYPES = { css: "text/css; charset=utf-8", svg: "image/svg+xml", png: "image/png" }
let controlKey = null
let controlStopping = false
S.server = http.createServer(async (req, res) => {
  try {
    activity("http " + req.method + " " + String(req.url || "").split("?")[0])
    if (!okHost(req)) return send(res, 403, { error: "неверный Host" }, "text/plain; charset=utf-8")
    const url = new URL(req.url, `http://${req.headers.host}`)
    if (url.pathname === "/api/local-control/identity" && req.method === "GET" && controlKey)
      return send(res, 200, { proof: identityOf(controlKey), pid: process.pid })
    if (url.pathname === "/api/local-control/stop" && req.method === "POST") {
      if (!controlKey || !sameProof(req.headers["x-dispatcher-stop"], stopProof(controlKey)))
        return send(res, 403, { error: "экземпляр не подтверждён" })
      const pub = shardApi().pub(), full = pub && (pub.run || pub)
      const busy = hygieneNow.running || jobList().some((j) => ["running", "waiting"].includes(j.status))
        || [...agents.values()].some((a) => !a.dead && (a.busy || a.pending?.size))
        || (full && ["prep", "running"].includes(full.status))
      if (busy) return send(res, 409, { error: "идёт работа" })
      if (!controlStopping) {
        controlStopping = true
        setDrain({ since: Date.now(), by: "local-control" })
        res.once("finish", () => setImmediate(() => shutdownNow({ procs, agents, noteExit, flushRuns, flushSync, signal: "SIGTERM" })))
      }
      return send(res, 200, { proof: identityOf(controlKey) })
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      const html = fs.readFileSync(path.join(HERE, "index.html"), "utf8").replace("__TOKEN__", TOKEN).split("__UIVER__").join(String(uiStamp()))
      return send(res, 200, html, "text/html; charset=utf-8")
    }
    // страница полного прогона по частям (кнопка «Полный прогон» на линии staging): токен — как у главной страницы
    if (url.pathname==="/efficiency" && req.method==="GET") {
      const html=fs.readFileSync(path.join(HERE,"efficiency.html"),"utf8").replace("__TOKEN__",TOKEN)
      return send(res,200,html,"text/html; charset=utf-8")
    }
    if (url.pathname === "/shard" && req.method === "GET") {
      const html = fs.readFileSync(path.join(HERE, "full-run.html"), "utf8").replace("__TOKEN__", TOKEN)
      return send(res, 200, html, "text/html; charset=utf-8")
    }
    // файлы страницы: /ui/v<отметка>/x.js — вложенные импорты наследуют путь с отметкой, кеш на час
    const uiM = /^\/ui\/(v\d+\/)?[\w.-]+\.(js|css|svg|png)$/.exec(url.pathname)
    if (uiM) {
      const f = UI_SHARED[path.basename(url.pathname)] || path.join(HERE, "ui", path.basename(url.pathname))
      if (!fs.existsSync(f)) return send(res, 404, "нет такого файла", "text/plain; charset=utf-8")
      res.writeHead(200, { "content-type": UI_TYPES[path.extname(f).slice(1)] || "text/javascript; charset=utf-8", "cache-control": url.searchParams.get("v") || uiM[1] ? "max-age=3600" : "no-store" })
      return fs.createReadStream(f).pipe(res)
    }
    if (url.pathname.startsWith("/api/")) return await api(req, res, url)
    send(res, 404, "нет такой страницы", "text/plain; charset=utf-8")
  } catch (e) {
    const conflict = e?.code === "DISPATCHER_STATE_STALE" || e?.code === "DISPATCHER_STATE_BUSY"
    send(res, conflict ? 409 : 500, { error: String(e && e.message || e) })
  }
})
S.server.listen(PORT, HOST, () => {
  try { controlKey = publishLocalControl(DATA, PORT) }
  catch (e) { console.error("локальное управление отключено:", e.message) }
  console.log(`Диспетчерская: http://${HOST}:${PORT}  (данные: ${fwd(DATA)})`)
})
S.server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `Порт ${PORT} занят — диспетчерская уже запущена? http://${HOST}:${PORT}` : e.message); process.exit(1) })
