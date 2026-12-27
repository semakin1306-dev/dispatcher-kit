import { FLASH } from "./flash.mjs"
import { repairChars } from "./token-budget.mjs"
import { flashSlot } from "./flash-slot.mjs"
import { engineerBusy } from "./orch-exception.mjs"
import { manualOrch, orchRequest } from "./settings.mjs";
import { budget, reserveBudget } from "./service-usage.mjs"
import {prepareSessions} from "./orch-start.mjs"
import {scenarioState} from "./efficiency-store.mjs"
import { probe, choose } from "./factory-health.mjs"
import { literalRead } from "./recon-read.mjs"
import { fenced } from "./sandbox.mjs"
import { factory, diskGate, mask } from "../factory.mjs"
import { hints } from "./symbol-index.mjs"
import { quarantine, protect, protectedPaths } from "./audit-tree.mjs"
import { claim, progress, outcome, reserve, pending } from "./attempts.mjs"
import { feature, readBudget, remember, recall, route } from "./reliability.mjs"
import { codeFp } from "./fingerprint.mjs"
import { recordReviewReply } from "./review-findings.mjs"
import { decisionOf, reportBlockOf } from "./protocol.mjs";
// agents.mjs — агенты диспетчерской: оркестраторы эпиков, исполнители слотов и агент бэклога. Запуск и остановка процесса агента
// через адаптер рантайма, лента событий для страницы, решения по запросам разрешений, системная подсказка роли, сессии и их
// продолжение, возобновление после перезапуска, копилка сведений оркестратору, ротация его контекста. Протокол конкретного
// рантайма здесь не собирается — только через runtimes/.
//
// Остальные модули говорят с агентом функциями отсюда: sendUserText, deliver, sendWhenFree, interruptAgent, setAgentModel,
// answerPermission, stopAgent. Изменяемое состояние — S (state.mjs): этот модуль владеет полями agentSessions и orchHeld.
//
// Файлы данных: agents.json — сессия каждого агента (id, прежние id той же беседы, отметка «на середине хода» mid);
// orch-held.json — сведения оркестратору, отложенные до его следующего хода. Тексты системных подсказок — scripts/dev/prompts.
//
// Объект агента живёт в карте agents и переживает остановку процесса: лента (items, rev) переходит в новый процесс того же
// ключа. Главные инварианты: сообщения агенту идут по одной очереди sendQ в порядке отправки, даже пока процесс запускается;
// busy ставит отправка и снимает только итог хода (turn.end) или выход процесса; отметка mid в agents.json снимается
// итогом хода и остановкой человеком — после перезапуска сервера по ней агент продолжает прерванный ход.
import fs from "node:fs";
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { agentState } from "./agent-state.mjs"
import os from "node:os"
import path from "node:path"
import { ownerSaid } from "./orchlog.mjs"
import { scenarioSource } from "./accept-scenario.mjs"
import { EPIC_CLI, EPIC_FILE, HOME, MAIN, PERSONA_PATH, PROJECT, REMOTE, WT, fwd, loadEpics } from "../slots.mjs"
import { ORCH_ROTATE_TOKENS, heldLive, heldPut, orchWake, rotateDue } from "./loops.mjs"
import { execFile, killTree, spawn } from "./spawner.mjs"
import { limitUntil, fallbackModel, freeLimitRecent, isFreeModel, isLimitError, markFreeLimit } from "./balancer.mjs"
import { readJson, saveJson } from "./store.mjs"
import { S } from "./state.mjs"
import { jobList } from "./jobs.mjs"
import { DATA, DRY, FINAL, HERE, ROOT, logEvent, settings, short, sleep } from "./config.mjs"
import { ORCH_TRAINS_RULE, isTrain, normWave, trainCommitWaves } from "./train-rules.mjs"
import { TREES, epicById, epicOfKey, isOrch, openEpics, orchOfKey, treeByKey, trainWaveOf } from "./trees.mjs"
import { exists } from "./git.mjs"
import { late } from "./late.mjs"
import { dashMcpServers } from "./dash-mcp.mjs"
import { waitsForOwner, addCard, ibId, inboxCards, keepCards, saveInbox } from "./inbox.mjs"
import { failKind, retryJitter, turnFailPlan } from "./turn-rules.mjs"
import { kick, touchSnap } from "./snapshot.mjs"
import { agentChanged, bumpVer } from "./events.mjs"
import { noteFetch } from "./digest-ledger.mjs"
import { orchPrimer, toolsSection } from "./prompt.mjs"
import { DESK_KEY, isDesk } from "./desk-rules.mjs"
import { prompt } from "../prompts.mjs"
import { brief } from "./epic-journal.mjs"
import { selfCommitMode, selfCommitOn, selfCommitRule } from "./commit-rules.mjs"
import { slotEnvNote } from "./slot-rules.mjs"
import { turnAct } from "./epic-progress-rules.mjs"
import { BACKLOG_WT, backlogAgentOpts, backlogPerm, backlogPrompt, isBacklogKey, orchBacklog, prepareBacklogTree } from "./backlog-agent.mjs"
import { bashAllowed as policyBashAllowed, bashDenyWhy as policyBashDenyWhy, decide, gitNightRe, guardedBash, hookDecision } from "./agent-policy.mjs"
import { enabled } from "./modules.mjs"
import { proxyEnv, runtime } from "../runtimes/index.mjs"
import { installSlotHooks, writeSlotWave } from "../hooks/commit-msg.mjs"
import { evictable, holdersText, releasePlace, takePlace } from "./agent-places.mjs"
import { adoptLive } from "./restart-rules.mjs"
import { guardEpic, pauseRefusalFor } from "./epic-pause.mjs"

// Агенты — нижний слой: их импортируют почти все модули. Что агент зовёт наверх (перехват ответа, разбор хода, заметки ревью,
// память машины, снимок) — поздней привязкой: те модули сами импортируют этот.
const { save: saveReviewReply } = late("runner.mjs", ["save"])
const { captureReply } = late("accept.mjs", ["captureReply"])
/** «ключ|задача» → когда агенту уже говорили, что он гоняет задачу диспетчерской сам. */
const selfRunSeen = new Map()
const { memInfo } = late("monitor.mjs", ["memInfo"])
const { autoRelay, forgetRelayFacts, inboxAfterTurn, orchPrimerFacts } = late("relay.mjs", ["autoRelay", "forgetRelayFacts", "inboxAfterTurn", "orchPrimerFacts"])
const { recentNotes } = late("review.mjs", ["recentNotes"])
const { snapNow } = late("snapshot.mjs", ["snapNow"])

// Процесс агента стартует по требованию и после AGENT_IDLE_MIN минут без сообщений останавливается (сессия остаётся на диске и
// продолжается при следующем сообщении); запуск при нехватке памяти отказывает.
export const AGENTS_FILE = path.join(DATA, "agents.json")
export const AGENT_IDLE_MIN = Number(process.env.DASH_AGENT_IDLE_MIN) || 1440

/** Модели ролей из конфига проекта (`agent.models`); пусто — умолчание рантайма. */
export const DEFAULT_MODEL = { orch: PROJECT.agent.models.orch || "", slot: PROJECT.agent.models.slot || "", review: PROJECT.agent.models.review || "", reviewB: PROJECT.agent.models.reviewB || "" }
/** Харнес, назначенный самому слоту в реестре эпиков (`runtime`), или "" — слот идёт на харнес роли. */
export function slotRuntime(key) {
  if (!key || isOrch(key) || isBacklogKey(key)) return ""
  const reg = loadEpics()
  for (const e of reg.epics || []) {
    const s = (e.slots || []).find((z) => z.slot === key)
    if (s && typeof s.runtime === "string") return s.runtime
  }
  return ""
}

/** Настройки агента эпика из реестра (`epic.agent`): свои харнесы и модели ролей. */
export function epicAgentOf(key) {
  const id = epicOfKey(key)
  if (!id) return {}
  const e = (loadEpics().epics || []).find((x) => x.id === id)
  if (e?.decomposition) return {...e.agent,decomposed:true}
  return e && e.agent && typeof e.agent === "object" ? e.agent : {}
}

/** Харнес агента: свой у слота → свой у эпика → харнес роли из конфига проекта. */
export function runtimeNameFor(key, project = PROJECT) {
  const per = (project.agent && project.agent.runtimes) || {}
  const epic = (epicAgentOf(key).runtimes) || {}
  // Пульт — роль оркестратора: тот же харнес и та же модель (DeepSeek Flash на подписке Go), но своя папка — диспетчерская.
  const role = isOrch(key) || isBacklogKey(key) || isDesk(key) ? "orch" : "slot"
  return slotRuntime(key) || epic[role] || per[role] || project.agent.runtime
}

/** Модель, назначенная самому слоту в реестре эпиков (переопределение роли slot), или "": у слота может быть своя
 *  модель — так на тестовых слотах сравнивают качество разных провайдеров, не трогая модель всей роли. */
export function slotModel(key) {
  if (!key || isOrch(key) || isBacklogKey(key)) return ""
  const reg = loadEpics()
  for (const e of reg.epics || []) {
    const s = (e.slots || []).find((z) => z.slot === key)
    if (s && typeof s.model === "string") return s.model
  }
  return ""
}

/** Модель агента: выбор в чате → модель слота → настройки страницы → конфиг проекта. Агент бэклога — как оркестратор. */
export const modelFor = (key, model = "") =>
  String(model || "").trim() ||
  process.env.DASH_TEST_MODEL ||
  slotModel(key) ||
  epicModelOf(key) ||
  (isBacklogKey(key)
    ? settings.modelBacklog || settings.modelOrch || DEFAULT_MODEL.orch
    : isOrch(key) || isDesk(key)
      ? settings.modelOrch || DEFAULT_MODEL.orch
      : settings.modelSlot || DEFAULT_MODEL.slot)

/** Модель роли из настроек эпика (`epic.agent.models.<роль>`): свой эпик — свои модели, конфиг проекта не трогаем. */
export function epicModelOf(key) {
  const a = epicAgentOf(key), m = a.models || {}
  const role = isOrch(key) || isBacklogKey(key) ? "orch" : "slot"
  return typeof m[role] === "string" ? m[role] : ""
}

/** Папка готовых стартовых сообщений слотов (не путать с текстами подсказок scripts/dev/prompts). */
export const PROMPTS_DIR = path.join(WT, "_workspaces", "prompts")
export const PERSONA_FILE = PERSONA_PATH
const WAVES_REL = path.join(".claude", "plans", "waves")
const readPersona = () => { try { return fs.readFileSync(PERSONA_FILE, "utf8") } catch { return "" } }
const moduleOn = (id) => { try { return enabled(id) } catch { return false } }

/**
 * Стартовое сообщение слота без готового промпта: персона инженера слота и план волны — план и есть бриф.
 * Общие правила — первыми и одинаковыми у всех слотов; метки слота, ветка и план — в конце.
 */
// Внутри диспетчерской роль и правила коммита уже переданы через systemPrompt.
// Автономный экспорт для отдельного клиента остаётся самодостаточным.
export function genSlotPrompt(key, { standalone = true } = {}) {
  const x = slotOf(key); if (!x) return null
  const ot = TREES.find((t) => t.kind === "orch" && t.epic === epicOfKey(key)) || TREES.find((t) => t.kind === "orch"), orch = ot && ot.path; if (!orch) return null
  const waves = path.join(orch, WAVES_REL), num = (/wv-(\d{4})/i.exec(x.branch || "") || [])[1] || trainWaveOf(key).slice(3) // поезд — план вагона в работе
  const plan = num && fs.existsSync(waves) ? fs.readdirSync(waves).find((f) => f.startsWith("WV-" + num) && f.endsWith(".md")) : null
  const persona = standalone && readPersona().split(/\r?\n---\r?\n/).slice(1).join("\n---\n").trim()
  const planPath = plan ? fwd(path.join(waves, plan)) : null
  if (x.readOnly) {
    const brief = planPath && !standalone && factory("sandbox") ? "План исследования приложен ниже." :
      planPath ? "Прочитай план исследования `" + planPath + "`." : "Запроси у оркестратора недостающий план исследования."
    return "Разведка " + x.slot + " · только чтение. " + brief +
      " Верни вывод со ссылками на код и открытые вопросы. Не меняй файлы, не запускай сборку, тесты, коммит или влив.\n"
  }
  let scenario = ""
  if (planPath && PROJECT.accept?.specGlob) {
    try {
      const code = scenarioSource(fs.readFileSync(planPath, "utf8"), "WV-" + num)
      if (code) scenario = "Сверь с кодом и включи сценарии в спеку волны " + PROJECT.accept.specGlob + " до ревью.\n" + code
    } catch { scenario = "Проверь блок accept-playwright в плане и подготовь исполняемые тесты до ревью." }
  }
  const task = [
    prompt("slot-task"), prompt("review-class"), scenario,
    ...(standalone ? [factory("sandbox") ? prompt("factory-commit") : selfCommitRule(selfCommitMode(settings))] : []),
    "Общие правила сессий: `" + fwd(path.join(waves, "agent-briefs", "SESSIONS-common-rules.md")) + "` — прочитай.",
    "Ты — исполнитель слота `" +
      x.slot +
      "`" +
      (num ? ", волна WV-" + num : "") +
      ". Рабочая папка `" +
      fwd(path.join(WT, x.slot)) +
      "`, ветка `" +
      x.branch +
      "` от `staging`. Окружение поднято диспетчерской.",
    planPath
      ? "**Твой бриф — план волны `" +
        planPath +
        "`.** Отдельного брифа не будет: прочитай план целиком (источник, «Что было», устройство, «Решения», «Станции», «Манифест слота», «Не делаем»)."
      : "Плана волны в папке эпика не нашлось: ответь блоком со статусом ВОПРОС и попроси оркестратора назвать файл плана.",
  ].join("\n\n")
  return (persona ? persona + "\n\n=====\nЗАДАЧА СЛОТА\n=====\n\n" : "") + task + "\n"
}

// Файлы сторонних авторов сохраняем целиком. Снимаем только точный дубль штатной персоны.
export function slotFileTask(text) {
  const persona = readPersona().split(/\r?\n---\r?\n/).slice(1).join("\n---\n").trim()
  const prefix = persona + "\n\n=====\nЗАДАЧА СЛОТА\n=====\n\n"
  return persona && text.startsWith(prefix) && text.slice(prefix.length).trim() ? text.slice(prefix.length) : text
}

function proofInstructions() {
  const base = prompt("factory-proof")
  if (!PROJECT.file) return base
  const file = path.join(path.dirname(PROJECT.file),"project","factory-proof.md")
  return fs.existsSync(file) ? base+"\n"+fs.readFileSync(file,"utf8") : base
}

const AFTER_DEPLOY = prompt("after-deploy", { standRun: fwd(HOME) + "/scripts/dev/run-on-stand.mjs" })

/** Правила оркестратора: постоянные — первыми; эпик и список слотов (меняются с новыми волнами) — последним абзацем. */
function orchSystemPrompt(key) {
  const EPIC = epicById(epicOfKey(key)) || { id: epicOfKey(key), slots: [] }
  const live = EPIC.slots.filter((x) => !x.archived), slots = live.map((x) => x.tag + " = слот " + x.slot + " (" + x.title + ", ветка " + x.branch + ")").join("; ")
  return [
    ...(factory("proof") ? [proofInstructions()] : []),
    prompt("orch-system", { main: fwd(MAIN), epicCli: EPIC_CLI }),
    ...(factory("economy") ? [prompt("factory-scenario")] : []),
    ...(moduleOn("release") ? [AFTER_DEPLOY] : []),
    toolsSection(),
    ...(live.some(isTrain) ? [ORCH_TRAINS_RULE] : []),
    ...(moduleOn("backlog") ? [orchBacklog()] : []),
    "ЭПИК «" + (EPIC.title || EPIC.id) + "». Исполнителей-слотов у тебя " + live.length + ": " + slots + ".",
  ].join("\n\n")
}

/** Системная подсказка роли: оркестратор, агент бэклога или исполнитель слота (персона + правила передачи и коммита). */
/** Пульт: агент правит код самой диспетчерской в её папке установки, а не проект. */
function deskSystemPrompt() {
  return [prompt("desk-system", { desk: fwd(ROOT), main: fwd(MAIN) }), toolsSection()].join("\n\n")
}

export function agentSystemPrompt(key) {
  if (isBacklogKey(key)) return backlogPrompt()
  if (isDesk(key)) return deskSystemPrompt()
  if (isOrch(key)) return orchSystemPrompt(key)
  if (treeByKey(key)?.readOnly) return [
    "Ты исследуешь код только для чтения. Следуй правилам проекта. Не меняй файлы, не запускай сборку, тесты, публикацию и команды записи.",
    "Ответь по плану со ссылками. При конфликте контрактов добавь отдельный блок text со строками ВОПРОС, Координация: конфликт и предложение, ДАЛЬШЕ: ОРКЕСТРАТОРУ.",
    "Читай из корня слота. Используй cat -n файл или rg -n слово файл, до 8 путей через пробел. Без конвейеров и скриптов. Скобки в путях заключай в одинарные кавычки.",
    "При сбое bwrap запроси разовое чтение той же командой. Без правок и секретов. Ответ на русском.",
  ].join("\n")
  const persona = readPersona()
  return [persona,
    factory("sandbox") ? prompt("factory-commit") : selfCommitRule(selfCommitMode(settings)),
    prompt("slot-system"),
    factory("proof") ? proofInstructions() : "",
    feature("memory") || feature("quality") ? prompt("slot-evidence") : "",
    toolsSection({ slot: true }),
    ...(moduleOn("release") ? [AFTER_DEPLOY] : []),
    envNoteFor(key)].filter(Boolean).join("\n\n")
}

/** Что агенту слота знать об окружении его папки (зависимости, сборка) — правило области, slot-rules.mjs. */
function envNoteFor(key) { const x = slotOf(key); return x ? slotEnvNote(x) || "" : "" }

// ───────────────────────────── сессии, возобновление, копилка оркестратора ─────────────────────────────

export const saveSessions = () => saveJson(AGENTS_FILE, S.agentSessions || {}, 1)
const sessions = () => S.agentSessions || (S.agentSessions = {})

/** mid — агент на середине хода (время начала). Ставится при отправке сообщения, снимается итогом хода и остановкой человеком;
 *  перезапуск диспетчерской процесс убивает, а отметка остаётся — после старта такие агенты продолжают сами (resumeInterrupted). */
export function markMid(key, at) {
  const s = S.agentSessions && S.agentSessions[key]; if (!s || DRY) return
  if (at) { if (s.mid === at) return; if (s.pausedTurn?.resetAt) delete s.pausedTurn; delete s.formatStop; s.mid = at } else { if (!s.mid) return; delete s.mid }
  saveSessions()
}
export const RESUME_TEXT = prompt("resume")
/** Агенту, чей процесс жил между ходами и снят перезапуском: процесс поднят в той же сессии — продолжай. */
export const RESUME_IDLE_TEXT = prompt("resume-idle")

/** live — процесс агента запущен (ставится по событию сессии, снимается любым выходом процесса при живом сервере). */
export function markLive(key, on) {
  const s = S.agentSessions && S.agentSessions[key]; if (!s || DRY) return
  if (on) { if (s.live) return; s.live = Date.now() } else { if (!s.live) return; delete s.live }
  saveSessions()
}

/**
 * Отметки live по журналу событий: агенты, жившие к остановке прошлого запуска (restart-rules.mjs liveAtStop), получают
 * live, если её нет, — возобновление не зависит от того, оставил ли отметку остановленный код. → ключи с новой отметкой.
 */
export function adoptJournalLive(found) {
  if (DRY) return []
  const ks = adoptLive(sessions(), found)
  if (ks.length) { saveSessions(); logEvent("agent.live.journal", { keys: ks }) }
  return ks
}

const orchFirst = (x, y) => (isOrch(y) ? 1 : 0) - (isOrch(x) ? 1 : 0)
/** Прерванные перезапуском агенты эпика: оркестратор первым, потом слоты. keys — ключи деревьев, которые можно будить. */
// Пауза останавливает процесс и снимает mid. Храним только факт незавершённого хода, без текста и разрешений.
export function rememberPausedTurn(a, epic) {
  const s = sessions()[a.key]
  if (!s || DRY || !a.busy || a.pinging || a.stopping || a.commitUntil || a.turnKind === "triz" || a.turnKind === "commit-plan" || a.turnKind === "discussion") return
  s.pausedTurn = { epic, at: Date.now(), id: s.id, wave: a.turnWave || "" }
  saveSessions()
}
let restoring = false
export async function restorePausedTurns() {
  if (DRY || restoring || settings.autoResume === false) return
  restoring = true
  try {
    for (const [k, s] of Object.entries(sessions())) {
      if (manualOrch() && isOrch(k)) continue
      const p = s.pausedTurn
      if (!p || p.resetAt > Date.now() || pauseRefusalFor(k, "возобновление агента") || (feature("attempts") && pending(DATA,k))) continue
      const t = treeByKey(k), a = agents.get(k)
      if (a && !a.dead && a.stopping) continue
      if (!t || t.archived || t.epic !== p.epic || s.id !== p.id || (p.wave && p.wave !== waveOfAgent(k)) || (a && !a.dead && a.busy)) {
        delete s.pausedTurn
        saveSessions()
        logEvent("agent.resume.skip", { key: k, why: "состояние слота изменилось" })
        continue
      }
      try {
        const ag = await ensureAgent(k)
        if (ag.busy || pauseRefusalFor(k, "возобновление агента")) continue
        const current = sessions()[k]
        if (current?.pausedTurn !== p || current.id !== p.id || (p.wave && p.wave !== waveOfAgent(k))) continue
        if (p.resetAt && limitUntil(ag.limitWindows)) continue
        const reason = p.resetAt ? "Лимит сброшен." : "Эпик продолжен после паузы."
        deliver(ag, reason + " Сверь git status и продолжай незавершённую задачу. Не повторяй команды коммита, вливания и выката.", "resume")
        delete current.pausedTurn
        saveSessions()
        logEvent("agent.resume", { key: k, why: reason })
      } catch (e) { console.error("возобновление после паузы:", k, e.message) }
    }
  } finally { restoring = false }
}
export function interruptedKeys(keys, list = sessions()) {
  return keys.filter((k) => list[k] && !list[k].pausedTurn && list[k].mid).sort(orchFirst)
}
/** Агенты, чей процесс жил до перезапуска между ходами (без отметки mid): их сессии поднимаются снова, оркестратор первым. */
export function liveIdleKeys(keys, list = sessions()) {
  return keys.filter((k) => list[k] && list[k].live && !list[k].mid && !list[k].pausedTurn).sort(orchFirst)
}
/**
 * Разбудить агентов после перезапуска: прерванных посреди хода — текстом RESUME_TEXT, живших между ходами — текстом
 * RESUME_IDLE_TEXT (их процессы перезапуск тоже снял, и поезда стояли, пока их не будили руками — ночь 27.11). Занятых
 * пропускаем (уже продолжают сами); живых между ходами — не больше свободных мест предела агентов слотов: иначе каждый
 * следующий вытеснял бы предыдущего. Между агентами — пауза gapMs: одновременный запуск упирается в память машины.
 * → ключи, которым ушло сообщение.
 */
export async function resumeInterrupted(keys, { gapMs = 4000, idle = true } = {}) {
  const done = [], mid = interruptedKeys(keys), rest = idle ? liveIdleKeys(keys) : []
  const liveSlots = () => [...agents.values()].filter((x) => !x.dead && !x.stopping && slotAgentKey(x.key) && (x.rt || x.ready)).length
  for (const k of [...mid, ...rest]) {
    if (manualOrch() && isOrch(k)) continue
    const isMid = mid.includes(k)
    if (agents.get(k)?.busy) continue
    if (feature("attempts") && pending(DATA,k)) { logEvent("agent.resume.blocked",{key:k}); continue }
    if (pauseRefusalFor(k, "возобновление агента")) { markLive(k, false); continue } // 04.12: эпик на паузе не возобновляется после перезапуска
    try {
      if (!isMid && slotAgentKey(k) && liveSlots() >= PROJECT.limits.slots) { markLive(k, false); continue }
      const a = await ensureAgent(k)
      if (a.busy) continue
      deliver(a, isMid ? RESUME_TEXT : RESUME_IDLE_TEXT, "resume")
      logEvent("agent.resume", { key: k, idle: !isMid })
      done.push(k)
    } catch (e) {
      console.error("возобновление " + k + ":", e.message)
    }
    await sleep(gapMs)
  }
  return done
}

// Для воспроизведения старых событий. Текущий сторож проверяет конкретные станции в waitWatch.
export const IDLE_NUDGE_MIN = Number(process.env.DASH_IDLE_NUDGE_MIN) || 20, IDLE_NUDGE_EVERY_MIN = 60
export const IDLE_NUDGE_TEXT = prompt("idle-nudge", { min: IDLE_NUDGE_MIN })

// Сведения оркестратору, которые его решения не требуют (loops.mjs orchWake), не будят его отдельным ходом: копятся и уезжают
// попутно в начале следующего настоящего сообщения (withPrimer). Файл переживает перезапуск.
export const ORCH_HELD_FILE = path.join(DATA, "orch-held.json")
const HELD_MAX = 20
export function loadOrchHeld() { S.orchHeld = readJson(ORCH_HELD_FILE, {}) || {} }
const saveHeld = () => { if (!DRY) saveJson(ORCH_HELD_FILE, S.orchHeld || {}) }
/**
 * Отложить сведение оркестратору до его следующего хода. about — предмет сведения: { tree — слот, what — уточнение
 * (задача|ввод), kind — вид, если не по тексту }. Новое о том же предмете
 * заменяет старое (loops.mjs heldPut); длинное обрезается с пометкой, копилка держит последние HELD_MAX — иначе
 * попутный блок раздул бы следующее сообщение.
 */
export function holdForOrch(key, text, about = {}) {
  if (manualOrch() && isOrch(key)) {
    logEvent("orch.local",{key,kind:about?.kind || orchWake(text).kind,tree:about?.tree,chars:String(text || "").length})
    return
  }
  if (!S.orchHeld) S.orchHeld = {}
  const t = String(text || "").trim(); if (!t) return
  // Вид и «устаревает с вливом» — по тексту из одной таблицы (loops.mjs ORCH_MSG), а не со слов зовущего.
  const w = orchWake(t), { tree = "", what = "" } = about || {}, kind = (about && about.kind) || w.kind
  const item = { at: Date.now(), text: short(t, 1500), kind, ...(tree ? { tree, what, untilMerge: kind === "slot-ready" || w.untilMerge } : {}) }
  S.orchHeld[key] = heldPut(S.orchHeld[key], item, HELD_MAX)
  logEvent("orch.held", { key, kind, tree: tree || undefined, chars: t.length, brief: brief(t) }); saveHeld()
}
/** Слот для проверки копилки при выдаче: нет в эпиках — null; иначе влит ли он по снимку (снимка нет — не влит). */
const heldSlotOf = (tree) => {
  if (!treeByKey(tree)) return null
  const snap = snapNow(), t = snap && (snap.trees || []).find((x) => x.key === tree)
  return { merged: !!(t && t.verdict && t.verdict.merged && !(t.ahead > 0)) }
}
// Забрать копилку одним блоком «Попутно: …» и сразу очистить (и на диске): сведение уходит ровно один раз. Устаревшее
// к этому моменту (слота нет, слот влит) не уходит вовсе — оркестратор принял бы его за действующее.
function takeHeld(key, slotOf = heldSlotOf) {
  const all = S.orchHeld && S.orchHeld[key]; if (!all || !all.length) return ""
  delete S.orchHeld[key]; saveHeld()
  const { keep, drop } = heldLive(all, slotOf)
  if (drop.length) logEvent("orch.held.drop", { key, n: drop.length, trees: [...new Set(drop.map((x) => x.tree))].join(",") })
  if (!keep.length) return ""
  return "── Попутно: сведения диспетчерской, накопленные без отдельного хода (решения не требовали) ──\n" + heldDigest(keep)
}

/** Сколько сведений и знаков кладём в блок «Попутно»: за день таких блоков 33 по 13 КБ — это 430 КБ контекста. */
export const HELD_KEEP = 12;
export const HELD_CHARS = 300;

/**
 * Текст блока «Попутно»: последние HELD_KEEP сведений, каждое до HELD_CHARS знаков. Остальное — счётчиком: сведения
 * «решения не требовали», и самые новые всегда важнее старых. Чистая функция — отдельно, чтобы было чем проверить.
 */
export function heldDigest(items = [], hhmm = (at) => new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })) {
  const unique = new Map()
  for (const x of items) {
    const key = JSON.stringify([x.tree, x.key, x.text])
    unique.delete(key)
    unique.set(key, x)
  }
  items = [...unique.values()]
  const keep = items.slice(-HELD_KEEP), cut = items.length - keep.length;
  const line = (x) => {
    const text = String(x.text || "").replace(/\n+/g, " ").trim();
    return "- " + hhmm(x.at) + " " + (text.length > HELD_CHARS ? text.slice(0, HELD_CHARS) + "…" : text);
  };
  return keep.map(line).join("\n") + (cut > 0 ? "\n(ещё " + cut + " сведений — спроси, если нужно)" : "");
}

export const agentSession = (key) => sessions()[key]
// После перезапуска размер контекста относится только к той же беседе.
export function resumedContext(saved, id) {
  return id && saved?.id === id && Number.isSafeInteger(saved.ctxTok) && saved.ctxTok > 0 ? saved.ctxTok : 0
}
export function loadSessions() { S.agentSessions = readJson(AGENTS_FILE, {}) || {} }
export const agents = new Map() // ключ → агент

/** Последняя сессия рантайма для папки (продолжение, когда своей записи в agents.json нет). */
function slotHistory(session) {
  if (session && jobList().some(j => j.reviewSessions && Object.values(j.reviewSessions).some(s => s.id === session.id))) return null
  return session
}
export const latestSession = (cwd) => cwd ? slotHistory(runtime().latestSession(cwd)) : null
/** Рабочая папка агента: у агента бэклога — своё дерево кода, у остальных — папка дерева, если она уже есть на диске. */
export const agentCwd = (key) => { if (isDesk(key)) return ROOT; if (isBacklogKey(key)) return BACKLOG_WT; const t = treeByKey(key); return t && exists(t.path) ? t.path : null }

// ───────────────────────────── лента агента ─────────────────────────────

/**
 * Новая запись ленты агента. rev растёт с каждой записью: страница забирает ленту с последнего известного rev.
 * Лента держит последние 600 записей — память сервера не растёт с длиной беседы.
 */
export function push(a, item) {
  item.rev = ++a.rev; if (!item.at) item.at = Date.now()
  if (item.t === "user" && item.owner && isOrch(a.key)) ownerSaid(a.key, item.text, item.at, item.by || "") // слово владельца переживает перезапуск
  a.items.push(item); if (a.items.length > 600) a.items.splice(0, a.items.length - 600)
  a.lastActive = Date.now(); agentChanged(a.key, a.rev); if (item.t !== "assistant" && item.t !== "tool") bumpVer("agent:" + item.t)
  return item
}
/** Запись ленты изменилась на месте (дописывается ответ, закончился инструмент): новый rev, чтобы страница её перечитала. */
export function touch(a, item) { item.rev = ++a.rev; a.lastActive = Date.now(); agentChanged(a.key, a.rev); return item }
export const itemById = (a, id) => a.items.find((x) => x.id === id)

/** Строка ленты по виду инструмента и нейтральному вводу (runtimes/index.mjs, NeutralInput). */
export function toolSummary(kind, input) {
  const i = input || {}
  switch (kind) {
    case "bash": return { line: short(i.command, 400), kind, desc: i.description ? short(i.description, 140) : "" }
    case "read": return { line: i.path || "", kind }
    case "write": return { line: i.path || "", kind, body: short(i.content, 800) }
    case "edit": return { line: i.path || "", kind, old: short(i.old, 700), neu: short(i.neu, 700) }
    case "search": return { line: `${i.pattern || ""}${i.path ? "  в " + i.path : ""}`, kind }
    default: return { line: i.text != null ? String(i.text) : short(JSON.stringify(i.raw ?? i), 300), kind: "other" }
  }
}

// ───────────────────────────── права ─────────────────────────────

/** Пока открыто разрешение коммита (кнопка «Коммит»), агент слота может add/commit в своей ветке без вопроса. */
export const COMMIT_GRANT_MS = 15 * 60e3
/** Папки диспетчерской: её код, данные и реестр эпиков. Агентам — только чтение и её собственные инструменты. */
export const GUARDED_DIRS = [HOME, DATA, path.dirname(EPIC_FILE)].map(fwd)
export const GIT_NIGHT_OK = gitNightRe(REMOTE)
/** Режим «без владельца» включён (до срока autoOwnerUntil): политике прав — расширенный набор git-команд слота. */
export const nightOn = () => (settings.autoOwnerUntil || 0) > Date.now()
/** Агент слота (не оркестратор и не агент бэклога). */
export const slotAgentKey = (key) => !!key && !isOrch(key) && !isBacklogKey(key)
/** Команда трогает папки диспетчерской не чтением и не её инструментом. */
export const protectedBash = (seg) => guardedBash({ guarded: GUARDED_DIRS, home: HOME }, seg)

/** Всё, что политике прав нужно знать об агенте сейчас (agent-policy.mjs). */
// Разбирать патч тем же Git, который будет его применять. Только изменения
// существующих обычных файлов, без переименований, смены режима и ссылок.
function patchFiles(key, dir, file) {
  const slot = epicById(epicOfKey(key))?.slots.find(s => !s.archived && !s.readOnly && path.join(WT, s.slot) === dir)
  if (!slot || fs.realpathSync(dir) !== dir || fs.realpathSync(file) !== file) return []
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size > 2 ** 20) return []
  const input = fs.readFileSync(file)
  const git = (...args) => execFileSync("git", args, { cwd: dir, input, encoding: "utf8", timeout: 2000, stdio: ["pipe","pipe","pipe"] })
  if (git("symbolic-ref", "--short", "HEAD").trim() !== slot.branch) return []
  if (git("apply", "--summary", "-").trim()) return []
  const files = git("apply", "--numstat", "-z", "-").split("\0").filter(Boolean)
  return files.map(row => {
    const name = /^\d+\t\d+\t([\w./-]+)$/.exec(row)?.[1]
    if (!name || name.split("/").some(part => !part || /^\.{1,2}$|^\.git$/i.test(part))) throw Error("неподходящий путь")
    const full = path.join(dir, name)
    if (fs.realpathSync(full) !== full || !fs.lstatSync(full).isFile()) throw Error("не обычный файл")
    return name
  })
}

export function policyCtx(a) {
  return {
    patchFiles: (dir, file) => patchFiles(a.key, dir, file),
    key: a.key, epic: epicOfKey(a.key), role: isOrch(a.key) ? "orch" : "slot",
    roots: [agentCwd(a.key), a.cwd, a.key ? path.join(WT, a.key) : null].filter(Boolean),
    commitOpen: !!(a.commitUntil && a.commitUntil > Date.now()), selfCommit: !factory("sandbox") && slotAgentKey(a.key) && selfCommitOn(settings),
    night: nightOn(), full: !!settings.fullPermissions, project: PROJECT, guarded: GUARDED_DIRS, home: HOME,
    tmp: [os.tmpdir(), "/tmp"], remote: REMOTE,
  }
}
export const bashAllowed = (a, command) => policyBashAllowed(policyCtx(a), command)
export const bashDenyWhy = (a, command) => policyBashDenyWhy(policyCtx(a), command)

/** Нейтральный запрос разрешения: { kind, name?, command?, path?, input? } (событие `permission` годится как есть). */
const neutralReq = (req) => { const i = (req && req.input) || {}; return { kind: req.kind, name: req.name || "", command: req.command ?? i.command, path: req.path ?? i.path, input: i } }

/** Решение диспетчерской по запросу разрешения: "allow", { deny } (отказ с причиной агенту) или null (карточка человеку). */
export function autoDecide(a, req) {
  const r = neutralReq(req)
  if (isBacklogKey(a.key)) return backlogPerm(r)
  const d = decide(policyCtx(a), r)
  if (d === "allow" && feature("reads") && a.turnWave) return readBudget(a.cwd,req) || d
  if (d && d.deny) logEvent("perm.deny", { key: a.key, tool: r.kind, why: String(d.deny).slice(0, 200), ...(r.command ? { cmd: String(r.command).slice(0, 160) } : {}) })
  return d
}

/** Номер волны агента слота: вагон в работе у поезда, иначе из ветки (пусто — номер неизвестен). */
export function scenarioFor(key,previewWave) {
  const t=treeByKey(key)
  if(!factory("economy") || t?.kind!=="slot" || t.archived)return null
  const wave=previewWave || waveOfAgent(key)
  const {planFileOf,wagonPlanFile}=late("stations.mjs",["planFileOf","wagonPlanFile"])
  const file=wave && (t.train?wagonPlanFile(t,wave):planFileOf({...t,wave}))
  return scenarioState(t,wave,file)
}
export function waveOfAgent(key) {
  try { const tw = trainWaveOf(key); if (tw) return tw } catch { /* не поезд */ }
  const x = slotOf(key); return x ? normWave(x.branch || "") : ""
}
/** Номер для строки Wave и номера, под которыми коммит законен → { cur, allowed } (поезд — train-rules.mjs trainCommitWaves). */
export function commitWavesOf(key) {
  const w = waveOfAgent(key); let t = null
  try { const snap = snapNow(); t = snap && (snap.trees || []).find((x) => x.key === key) } catch { /* снимка нет (тест, старт) — только текущий вагон */ }
  if (t && t.train && Array.isArray(t.wagons)) return trainCommitWaves(t.wagon || w, t.wagons)
  return { cur: w, allowed: w ? [w] : [] }
}
export const wavesOfAgent = (key) => commitWavesOf(key).allowed

// Хук commit-msg ставит строку Wave в коммиты агента слота: хук — один раз за жизнь сервера на папку, номер — перед каждым сообщением.
const hooked = new Set()
function ensureSlotHooks(a) {
  if (DRY || hooked.has(a.key)) return
  try {
    installSlotHooks(a.cwd)
    hooked.add(a.key)
  } catch (e) {
    push(a, {
      id: "hook-" + a.rev,
      t: "status",
      text: "Хук подписи коммита не поставлен: " + e.message + " — строку «Wave:» агенту придётся писать самому.",
      bad: true,
    })
  }
}
// Номер вагона у поезда меняется между сообщениями, поэтому файл номера для хука переписывается перед каждой отправкой.
function syncSlotWave(a) {
  if (DRY) return
  try { writeSlotWave(a.cwd, commitWavesOf(a.key)) } catch (e) { logEvent("slot.wave.error", { key: a.key, error: String(e.message || e).slice(0, 160) }) }
}

// ───────────────────────────── события рантайма ─────────────────────────────

/** Нормализованное событие рантайма (runtimes/index.mjs) → лента агента, сессии, разрешения, итог хода. */
export function onAgentMsg(a, ev) {
  if (!ev) return
  if (a.operation || a.runtimeName === "codex") {
    if ((ev.type === "text" || ev.type === "text.delta") && ev.text) a.turnOutput = true
    if (ev.type === "permission" || ev.type === "hook") a.permissionSeen = true
    if (ev.type === "exit" || ev.type === "error") {
      try { finishOperation(a,{ok:false}) } catch (e) { console.error("Исход хода:",e.message) }
    }
  }
  switch (ev.type) {
    case "session": {
      // Ответ — в ту сессию, что спросила: prev — прежние id той же беседы, если процесс её продолжил под новым id.
      const o = sessions()[a.key], prev = !ev.replaced && o && o.id !== ev.id && a.sessionId === o.id ? [o.id, ...(o.prev || [])].slice(0, 6) : o && o.id === ev.id ? o.prev || [] : []
      if (ev.replaced) { a.resumed = false; a.ctxTok = 0 }
      a.sessionId = ev.id; if (ev.model) a.model = ev.model
      sessions()[a.key] = { id: ev.id, at: Date.now(),
        ...(o?.formatStop && !a.busy ? {formatStop:o.formatStop} : {}),
        ...(resumedContext(o, ev.id) ? { ctxTok: o.ctxTok } : {}),
        ...(o?.id === ev.id && o.usageTotal ? {usageTotal:o.usageTotal} : {}),
        ...(o?.pausedTurn && o.id === ev.id ? { pausedTurn: o.pausedTurn } : {}), ...(prev.length ? { prev } : {}),
        ...(a.busy && a.turnAt ? { mid: a.turnAt } : {}), ...(DRY ? {} : { live: Date.now() }) }
      saveSessions()
      push(a, { id: "init-" + a.rev, t: "status", text: `Сессия ${String(ev.id).slice(0, 8)}${a.model ? " · модель " + a.model : ""}` })
      return
    }
    case "text.delta":
      if (!ev.text) { a.live = push(a, { id: ev.msgId, t: "assistant", text: "", live: true }); return }
      if (a.live && a.live.id === ev.msgId) { a.live.text += ev.text; touch(a, a.live) }
      return
    case "text": {
      const it = itemById(a, ev.msgId)
      if (it) { if (ev.text) it.text = ev.text; it.live = false; touch(a, it) } else if (ev.text) push(a, { id: ev.msgId, t: "assistant", text: ev.text })
      return
    }
    case "tool.start":
      if (itemById(a, ev.id)) return
      a.turnTools = (a.turnTools || 0) + 1
      // Наблюдаемые повторные чтения. В журнал не пишем пути, команды и содержимое.
      const classified = ev.input?.commandActions?.some(x => x.type === "read" || x.type === "search")
      if (classified || ev.kind === "read" || (ev.kind === "bash" && /(?:^|[\s'"])(?:cat|head|tail|sed|rg|grep|less)\s/.test(ev.input?.command || ""))) {
        const cache = a.recentReads ||= new Set()
        const input = ev.kind === "bash" ? ev.input.command : ev.input
        const key = fingerprint(JSON.stringify([a.sessionId, a.turnWave, ev.kind, input]))
        a.reads = (a.reads || 0) + 1
        if (cache.has(key)) {
          a.rereads = (a.rereads || 0) + 1
          if (factory("economy") && a.rereads===3) logEvent("efficiency.reads",{tree:a.key,wave:a.turnWave})
        }
        if (cache.size >= 300) cache.delete(cache.values().next().value)
        cache.add(key)
      } else if (["edit","write"].includes(ev.kind)) a.recentReads?.clear()
      push(a, { id: ev.id, t: "tool", name: ev.name, ...toolSummary(ev.kind, ev.input), status: "run" })
      try { noteFetch(a.key, ev.kind, ev.input) } catch { /* учёт выжимок не должен ронять агента */ }
      try { if (ev.kind === "bash") noteSelfRun(a, ev) } catch { /* замечание не должно ронять агента */ }
      return
    case "tool.end": {
      const it = itemById(a, ev.id)
      if (it) { it.status = ev.ok ? "ok" : "err"; it.result = short(ev.result, 700); touch(a, it) }
      return
    }
    case "budget.usage":
      if (a.tokenHold) {
        try {
          if (!a.tokenHold.progress(a.runtimeName,ev.usage)) return
        } catch(e) { logEvent("budget.error",{key:a.key,why:e.message}) }
        logEvent("budget.interrupt",{key:a.key,wave:a.turnWave})
        a.rt.interrupt()
      }
      return
    case "turn.end":
      if (a.switching || (a.operation && a.operation.row.state !== "sent")) return
      if (feature("attempts") && a.turnWave && !DRY && !a.operation && !a.busy) return
      return turnEnded(a, ev)
    // рантайм начал ход сам (очередь сообщений у рантайма без постоянного процесса): агент снова занят
    case "turn.start": a.busy = true; a.turnAt = Date.now(); if (a.turnKind !== "discussion") markMid(a.key, a.turnAt); return
    case "hook": {
      // PreToolUse-хук: политика смотрит каждый вызов, в том числе пропущенный разрешающими правилами Claude Code.
      // Отказ — с причиной агенту; «спросить» — обычная карточка разрешения человеку; молчание — обычный порядок.
      const d = hookDecision(policyCtx(a), ev) || (feature("reads") && a.turnWave ? readBudget(a.cwd,ev) : null)
      if (d && d.deny) {
        try {
          const cmd = ev.input && ev.input.command ? { cmd: String(ev.input.command).slice(0, 160) } : {}
          logEvent("perm.deny", { key: a.key, tool: ev.kind, why: String(d.deny).slice(0, 200), ...cmd })
        } catch { /* журнал */ }
        push(a, { id: "hook-deny-" + ev.id, t: "status", text: d.deny })
      }
      try { a.rt.answerHook(ev.id, d) } catch { /* агент уже закрыт */ }
      return
    }
    case "permission.closed": {
      a.pending.delete(ev.id)
      const item = itemById(a, "perm-" + ev.id)
      if (item) { item.status = "denied"; touch(a, item) }
      return
    }
    case "permission": {
      // Политика решает сама (разрешить или отказать с причиной агенту); чего не решила — карточка человеку, и агент ждёт.
      const limit = feature("reads") && a.turnWave && ev.kind === "bash" && readBudget(a.cwd,ev)
      const read = a.fencedRead && settings.fullPermissions && ev.manual && ev.input?.localReadCandidate && literalRead(a.cwd,ev.input.command)
      const dec = ["discussion","conflict"].includes(a.turnKind) ? { deny: "Режим обсуждения без дополнительных прав" } :
        limit || (read ? autoDecide(a,{...ev,kind:"bash"}) : ev.manual ? null : autoDecide(a, ev))
      if (read && dec === "allow") logEvent("recon.read",{key:a.key})
      if (dec && dec.deny) {
        try {
          a.rt.answerPermission(ev.id, { allow: false, message: dec.deny })
        } catch {
          /* агент уже закрыт */
        }
        push(a, { id: "deny-" + ev.id, t: "status", text: dec.deny })
        return
      }
      if (dec === "allow") { try { a.rt.answerPermission(ev.id, { allow: true }) } catch { /* агент уже закрыт */ } return }
      if (a.fencedRead) logEvent("recon.permission", {key:a.key, local:!!ev.input?.localReadCandidate, full:!!settings.fullPermissions, literal:literalRead(a.cwd,ev.input?.command)})
      a.pending.set(ev.id, ev); a.permAt = Date.now() // с какого момента агент ждёт разрешения
      push(a, { id: "perm-" + ev.id, t: "perm", reqId: ev.id, name: ev.name, ...toolSummary(ev.kind, ev.input), status: "wait" })
      return
    }
    case "limits": {
      a.limits = { limit: ev.limit, util: ev.util, status: ev.status, resetsAt: ev.resetsAt, at: Date.now() }
      a.limitWindows ??= new Map()
      a.limitWindows.set(ev.limit,a.limits)
      return
    }
    case "stderr": {
      a.lastErr = short(ev.text, 300)
      if (slotAgentKey(a.key) && a.runtimeName !== "codex" && !feature("attempts") && !a.turnTools && isLimitError(ev.text)) swapToFallback(a)
      return
    }
    case "error":
      settleBudget(a,null)
      a.dead = true; a.busy = false; releaseShared(a.key)
      try { logEvent("agent.start.error", { key: a.key, error: short(ev.message, 200) }) } catch { /* журнал */ }
      push(a, { id: "err-" + a.rev, t: "status", text: "Не удалось запустить агента: " + ev.message, bad: true })
      return
    case "exit": {
      settleBudget(a,null)
      a.dead = true; a.busy = false; a.pending.clear(); releaseShared(a.key)
      if (a.stopping) markMid(a.key, 0) // остановил человек или простой — не возобновлять; при перезапуске диспетчерской событие не доходит, отметка остаётся
      markLive(a.key, false) // процесс вышел при живом сервере — после перезапуска сам не поднимается (при перезапуске отметка остаётся)
      logEvent("agent.end", { key: a.key, code: ev.code ?? null, stopping: !!a.stopping, why: a.stopWhy || "" })
      const ok = ev.code === 0 || a.stopping
      push(a, {
        id: "end-" + a.rev,
        t: "status",
        text: ok
          ? "Агент остановлен" + (a.stopWhy ? " (" + a.stopWhy + ")" : "") + ". Сессия сохранена — следующее сообщение продолжит её."
          : `Агент завершился (код ${ev.code})${a.lastErr ? ": " + a.lastErr : ""}`,
        bad: !ok,
      })
      return
    }
  }
}

/**
 * Итог хода агента. Порядок важен: сначала «агент свободен» и снятие mid (перехват ответа и разбор хода ниже могут сразу
 * отправить ему следующее сообщение), затем журнал, перехват ответа (captureReply), решение о ротации контекста оркестратора,
 * разбор хода (inboxAfterTurn — передачи, команды) и строка итога в ленте. Каждый шаг в своём try: сбой одного не должен
 * оставить агента «занятым» или лишить ход разбора.
 */
/**
 * Пауза перед повтором и класс ошибки — в turn-rules.mjs (02.12.2026: ход Т6 оборвался ECONNRESET и никто этого не
 * заметил 3,4 ч; 03.12: 429/402 положили все слоты, потому что повторы не различали лимит и баланс).
 */
export { turnFailPlan };

/** Тревога после исчерпания повторов: слоту — оркестратору карточкой, оркестратору — владельцу дедлоком. */
function turnFailEscalate(a, ev) {
  const why = short(ev.why || "ошибка рантайма", 220);
  try {
    if (isOrch(a.key)) {
      push(a, { id: "tfx-" + a.rev, t: "status", text: "Ход обрывается " + a.turnFails + "-й раз подряд — зову владельца.", bad: true });
      if (!inboxCards().some((c) => c.tree === a.key && /ход обрывается/.test(String(c.why || c.text || "")))) {
        addCard({ id: ibId(), kind: "deadlock", scope: "agent", tree: a.key, to: a.key, what: "ход агента обрывается", why, n: a.turnFails, since: Date.now(), at: Date.now() });
        saveInbox();
      }
      return;
    }
    if (inboxCards().some((c) => c.kind === "relay" && c.tree === a.key && /ход обрывается/.test(String(c.text || "")))) {
      push(a, { id: "tfx-" + a.rev, t: "status", text: "Ход обрывается " + a.turnFails + "-й раз подряд — карточка оркестратору уже отправлена.", bad: true });
      return;
    }
    push(a, { id: "tfx-" + a.rev, t: "status", text: "Ход обрывается " + a.turnFails + "-й раз подряд — передаю оркестратору.", bad: true });
    const text =
      "[Диспетчерская] У слота " + a.key + " ход обрывается " + a.turnFails + "-й раз подряд, повторы не помогли: " + why +
      ". Реши: дать продолжение, перезапустить рантайм или разобраться с провайдером.";
    const card = { id: ibId(), kind: "relay", tree: a.key, to: "orchestrator", toTag: "ОРК", text, at: Date.now() };
    addCard(card);
    saveInbox();
    if (settings.autoTrain) setTimeout(() => autoRelay(card.id), 1500);
  } catch (e) { console.error("тревога об оборванном ходе:", (e && e.message) || e); }
}

/**
 * Команда агента, которая на самом деле задача диспетчерской: её ставит очередь (job, отпечаток, машина, станция),
 * а собственный прогон агента нигде не зачтётся и забьёт контекст (02.12.2026: ~450 таких прогонов за день).
 */
export const SELF_RUN_RE = [
  ["security:check", /(^|[^\w-])security:check\b/],
  ["jest", /(^|[^\w-])jest\b/],
  ["vitest", /(^|[^\w-])vitest\b/],
  ["tsc", /(^|[^\w-])tsc\b/],
  ["сборка пакетов", /pnpm\s+(?:--filter\s+\S+\s+)?(?:run\s+)?build\b/],
];

/** Имя задачи диспетчерской, которую агент запускает сам, или "" — обычная команда. */
export function selfRunOf(cmd) {
  const text = String(cmd || "");
  for (const [name, re] of SELF_RUN_RE) if (re.test(text)) return name;
  return "";
}

/** Замечание агенту: не чаще раза в 30 мин на задачу, и только агентам слотов (у оркестратора свои задачи). */
function noteSelfRun(a, ev) {
  if (isOrch(a.key) || isBacklogKey(a.key)) return;
  const what = selfRunOf(ev.input && (ev.input.command || (ev.input.raw && ev.input.raw.command)));
  if (!what) return;
  const k = a.key + "|" + what, now = Date.now();
  if (now - (selfRunSeen.get(k) || 0) < 30 * 60e3) return;
  selfRunSeen.set(k, now);
  try { logEvent("agent.selfrun", { key: a.key, what, cmd: short(String((ev.input && ev.input.command) || ""), 160) }) } catch { /* журнал */ }
  push(a, {
    id: "selfrun-" + a.rev,
    t: "status",
    text:
      "Ты запускаешь «" + what + "» сам — это прогон диспетчерской: он не зачтётся (нет отпечатка кода, машины и станции), " +
      "а станция останется непройденной. Нужен прогон — попроси строкой «ПРОГНАТЬ <задача>=<ввод>».",
  });
}

/**
 * Провайдер моделей лёг (402 «нет баланса» и подобное): одна карточка владельцу на всю диспетчерскую, а не по слоту.
 * Снимается первым же успешным ходом — тогда и телеграмма правится в «уже не ждёт» (boot: notices).
 */
function providerDown(a, why) {
  try {
    if (!inboxCards().some((c) => c.kind === "provider")) {
      addCard({ id: ibId(), kind: "provider", tree: a.key, why: short(why || "нет баланса провайдера", 300), at: Date.now() })
      saveInbox()
    }
    logEvent("provider.down", { key: a.key, why: short(why || "", 200) })
  } catch (e) { console.error("карточка провайдера:", (e && e.message) || e) }
}

function providerUp(a) {
  try {
    if (!inboxCards().some((c) => c.kind === "provider"))
      return
    keepCards((c) => c.kind !== "provider")
    saveInbox()
    logEvent("provider.up", { key: a.key })
  } catch { /* карточка не должна ронять ход */ }
}

function memoryScope(key, wave, fp) {
  return { epic:epicOfKey(key), key, wave, branch:slotOf(key)?.branch, fp }
}

function finishOperation(a, ev) {
  const op = a.operation
  if (!op) return false
  a.operation = null
  const format=(ev.formatFailed || ev.flashBlocked) && op.row.model===FLASH && !a.turnTools && !a.turnOutput && !a.permissionSeen
  const state = ev.outcomeUncertain ? "unknown" : format ? "rejected" : outcome(ev, a.turnTools || a.turnOutput || a.permissionSeen)
  const fb = !format && !limitUntil(a.limitWindows) && a.turnKind !== "discussion" && state === "rejected" && !a.stopping && !op.row.previous && fallbackModel("slot",epicAgentOf(a.key))
  if (fb && a.rt.confirmModel && fb !== op.row.model && op.row.wave === waveOfAgent(a.key)) {
    progress(op,"refused")
    reserve(op,fb)
    const msg = a.operationText
    a.operationText = ""
    a.cancelReserve = false
    a.switching = true
    a.rt.confirmModel(fb, () => a.cancelReserve || a.stopping || op.row.wave !== waveOfAgent(a.key)).then(() => {
      if (a.dead || a.stopping || a.cancelReserve || op.row.wave !== waveOfAgent(a.key)) throw Error("Слот остановлен или сменился вагон")
      a.model = fb
      push(a,{id:"reserve-ok-"+a.rev,t:"status",text:"Отказ до начала работы подтверждён. Резервная модель — " + fb})
      logEvent("agent.reserve",{key:a.key,model:fb,runtime:a.runtimeName,wave:op.row.wave, attempt:op.row.attempt, previous:op.row.previous})
      deliver(a,msg,op.row.kind,{ reserveOp:op, owner:op.row.kind === "owner", repeated:true })
    }).catch(err => {
      a.busy = false
      a.operation = null
      markMid(a.key,0)
      push(a,{id:"reserve-"+a.rev,t:"status",bad:true,text:"Проверьте резерв. "+err.message})
      progress(op,"unknown")
    }).finally(() => { a.switching = false }).catch(err => console.error("Резерв:",err.message))
    return true
  }
  a.operationText = ""
  if (state === "unknown" && feature("isolate")) {
    progress(op,"capturing")
    const attempt = op.row.attempt
    quarantine(DATA,a.cwd,attempt).then(dir => logEvent("agent.quarantine",{key:a.key,attempt,dir}))
      .catch(e => logEvent("agent.quarantine",{key:a.key,attempt,error:e.message}))
      .finally(() => progress(op,"unknown")).catch(e => console.error("Карантин",e.message))
  } else progress(op,state)
  logEvent("agent.receipt",{key:a.key,model:op.row.model,runtime:a.runtimeName,wave:op.row.wave, attempt:op.row.attempt, state})
  if (state === "unknown") {
    push(a,{id:"unknown-"+a.rev,t:"status",bad:true,text:"Исход неизвестен. Проверьте процесс и изменения. Попытка " + op.row.attempt})
  }
  return false
}

// В файл попадает только привязка к сессии. Повторы действий и перенос разрешений запрещены.
export function quotaResume(a,ev,session,epic,now=Date.now()) {
  const resetAt = limitUntil(a.limitWindows,now)
  if (!resetAt || !epic || !session?.id || session.id !== a.sessionId || ev.outcomeUncertain || ev.foreignSession ||
      a.stopping || a.commitUntil || a.pinging || !["msg","results","resume"].includes(a.turnKind) ||
      outcome(ev,a.turnTools || a.turnOutput || a.permissionSeen) !== "rejected") return null
  return {epic,at:now,id:session.id,wave:a.turnWave || "",resetAt}
}

function turnEnded(a, ev) {
  const repair=a.tokenHold?.id
  settleBudget(a,ev.usage,ev.flashInterrupted ? {basis:"flash-interrupted"} : undefined)
  const guarded = !!a.operation
  if (guarded && (ev.foreignSession || a.operation.row.wave !== waveOfAgent(a.key))) ev = {ok:false,why:"Сменилась сессия или волна"}
  if (guarded) {
    try { if (finishOperation(a,ev)) return }
    catch (e) {
      push(a,{id:"ledger-"+a.rev,t:"status",bad:true,text:"Проверьте журнал попыток: "+e.message})
      a.busy = false
      return
    }
  }
  if (a.turnWave && !DRY && factory("proof")) {
    a.protecting = protect(DATA,a.cwd).catch(e => {
      a.protectedError = e.message
      logEvent("factory.protected",{key:a.key,why:e.message})
      push(a,{id:"protected-"+a.rev,t:"status",bad:true,text:e.message})
    }).finally(() => { a.protecting = null })
  }
  touchSnap(a.key); kick() // ход закончен — следующий снимок берёт слот заново
  if (Number.isSafeInteger(ev.ctxTokens) && ev.ctxTokens > 0) {
    a.ctxTok = ev.ctxTokens
    const saved = sessions()[a.key]
    if (a.sessionId && saved?.id === a.sessionId) {
      saved.ctxTok = a.ctxTok
      if (ev.usageTotal) saved.usageTotal = ev.usageTotal
      else delete saved.usageTotal
    }
  }
  a.busy = false; a.live = null; a.realEndAt = Date.now(); markMid(a.key, 0)
  const sec = a.turnAt ? Math.round((Date.now() - a.turnAt) / 1000) : Math.round((ev.ms || 0) / 1000)
  a.lastTurn = { at: Date.now(), sec, ok: !!ev.ok, why: ev.why || "" }
  // Ход оборвался ошибкой рантайма (сеть, таймаут, внутренняя ошибка ACP): ответа нет, и без повтора об этом никто
  // не узнает — агент просто замолчит (02.12.2026, Т6: 3,4 ч тишины на ECONNRESET). Повторяем сами с паузой, после
  // исчерпания попыток — тревога оркестратору.
  if (!ev.ok) {
    // Отменённый ход (прервали сами: ротация контекста, остановка агента, слово владельца) — не сбой рантайма:
    // повторять нечего, и тревога тут была бы ложной (03.12.2026: ротация оркестратора дала «cancelled»).
    const why = String(ev.why || "");
    if (guarded && (ev.formatFailed || ev.flashBlocked) && !DRY && sessions()[a.key]) {
      sessions()[a.key].formatStop={wave:a.turnWave || waveOfAgent(a.key),why:short(mask(why),160)}
      saveSessions()
    }
    const wait = quotaResume(a,ev,sessions()[a.key],epicOfKey(a.key))
    if (wait && !DRY && settings.autoResume !== false) {
      sessions()[a.key].pausedTurn = wait
      saveSessions()
      a.turnFails = 0
      logEvent("agent.quota.wait",{key:a.key, wave:wait.wave, resetAt:wait.resetAt})
      push(a,{id:"quota-"+a.rev,t:"status",text:"Жду сброса лимита до " + new Date(wait.resetAt).toLocaleString("ru-RU")})
    }
    else if (ev.outcomeUncertain) {
      a.turnFails = 0
      if (!guarded) push(a, { id: "unknown-" + a.rev, t: "status", bad: true, text: "Исход хода неизвестен; проверьте изменения перед повтором." })
      logEvent("agent.turn.unknown", { key: a.key, why: why.slice(0, 120) })
    }
    else if (a.stopping || /cancel|interrupt|abort|отмен|прерв|останов/i.test(why)) {
      a.turnFails = 0
      try { logEvent("agent.turn.cancelled", { key: a.key, why: why.slice(0, 120) }) } catch { /* журнал */ }
    }
    // Один и тот же итог хода рантайм может прислать дважды (прерывание + отмена): считаем его один раз.
    else if (Date.now() - (a.lastFailAt || 0) < 2000) { /* тот же ход */ }
    else {
    a.lastFailAt = Date.now()
    a.turnFails = (a.turnFails || 0) + 1
    const kind = failKind(why), plan = turnFailPlan(a.turnFails, kind)
    try { logEvent("agent.turn.failed", { key: a.key, why: String(ev.why || "").slice(0, 200), attempt: plan.try, kind }) } catch { /* журнал */ }
    if (plan.pause) {
      // Баланс провайдера: повтор — тот же отказ, а другие слоты продолжат шторм. Одна карточка владельцу, без повтора.
      providerDown(a, why)
      push(a, { id: "tfb-" + a.rev, t: "status", text: "Провайдер моделей не может ответить (" + short(why, 140) + "): повтор не ставлю — зову владельца.", bad: true })
    }
    else if (a.turnKind === "triz" || a.turnKind === "discussion") { a.turnFails = 0 } // диагностика не порождает новые ходы при сбое
    else if (guarded) turnFailEscalate(a,ev)
    else if (manualOrch() && isOrch(a.key)) { a.turnFails = 0 }
    else if (plan.retryIn) {
      const wait = retryJitter(a.key, plan.retryIn)
      push(a, {
        id: "tf-" + a.rev,
        t: "status",
        text: "Ход оборвался (" + kind + "): " + short(ev.why || "ошибка рантайма", 140) + ". Повторю через " + Math.round(wait / 1000) + " с (попытка " + plan.try + ").",
        bad: true,
      })
      const n = plan.try
      setTimeout(() => {
        try {
          if (a.dead || a.busy || a.stopping || a.turnFails !== n) return
          deliver(a, prompt("turn-retry", { why: short(ev.why || "ошибка рантайма", 200) }), "turn-retry")
        } catch (e) { console.error("повтор оборванного хода", a.key, (e && e.message) || e) }
      }, wait)
    }
    else turnFailEscalate(a, ev)
    }
  }
  else { a.turnFails = 0; providerUp(a) }
  try { // итог хода — в журнал эпика: токены и (у оркестратора) было ли в ходе действие
    let text = ""; for (let i = a.items.length - 1; i >= 0; i--) { const x = a.items[i]; if (x.t === "user") break; if (x.t === "assistant" && x.text) { text = x.text; break } }
    if (feature("memory") && !DRY && ev.ok && a.turnWave && a.turnWave === waveOfAgent(a.key)) {
      const scope = memoryScope(a.key,a.turnWave,null)
      a.savingMemory = codeFp(a.cwd,true).then(fp => remember(DATA,{...scope,fp},factory("redact") ? mask(text) : text)).catch(e => console.error("Память слота:",e.message))
    }
    const u = ev.usage || {}
    if (ev.ok && ["results","owner"].includes(a.turnKind) && a.turnFindingIds?.length && !DRY) {
      const report = reportBlockOf(text) || text
      const matched = recordReviewReply(jobList().filter(j => a.turnResultJobs?.includes(j.id)), a.key, a.turnFindingIds, factory("redact") ? mask(report) : report)
      if (ev.dispute && repair && !a.tokenHold && a.model===FLASH && a.turnKind==="results" && matched===a.turnFindingIds.length) {
        const j=jobList().find(x=>x.id===ev.dispute.job && x.tree===a.key && a.turnResultJobs?.includes(x.id))
        if (j?.flashOnly && j.reported && j.flashReservation===ev.dispute.screen && j.audit?.id===ev.dispute.snapshot) {
          j.flashDispute={...ev.dispute,repair}
          logEvent("review.disputed",{key:a.key,id:j.id,wave:a.turnWave,matched})
        }
      }
      // Сохраняем также явный отказ автора. Он остаётся открытым после перезапуска.
      saveReviewReply()
      logEvent("review.reply", {key:a.key, wave:a.turnWave, matched, expected:a.turnFindingIds.length})
    }
    logEvent("agent.turn", {
      key: a.key, runtime: a.runtimeName, model:a.model, wave: a.targetWave || a.turnWave || undefined,
      kind: a.turnKind, activeWave: a.turnWave || undefined, turnId: a.turnId, reason: a.turnReason, tools: a.turnTools, measured: !!ev.usage,
      session: a.sessionId ? fingerprint(a.sessionId) : undefined, reads: a.reads, rereads: a.rereads, repeated: a.turnRepeated,
      edits: ev.flashFiles?.length ?? turnEdits(a), files: ev.flashFiles, findingIds: a.turnFindingIds, decision: decisionOf(text)?.word, action: turnAct(text),
      sec, contextBefore: a.contextBefore, rotationCandidate: a.contextBefore > SLOT_ROTATE_TOKENS,
      ok: !!ev.ok,
      in: u.in || 0,
      out: u.out || 0,
      cr: u.cacheRead || 0,
      cw: u.cacheWrite || 0,
      // ctx — размер контекста на последнем вызове модели в ходе: именно он перечитывается каждый раунд.
      ctx: ev.ctxTokens || a.ctxTok || 0,
      cost: Math.round((ev.cost || 0) * 1e4) / 1e4,
      ...(isOrch(a.key) ? { act: turnAct(text) } : {}),
      chars: String(text || "").length,
      brief: brief(text),
    })
  } catch { /* журнал не должен ронять агента */ }
  try { if (a.turnKind !== "discussion" && ev.ok) captureReply(a) } catch { /* перехват не должен ронять агента */ }
  if (isOrch(a.key) && !a.rotateDue && settings.orchRotate === true && rotateDue(a.ctxTok)) {
    a.rotateDue = true
    push(a, {
      id: "rot-" + a.rev,
      t: "status",
      text:
        "Контекст оркестратора — " +
        Math.round(a.ctxTok / 1000) +
        " тыс. токенов (порог " +
        Math.round(ORCH_ROTATE_TOKENS / 1000) +
        " тыс.): каждый ход перечитывает его целиком. Следующее сообщение начнёт новую сессию — с памятью из файлов плана эпика и последних ответов.",
    })
  }
  try {
    if (ev.ok) inboxAfterTurn(a)
  } catch (e) {
    console.error("разбор хода агента", a.key, (e && e.stack) || e)
    try {
      logEvent("turn.after.error", { key: a.key, error: String((e && e.message) || e).slice(0, 300) })
    } catch {
      /* журнал */
    }
  }
  push(a, { id: "res-" + a.rev, t: "result", ok: !!ev.ok, sec: Math.round((ev.ms || 0) / 1000), cost: ev.cost || 0, text: ev.why || "" })
  for (const it of a.items) if (it.t === "tool" && it.status === "run") { it.status = "ok"; touch(a, it) }
}

// ───────────────────────────── слоты ─────────────────────────────

/** Запись слота в открытых эпиках по ключу (имени папки); null — слота нет или эпик закрыт. */
export const slotOf = (key) => { for (const e of openEpics()) { const x = e.slots.find((z) => z.slot === key); if (x) return x } return null }
export const epicOfSlot = (key) => openEpics().find((e) => e.slots.some((z) => z.slot === key)) || null
/** Папка слота готовится (slot-up): агенту в неё пока рано. */
export const slotPreparing = (key) => jobList().some((j) => j.tree === key && j.task === "slot-up" && !FINAL.includes(j.status))

// ───────────────────────────── запуск и остановка ─────────────────────────────

/** Параметры процесса по роли: агент бэклога — без автоприёма правок и без пользовательских настроек рантайма. */
export const roleOpts = (key) => {
  if (isBacklogKey(key)) return backlogAgentOpts()
  if (treeByKey(key)?.readOnly) return { readOnly:true, sandbox:"read-only", network:false, acceptEdits:false, userSettings:false, mcpServers:{} }
  return { acceptEdits:true, userSettings:true, mcpServers:dashMcpServers({epic:epicOfKey(key)}) }
}

// ── предел агентов слотов (agent-places.mjs): свой `limits.slots` и общий для проектов дома `limits.shared` ──
const SHARED = PROJECT.limits.shared
/** Снять место общего предела, которое держит агент key этого процесса. */
const releaseShared = (key) => { if (SHARED) try { releasePlace(SHARED.dir, { key }) } catch { /* папка мест недоступна — место снимет следующий счёт */ } }

/**
 * Место под агента слота key. Предел занят — уступает молчащий агент слота этого проекта (останавливается, сессия
 * сохраняется); молчащих нет — исключение с причиной: кто занят и где поднять предел. Вызывающие (передачи, кнопка
 * запуска) обращаются с ним как с отказом по памяти: передача остаётся в очереди и уйдёт, когда место освободится.
 */
function makeRoom(key) {
  const live = () => [...agents.values()].filter((x) => !x.dead && !x.stopping && x.key !== key && slotAgentKey(x.key) && (x.rt || x.ready))
  const yieldPlace = (a, why) => {
    a.stopWhy = "место под агента " + key + " (" + why + ")"
    push(a, { id: "yield-" + a.rev, t: "status", text: "Остановлен: место под агента " + key + " (" + why + "). Сессия сохранена — следующее сообщение продолжит её." })
    logEvent("agent.yield", { key: a.key, for: key, why })
    releaseShared(a.key); stopAgent(a)
  }
  const own = live(), limit = PROJECT.limits.slots
  // BL-0232: чужой эпик место не отдаёт. При пределе новый слот встаёт в очередь, а не гасит молчащего соседа.
  const myEpic = (epicOfSlot(key) || {}).id || ""
  const sameEpic = (a) => ((epicOfSlot(a.key) || {}).id || "") === myEpic
  if (own.length >= limit) {
    const a = myEpic ? evictable(own, { sameEpic }) : null
    if (!a) throw new Error(`предел агентов слотов проекта — ${limit} (\`limits.slots\`), все в работе: ${own.map((x) => x.key).join(", ")}. Агент запустится, когда один из них закончит ход`)
    yieldPlace(a, "предел проекта " + limit)
  }
  if (!SHARED) return
  let r = takePlace(SHARED.dir, SHARED.slots, { project: PROJECT.name, key })
  if (!r.ok) {
    const a = myEpic ? evictable(live(), { sameEpic }) : null
    if (a) { yieldPlace(a, "общий предел дома " + SHARED.slots); r = takePlace(SHARED.dir, SHARED.slots, { project: PROJECT.name, key }) }
  }
  if (!r.ok) {
    const why = `общий предел агентов слотов нескольких проектов — ${SHARED.slots} (\`shared.limits.slots\`), места заняты: ${holdersText(r.holders)}`
    throw new Error(why + ". Агент запустится, когда место освободится")
  }
}

/**
 * Запустить процесс агента для ключа (resume — продолжить прошлую сессию). Живой или ещё запускающийся агент — как есть.
 * Отказ: сухой режим, у слота нет папки, свободной памяти меньше ~1,5 ГБ (процесс агента не поместится и уронит машину).
 * Лента прежнего объекта агента переходит в новый — человек видит беседу целиком, а не с момента перезапуска процесса.
 */
// Бронируем ключ до первого await: два одновременных обращения должны разделить процесс и очередь сообщений.
const prepareOrch = prepareSessions({
  ensure: ensureAgent, log: logEvent,
  blocked: k => DRY || pauseRefusalFor(k, "подготовка беседы") || !!agentSession(k)?.pausedTurn ||
    !!(agents.get(k) && !agents.get(k).dead) || !!startingAgents.get(k)
})
const startingAgents = new Map()
export function startAgent(key, options) {
  if (startingAgents.has(key)) return startingAgents.get(key)
  const pending = Promise.resolve().then(() => launchAgent(key, options)).finally(() => startingAgents.delete(key))
  startingAgents.set(key, pending)
  return pending
}

async function launchAgent(key, { resume = false, model = "", discussion = false } = {}) {
  const old = agents.get(key); if (old && !old.dead && (old.rt || old.ready)) return old // живой или ещё запускается
  guardEpic(key, "агент") // 04.12: эпик на паузе — ни один его агент не запускается, даже если его позвали из таймера
  if (DRY) throw new Error("сухой режим: агенты не запускаются")
  if (isBacklogKey(key)) await prepareBacklogTree() // дерево кода агента бэклога — до запуска
  const cwd = agentCwd(key); if (!cwd) throw new Error("у слота нет папки")
  diskGate(DATA)
  diskGate(cwd)
  const isolated = slotAgentKey(key) && !!epicAgentOf(key).decomposed
  if (isolated && (!factory("sandbox") || !factory("proof") || !budget)) throw Error("Для Flash нужны изоляция, доказательства и бюджет")
  const rt = runtime(isolated ? "opencode" : runtimeNameFor(key))
  let mem = null; try { mem = await memInfo() } catch { /* монитора машины нет — без проверки памяти */ }
  if (mem && mem.freeCommitGB < 1.5) throw new Error(`мало памяти для агента: свободно ${mem.freeCommitGB.toFixed(1)} ГБ лимита выделения (нужно ~1,5)`)
  if (slotAgentKey(key)) makeRoom(key)
  const prevS = sessions()[key]
  // Пульт не подхватывает чужую сессию из папки репозитория: только свою запись в agents.json.
  const latest = isolated || isDesk(key) ? null : slotHistory(rt.latestSession(cwd))
  const sid = !isolated && resume && !process.env.DASH_TEST_NO_RESUME ? (prevS && prevS.id) || (latest || {}).id || null : null // DASH_TEST_NO_RESUME — пробы не трогают настоящие сессии
  const wave = waveOfAgent(key)
  const hidden = wave && !DRY && factory("proof") ? await protect(DATA,cwd,true) :
    slotAgentKey(key) && !DRY && factory("sandbox") ? await protectedPaths(cwd) : []
  if (!isolated && slotAgentKey(key) && factory("sandbox") && rt.name !== "codex") throw Error("Строгая песочница слота поддерживает только Codex")
  const pinned = !!(model || slotModel(key) || epicModelOf(key) || process.env.DASH_TEST_MODEL)
  let pool = []
  if (wave && feature("route") && !sid && !model && !slotModel(key) && !epicModelOf(key) && !process.env.DASH_TEST_MODEL) {
    try {
      const t = treeByKey(key)
      const { planFileOf, wagonPlanFile } = late("stations.mjs", ["planFileOf","wagonPlanFile"])
      const file = trainWaveOf(key) ? wagonPlanFile(t,wave) : planFileOf({ ...t,wave })
      const routes = JSON.parse(process.env.DASH_MODEL_ROUTES || "{}")
      if (file) {
        const plan = fs.readFileSync(file,"utf8")
        model = route(plan,rt.name,routes)
        const level = /^Сложность:[ \t]*(простая|обычная|сложная)[ \t]*\r?$/im.exec(plan)?.[1]?.toLowerCase()
        const variants = routes?.[rt.name]?.[level]
        if (factory("routing") && Array.isArray(variants)) {
          pool = variants.filter(x => typeof x === "string" && x.trim()).map(x => x.trim())
          model = pool[0] || model
        }
      }
      if (model) logEvent("agent.route",{key,wave,model})
    } catch (e) { console.error("Маршрут модели:",e.message) }
  }
  model = modelFor(key, model)
  if (isolated && model!==FLASH) throw Error("Для этой задачи нужен Flash через OpenCode Go")
  if (factory("routing") && !DRY && rt.name === "codex" && (wave || isOrch(key))) {
    const role = wave ? "slot" : "orch"
    const wanted = model, row = await probe()
    const busy = [...agents.values()].filter(x => !x.dead && x.busy).map(x => x.model)
    model = choose(row,wanted,pinned ? "" : fallbackModel(role,epicAgentOf(key)),pool,busy,sid && prevS?.model)
    logEvent("factory.route",{key,wave,role,wanted,model,runtime:rt.name,health:row.health,changed:model !== wanted})
  }
  // Бесплатная модель и лимит уже ловили в этом процессе — не тратим ход на заведомый отказ, стартуем на резерве.
  let presetFallback = ""
  if (!feature("attempts") && slotAgentKey(key) && isFreeModel(model) && freeLimitRecent()) {
    try { const fb = fallbackModel("slot", epicAgentOf(key)); if (fb && fb !== model) { presetFallback = model; model = fb } } catch { /* резерва нет */ }
  }
  const a = {
    key,
    cwd,
    runtimeName: rt.name,
    rt: null,
    proc: null,
    items: old ? old.items : [],
    rev: old ? old.rev : 0,
    pending: new Map(),
    busy: false,
    live: null,
    dead: false,
    lastActive: Date.now(),
    sessionId: sid || null,
    resumed: !!sid,
    ctxTok: resumedContext(prevS, sid),
    rotateDue: isOrch(key) && settings.orchRotate === true && rotateDue(resumedContext(prevS, sid)),
    model,
    startedAt: Date.now(),
  }
  if (wave && feature("index") && !sid && !DRY) {
    try {
      const t = treeByKey(key)
      const { planFileOf, wagonPlanFile } = late("stations.mjs", ["planFileOf","wagonPlanFile"])
      const file = trainWaveOf(key) ? wagonPlanFile(t,wave) : planFileOf({...t,wave})
      const refs = file && await hints(DATA,cwd,fs.readFileSync(file,"utf8"))
      if (refs) a.symbols = {wave,text:prompt("slot-symbols",{refs})}
    } catch (e) { console.error("Индекс слота",e.message) }
  }
  if (wave && feature("memory") && (!sid || factory("routing") && prevS?.model !== model)) {
    await old?.savingMemory
    const scope = memoryScope(key, wave, await codeFp(cwd,true))
    const memory = recall(DATA,scope)
    if (memory) a.memory = { wave, text:prompt("slot-memory",{memory}) }
  }
  agents.set(key, a)
  if (!old) { try { for (const n of recentNotes(key)) push(a, { ...n }) } catch { /* ревью выключено */ } } // свежие ответы ревьюера видны и в новой сессии
  // Пока процесса нет, агент уже в списке: сообщения встают в очередь до запуска и не теряются.
  let ready; a.ready = new Promise((r) => { ready = r }); a.sendQ = a.ready
  try {
    if (slotAgentKey(key)) ensureSlotHooks(a)
    const limits = rt.name === "codex" && wave ? { guardAttempts:feature("attempts"), readTokens:feature("reads") ? 2048 : 0 } : {}
    const role = isOrch(key) ? "orch" : "slot"
    const managed = isOrch(key) || (wave && !feature("attempts"))
    const backup = rt.name === "codex" && managed && !pinned && !discussion && fallbackModel(role,epicAgentOf(key))
    if (backup && backup !== model) Object.assign(limits, {
      guardAttempts:true, verifiedFallback:backup,
      canReserve: () => !a.stopping && !a.dead && agents.get(key) === a && !pauseRefusalFor(key,"резерв") && !a.turnTools &&
        !["discussion","commit-plan","triz"].includes(a.turnKind) && !a.commitUntil && (!wave || waveOfAgent(key) === wave) &&
        fallbackModel(role,epicAgentOf(key)) === backup,
      onReserve: next => {
        const from = a.model
        a.model = next
        push(a,{id:"reserve-orch-"+a.rev,t:"status",text:"Отказ до начала хода. Продолжаю в той же сессии на " + next})
        logEvent("agent.reserve",{key,role,from,model:next})
      },
    })
    const options = roleOpts(key)
    a.fencedRead = !!(options.readOnly && slotAgentKey(key) && factory("sandbox"))
    const usageTotal = sid && prevS?.id === sid ? prevS.usageTotal : undefined
    if (isolated) {
      if (options.readOnly || !wave) throw Error("Нужен рабочий слот с активной волной")
      a.rt = flashSlot({
        room({epic,wave}) {
          return repairChars(budget?.status(epic.id,wave).repairAvailable)
        },
        context() {
          const t=treeByKey(key), wave=waveOfAgent(key)
          const {planFileOf,wagonPlanFile}=late("stations.mjs",["planFileOf","wagonPlanFile"])
          const planFile=t.train ? wagonPlanFile(t,wave) : planFileOf({...t,wave})
          return {root:cwd,key,wave,planFile,project:PROJECT,epic:loadEpics().epics.find(e=>e.id===epicOfKey(key))}
        },
        active:w=>!a.stopping && !a.dead && agents.get(key)===a && a.operation?.row.state==="sent" &&
          a.operation.row.wave===w && !pauseRefusalFor(key,"Flash") && pending(DATA,key)?.attempt===a.operation.row.attempt,
        renew(chars,error,format) {
          const op=a.operation.row, old=a.tokenHold
          if (!old || a.model!==FLASH) throw Error("Нет резерва Flash")
          old.finish("opencode",format?.usage,format ? undefined : {basis:"flash-interrupted"})
          a.tokenHold=null
          const info={wave:op.wave,attempt:op.attempt}
          logEvent(format ? "flash.format.failed" : "flash.interrupted",{key,...info,reserved:old.amount,why:error.message,usage:format?.usage})
          a.tokenHold=reserveBudget(key,op.wave,"turn",chars,0,false,FLASH,"",op.kind==="results",
            op.attempt+"-retry-"+old.id,a.turnReason==="wagon",undefined,"opencode",format && old.id)
          logEvent(format ? "flash.format.retry" : "flash.retry",{key,...info,reservation:a.tokenHold.id,round:format?.round})
          const text=format ? "Flash исправляет формат ответа. Повтор "+format.round+" из 2. "+error.message :
            "OpenCode Go оборвался. Резерв учтён. Повторяю один раз."
          push(a,{id:"flash-retry-"+a.rev,t:"status",text})
        },
        emit:ev=>onAgentMsg(a,ev)
      })
    } else a.rt = rt.start({ monitorBudget:!!budget, usageTotal, cwd, model, resume:sid, systemPrompt:agentSystemPrompt(key), ...options, ...limits, env:proxyEnv() },
      { spawn:slotAgentKey(key) ? fenced(spawn,{cwd,key,hidden,agent:true,data:DATA,readOnly:options.readOnly},logEvent) : spawn,
        kill:killTree, onEvent:ev => onAgentMsg(a,ev) })
    a.proc = a.rt.proc || null
  } catch (e) {
    a.dead = true; a.busy = false; a.lastErr = e.message; releaseShared(key)
    logEvent("agent.start.failed", { key, wave, runtime:rt.name, why:mask(String(e.message)).slice(0,160) })
    push(a, { id: "err-" + a.rev, t: "status", text: "Не удалось запустить агента: " + e.message, bad: true }); ready(); throw e
  }
  push(a, {
    id: "start-" + a.rev,
    t: "status",
    text:
      (sid ? `Продолжаю сессию ${sid.slice(0, 8)}…` : "Новая сессия…") +
      " " +
      (rt.label || rt.name) +
      (model ? ", модель " + model : "") +
      (presetFallback ? " (резерв: бесплатная " + presetFallback + " упёрлась в лимит)" : "") +
      (PROJECT.agent.proxy ? ", выход к модели — через прокси из конфига." : "."),
  })
  logEvent("agent.start", { key, runtime: rt.name, resume: !!sid, model })
  ready()
  if (!manualOrch() && !discussion && treeByKey(key)?.kind === "slot" && epicOfKey(key)) prepareOrch(orchOfKey(key))
  return a
}

/**
 * Лимит бесплатной модели в слоте: один раз перезапускаем сессию на платном резерве роли.
 * Резерв задан в конфиге (`agent.fallbacks.slot`), повтор — только на лимит, не на ошибку по делу.
 */
function swapToFallback(a) {
  if (a.fallbackTried || DRY) return
  a.fallbackTried = true
  markFreeLimit()
  let fb = ""
  try { fb = fallbackModel("slot", epicAgentOf(a.key)) } catch { fb = "" }
  if (!fb || fb === a.model) {
    push(a, { id: "fb-" + a.rev, t: "status", text: "Модель упёрлась в лимит, резерв для слотов не задан — нужен человек.", bad: true })
    return
  }
  push(a, { id: "fb-" + a.rev, t: "status", text: "Лимит модели " + a.model + " — перехожу на резерв " + fb })
  try { logEvent("agent.fallback", { key: a.key, from: a.model, to: fb }) } catch { /* журнал не должен мешать */ }
  a.stopping = true
  try { if (a.rt && a.rt.kill) a.rt.kill(); else killTree(a.proc) } catch { /* уже закрыт */ }
  a.dead = true; a.busy = false; releaseShared(a.key)
  setTimeout(() => { startAgent(a.key, { model: fb, resume: false }).catch(() => {}) }, 500)
}

/** Агент для ключа: живой — как есть; иначе поднять, продолжив сессию. Не продолжилась — новая сессия и строка об этом в чате. */
export async function ensureAgent(key, model = "", discussion = false, clean = false) {
  guardEpic(key, "агент") // 04.12: пауза эпика — раньше проверки «жив ли»: поднять его нельзя ни при каких условиях
  if (DRY) throw new Error("сухой режим: агенты не запускаются")
  let a = agents.get(key)
  if (a && !a.dead) return a
  const hadSession = !clean && !(slotAgentKey(key) && epicAgentOf(key).decomposed) &&
    (!!sessions()[key] || (!isDesk(key) && !!latestSession(agentCwd(key))))
  a = await startAgent(key, { resume: hadSession, model, discussion })
  if (hadSession && !process.env.DASH_TEST_NO_RESUME) {
    // Codex сам отличает занятую беседу от отсутствующей. При занятой не теряем контекст.
    if (a.rt?.sessionReady) { await a.rt.sessionReady(); return a }
    // Продолжение сессии падает не сразу, а через мгновение после запуска (сессия занята другим окном, запись повреждена):
    // ждём и, если процесс умер, начинаем новую сессию — иначе сообщение ушло бы в мёртвого агента.
    await sleep(2500)
    if (a.dead) {
      const why = a.lastErr ? " (" + a.lastErr.slice(0, 120) + ")" : ""
      a = await startAgent(key, { resume: false, model, discussion })
      push(a, {
        id: "fresh-" + a.rev,
        t: "status",
        text:
          "Прошлую сессию продолжить не удалось" +
          why +
          " — возможно, она открыта в другом окне. Начата новая сессия: отчёт содержит всё нужное.",
        bad: true,
      })
    }
  }
  return a
}

/**
 * Отправить агенту текст как ход. Низкий уровень: ленту и «занят» ставит вызывающий (deliver, sendUserText).
 * Пока процесс запускается, сообщение ждёт в очереди; порядок сообщений сохраняется.
 */
export function agentSend(a, text) {
  if (engineerBusy(a.key)) throw Error("Оркестратор разбирает исключение")
  // 04.12: пауза эпика — агенту не уходит ни слово (в том числе пинг автоподогрева). Сообщение — это ход, а ход и есть работа.
  const pauseWhy = pauseRefusalFor(a.key, "ход агента"); if (pauseWhy) throw new Error(pauseWhy)
  if (a.dead || (!a.rt && !a.ready)) throw new Error("агент не запущен")
  if (budget && !a.tokenHold) throw Error("Нет резерва для хода")
  const now = Date.now(), t = String(text), plan = ["commit-plan","discussion","conflict"].includes(a.turnKind)
  a.turnAt = now; a.lastTurn = null; a.lastReal = now
  if (a.turnKind !== "discussion") markMid(a.key, now)
  const op = a.operation
  a.sendQ = (a.sendQ || Promise.resolve()).then(() => {
    if (a.dead || !a.rt) throw Error("Агент уже остановлен")
    if (slotAgentKey(a.key)) syncSlotWave(a)
    if (op) {
      if (op !== a.operation || op.row.wave !== waveOfAgent(a.key)) throw Error("Изменился вагон или операция")
      progress(op,"sent")
    }
    return a.rt.send(t, { plan })
  }).catch((e) => {
    if (a.tokenHold) { settleBudget(a,null); a.busy = false }
    if (op && op === a.operation) {
      a.busy = false
      try { finishOperation(a,{ok:false}) } catch (err) { console.error("Отправка:",err.message) }
    }
    push(a, { id: "snd-" + a.rev, t: "status", text: "Сообщение агенту не ушло: " + e.message, bad: true }) })
}

/**
 * Остановить агента: сначала прервать ход (рантайм успевает сохранить сессию), через 300 мс — снять процесс с деревом
 * потомков. stopping — признак «остановил человек или простой»: по нему выход не считается сбоем и ход не возобновляется.
 */
export function stopAgent(a, why = "") {
  a.stopping = true
  if (why) a.stopWhy = String(why).slice(0, 120)
  try { if (a.rt) a.rt.interrupt() } catch { /* уже мёртв */ }
  setTimeout(() => { try { if (a.rt && a.rt.kill) a.rt.kill(); else killTree(a.proc) } catch { /* уже остановлен */ } }, 300)
}

/** Сообщение агенту от человека (или от окна диспетчерской: owner:false, by:"dispatcher"). Агент поднимается при надобности. */
export async function sendUserText(key, text, { by = "", owner = true, model = "", operationId, findingIds, resultJobs } = {}) {
  if (manualOrch() && isOrch(key) && !owner) throw Error("Служебное сообщение осталось в диспетчерской")
  let a = agents.get(key)
  if (!a || a.dead) a = await ensureAgent(key, model, false, manualOrch() && isOrch(key))
  if (!owner || by) {
    a = await rotateOrchIfDue(a)
    a = await rotateSlotIfDue(a)
  }
  await a.rt?.sessionReady?.()
  deliver(a, text, owner ? "owner" : "user", { owner, by, operationId, findingIds, resultJobs })
  return a
}

/** Прервать текущий ход агента. → прерван ли (false — агент не запущен). */
export function interruptAgent(key) {
  const a = agents.get(key); if (!a || a.dead || !a.rt) return false
  if (a.switching) a.cancelReserve = true
  a.rt.interrupt(); logEvent("agent.interrupt", { key })
  return true
}

/** Сменить модель агента: со следующего сообщения, сессия та же. Агент не запущен — модель возьмётся при запуске. */
export function setAgentModel(key, model = "") {
  const m = modelFor(key, model), a = agents.get(key)
  if (a?.switching || a?.operation) throw Error("Дождитесь завершения операции")
  if (!a || a.dead || !a.rt) return { live: false, model: m }
  if (factory("routing") && a.runtimeName === "codex" && a.model !== m) {
    if (a.busy) throw Error("Дождитесь окончания хода перед сменой модели")
    logEvent("factory.switch",{key,from:a.model,model:m,runtime:a.runtimeName,continued:!!a.sessionId})
  }
  a.rt.setModel(m); a.model = m
  push(a, { id: "mdl-" + a.rev, t: "status", text: "Модель: " + m + " — со следующего сообщения, сессия та же." })
  return { live: true, model: m }
}

/** Ответ человека на запрос разрешения. → закрыт ли запрос (false — запроса уже нет). */
export function answerPermission(key, requestId, { allow, input, message = "" } = {}) {
  const a = agents.get(key); if (!a || a.dead || !a.rt || !a.pending.has(requestId)) return false
  a.rt.answerPermission(requestId, { allow: !!allow, input, message: message || "Отклонено владельцем в дашборде" })
  a.pending.delete(requestId)
  const item = itemById(a, "perm-" + requestId); if (item) { item.status = allow ? "allowed" : "denied"; touch(a, item) }
  return true
}

// ───────────────────────────── передачи и реестр ─────────────────────────────

/** Переключатель передачи агентов между машинами (модуль машин); по умолчанию включён. */
export const relayOn = () => settings.relayAgents !== false
export const relays = [] // последние передачи — страница рисует по ним анимацию
/** Запомнить передачу между агентами для анимации страницы (последние 30). */
export function recordRelay(from, to, chars, kind) {
  const r = { id: "r" + Date.now().toString(36), from, to, at: Date.now(), chars, kind: kind || "mail" }
  relays.push(r)
  if (relays.length > 30) relays.shift()
  return r
}

/** Порядок депо поезда — командой реестра epic.mjs order-wagons. → { status, stdout, stderr } */
export const epicOrderWagons = (tag, waves, epicId) =>
  new Promise((res) =>
    execFile(
      process.execPath,
      [path.join(HERE, "..", "epic.mjs"), "order-wagons", tag, ...waves, "--epic", epicId || ""],
      { encoding: "utf8", windowsHide: true, timeout: 120000 },
      (e, so, se) =>
        res({ status: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout: so || "", stderr: se || "" }),
    ),
  )

// ───────────────────────────── история ─────────────────────────────

/** Прошлые реплики сессии — чтобы при продолжении было видно, о чём шла речь. */
export async function readHistory(cwd, sessionId) {
  if (!cwd || !sessionId) return []
  let list = []; try { list = await runtime().readHistory(cwd, sessionId) } catch { return [] }
  return list.map((h, i) => h.t === "tool" ? { id: "h" + i, t: "tool", name: h.name, ...toolSummary(h.kind, h.input), status: "ok", old: undefined, neu: undefined }
    : { id: "h" + i, t: h.t, text: short(h.text, h.t === "user" ? 1500 : 3000) })
}
/** Хвост записи сессии агента как есть (для разбора хода, который прошлый сервер не успел разобрать). */
export async function readSessionTail(key, bytes = 3e6) {
  const s = agentSession(key), cwd = agentCwd(key); if (!s || !s.id || !cwd) return ""
  return runtime().readTail(cwd, s.id, bytes)
}
/** Последний законченный ответ в хвосте записи сессии → { text, at, id } | null. */
export const lastAnswerOf = (tail) => runtime().lastAnswer(tail)

/** Правки файлов за текущий ход агента. */
export function turnEdits(a) {
  let n = 0
  for (let i = a.items.length - 1; i >= 0; i--) {
    const x = a.items[i]
    if (x.t === "user") break
    if (x.t === "tool" && (x.kind === "write" || x.kind === "edit")) n++
  }
  return n
}

/** Чем агент занят сейчас — одна строка для карточки: ждёт разрешения, работает инструментом, пишет ответ или думает. */
export function agentActivity(a) {
  if (!a || a.dead) return ""
  if (a.pending.size) {
    const p = a.items.filter((x) => x.t === "perm" && x.status === "wait").slice(-1)[0]
    return (
      "ждёт вашего разрешения" +
      (p
        ? ": " +
          p.name +
          " " +
          String(p.line || "")
            .split("\n")[0]
            .slice(0, 70)
        : "")
    )
  }
  const run = a.items.filter((x) => x.t === "tool" && x.status === "run").slice(-1)[0]
  if (run) return run.name + " " + String(run.line || "").split("\n")[0].slice(0, 80)
  const last = a.items[a.items.length - 1]
  if (last && last.t === "assistant" && last.live) return "пишет ответ…"
  return "думает…"
}

/** Состояние агента для страницы (/api/state): без ленты и без процесса — только то, что рисует карточка. */
// Незакрытый ход нельзя считать простоем, в том числе после перезапуска.
export function operationHold(key) {
  if (DRY || !key || !feature("attempts") || !slotAgentKey(key)) return ""
  const a=agents.get(key)
  if (a && !a.dead && (a.busy || a.switching)) return ""
  if (pending(DATA,key)) return "Исход хода не подтверждён. Сверьте процесс агента и изменения в папке слота перед повтором."
  const stop=agentSession(key)?.formatStop
  return stop && stop.wave===waveOfAgent(key) ?
    "Автоповтор Flash остановлен. "+stop.why+". Проверьте ответ в чате слота и уточните задание." : ""
}

export const agentPublic = (key) => {
  const a = agents.get(key),
    cwd = agentCwd(key),
    last = cwd ? sessions()[key] || (isDesk(key) ? null : latestSession(cwd)) : null,
    live = !!a && !a.dead
  const committing = live && a.busy && !!a.commitUntil && a.commitUntil > Date.now()
  const isolated=slotAgentKey(key) && !!epicAgentOf(key).decomposed
  const provider=live ? a.runtimeName : isolated ? "opencode" : runtimeNameFor(key)
  const selected=live ? a.model : isolated ? FLASH : modelFor(key)
  let caps = null
  try {
    caps = runtime(provider).caps
  } catch {
    /* рантайм не настроен */
  }
  return {
    running: live,
    operationHold: operationHold(key),
    quotaResetAt: last?.pausedTurn?.resetAt || limitUntil(a?.limitWindows) || null,
    busy: live && a.busy,
    fixingGuards: !!(live && a.busy && a.turnKind === "results" && a.turnResultJobs?.length &&
      jobList().some(j => j.tree===key && j.status==="fail" && a.turnResultJobs.includes(j.id) && PROJECT.stations.guards.includes(j.task))),
    fixingReview: !!(live && a.busy && a.turnKind === "results" && a.turnFindingIds?.length),
    reviewBlock: live && !a.busy ? a.reviewBlock : undefined,
    pending: live ? a.pending.size : 0,
    model: a ? a.model : "",
    route: {runtime:provider,model:selected,locked:isolated},
    rev: a ? a.rev : 0,
    hasLast: !!last,
    lastAt: last ? last.at : null,
    idleSec: live ? Math.round((Date.now() - a.lastActive) / 1000) : null,
    idleStopMin: AGENT_IDLE_MIN,
    turnAt: a && a.busy ? a.turnAt || null : null,
    last: a && a.lastTurn ? a.lastTurn : null,
    activity: a && a.busy ? agentActivity(a) : "",
    dead: !!a && a.dead,
    committing,
    coding: live && a.busy && !committing && turnEdits(a) > 0,
    caps,
    state: agentState({ running: live, busy: live && a.busy, asks: inboxCards().filter((x) => waitsForOwner(x, key)).length, dead: !!a && a.dead }),
  } // committing — агент выполняет «коммит силами агента»
}

// ───────────────────────────── оркестратор: ротация и сообщения ─────────────────────────────

// Контекст оркестратора растёт, и каждый ход перечитывает его целиком. Перешёл порог ORCH_ROTATE_TOKENS — перед следующим
// сообщением старая сессия закрывается (она сохранена), новая получает вводную: память — файлы плана эпика, плюс факты диспетчерской о слотах и слове владельца.
/** Порог контекста слота, после которого сессию меняем (флаг `DASH_SLOT_ROTATE=1` или `settings.slotRotate`). */
export const SLOT_ROTATE_TOKENS = Number(process.env.DASH_SLOT_ROTATE_K || 120) * 1000;

/**
 * Пора ли слоту начать новую сессию: контекст перерос порог, агент свободен, и с прошлой ротации прошло не меньше
 * получаса. Правило чистое — отдельно от агента, чтобы было чем проверить. По умолчанию только измеряем.
 * Включить — `DASH_SLOT_ROTATE=1` или `settings.slotRotate: true`.
 */
export function rotateSlotDue({ isOrchKey = false, ctxTok = 0, busy = false, on = false, rotatedAt = 0, now = Date.now(), tokens = SLOT_ROTATE_TOKENS, minGapMs = 30 * 60e3 } = {}) {
  if (!on || isOrchKey || busy)
    return false;
  if (!(ctxTok > tokens))
    return false;
  return now - rotatedAt > minGapMs;
}

/** Включена ли ротация сессий слотов: переменная окружения или переключатель настроек. По умолчанию выключено. */
export const slotRotateOn = () =>
  process.env.DASH_SLOT_ROTATE === "1" ? true : process.env.DASH_SLOT_ROTATE === "0" ? false : settings.slotRotate === true;

/**
 * Перед сообщением слоту: контекст перерос порог — закрываем сессию и начинаем новую. Память новой — файлы (план волны,
 * ветка, итоги прогонов), а не пересказ; вводную слота кладём сразу, чтобы он не потерял задачу.
 */
export async function rotateSlotIfDue(a, clean = false) {
  if (DRY || !a || a.busy || isOrch(a.key) || !clean && !rotateSlotDue({ isOrchKey: isOrch(a.key), ctxTok: a.ctxTok, busy: a.busy, on: slotRotateOn(), rotatedAt: a.rotatedAt || 0 }))
    return a;
  const key = a.key, prevId = a.sessionId, ctx = a.ctxTok, model = a.model;
  stopAgent(a, "ротация контекста " + Math.round((ctx || 0) / 1000) + " тыс. токенов");
  for (let i = 0; i < 50 && !a.dead; i++) await sleep(100);
  if (!a.dead) return a; // не остановился — продолжаем старую сессию, попробуем на следующем пороге
  const b = await startAgent(key, { resume: false, model });
  b.ctxTok = 0; b.rotatedAt = Date.now();
  logEvent("slot.rotate", { key, ctxTok: ctx || 0, prevId: prevId || null });
  push(b, {
    id: "rotd-" + b.rev,
    t: "status",
    text:
      "Новая сессия вместо " + String(prevId || "?").slice(0, 8) + " (" + Math.round((ctx || 0) / 1000) +
      " тыс. токенов): состояние — в файлах (план волны, ветка, итоги прогонов), пересказа из прошлой сессии нет.",
  });
  let brief = "";
  try { brief = genSlotPrompt(key, { standalone: false }) || ""; } catch { brief = ""; }
  if (brief && (clean || feature("attempts"))) b.primer = brief;
  else if (brief) deliver(b, brief, "slot-rotate");
  return b;
}

/**
 * Поднять агенту новую сессию с вводной: старую остановить, новую — без истории. Память новой — файлы (план, ветка,
 * итоги прогонов), а не пересказ. Нужна там, где начинается новая единица работы: следующий вагон поезда, новая волна
 * на том же слоте. Вводная уходит первым сообщением, чтобы агент не начинал с пустого хода.
 */
export async function freshAgent(key, brief = "", { why = "новая сессия", model = "" } = {}) {
  const prev = agents.get(key);
  if (prev && !prev.dead) {
    stopAgent(prev, why);
    for (let i = 0; i < 50 && !prev.dead; i++)
      await sleep(100);
    if (!prev.dead) {
      // Старая сессия ещё жива. Новый вагон остаётся в очереди до следующего тика.
      logEvent("agent.fresh.skip", { key, why });
      return null;
    }
  }
  const b = await startAgent(key, { resume: false, model });
  b.ctxTok = 0;
  b.rotatedAt = Date.now();
  logEvent("agent.fresh", { key, why, prevId: (prev && prev.sessionId) || null });
  if (brief)
    deliver(b, brief, "fresh");
  return b;
}

export async function rotateOrchIfDue(a) {
  if (DRY || !a || !isOrch(a.key) || !a.rotateDue || a.busy) return a
  const key = a.key, prevId = a.sessionId, ctx = a.ctxTok, model = a.model
  // Факты — до остановки: неотвеченное слово владельца ищется в ленте старой сессии. Без фактов вводная всё равно уйдёт:
  // память новой сессии — файлы плана эпика.
  let facts = {}
  try { facts = orchPrimerFacts(key, a) } catch (e) { logEvent("orch.rotate.facts.error", { key, error: String(e.message || e).slice(0, 160) }) }
  stopAgent(a)
  for (let i = 0; i < 50 && !a.dead; i++) await sleep(100)
  if (!a.dead) { a.rotateDue = false; return a } // не остановился — продолжаем старую сессию, попробуем на следующем пороге
  const b = await startAgent(key, { resume: false, model })
  b.ctxTok = 0; b.rotateDue = false; logEvent("orch.rotate", { key, ctxTok: ctx || 0, prevId: prevId || null })
  try { forgetRelayFacts(epicOfKey(key)) } catch { /* справки сбросятся сами */ }
  b.primer = orchPrimer({ ep: epicOfKey(key), orchDir: fwd(agentCwd(key) || ""), prevId, ctx, ...facts })
  push(b, {
    id: "rotd-" + b.rev,
    t: "status",
    text:
      "Новая сессия оркестратора вместо " +
      String(prevId || "?").slice(0, 8) +
      " (" +
      Math.round((ctx || 0) / 1000) +
      " тыс. токенов): вводная уйдёт вместе со следующим сообщением.",
  })
  return b
}

/** Сообщение с вводной сессии и (у оркестратора) накопленными сведениями. slotOf — для тестов (см. takeHeld).
 *  В новой сессии первым идёт само сообщение владельца/доклад, а справка — после: иначе «делай сид» теряется
 *  в конце 4 тыс. знаков контекста, и агент начинает с чтения планов вместо действия. */
// Только типизированные сведения. Храним отдельно от очереди поручений до рабочего хода той же волны.
export function holdSlotNotice(key, wave, text) {
  S.orchHeld ||= {}
  const k = "notice/" + key
  S.orchHeld[k] = heldPut(S.orchHeld[k], { at: Date.now(), text, wave }, HELD_MAX)
  saveHeld()
}
export const withPrimer = (a, msg, slotOf = heldSlotOf) => {
  if (isOrch(a.key) && manualOrch()) { a.primer=null; return msg }
  const held = isOrch(a.key) ? takeHeld(a.key, slotOf) : "", p = a.primer || ""; a.primer = null
  if (p)
    return [msg, held, p].filter(Boolean).join("\n\n────────\n\n")
  return [held, msg].filter(Boolean).join("\n\n────────\n\n")
}

/** Сообщение диспетчерской агенту: в ленту, в журнал эпика и ходом агенту. opt.owner — от имени владельца (по умолчанию — автоответ). */
/** Метка слова владельца для агента слота (см. «СОБЕСЕДНИК» в slot-system.md). */
export const OWNER_TAG = "[Владелец пишет тебе в чат слота — ответь ему, не оркестратору]\n"
const fingerprint = text => createHash("sha256").update(String(text)).digest("hex").slice(0, 20);
export function wakeReason(key, msg, kind, opt) {
  if (opt.reason) return opt.reason;
  if (opt.owner || opt.by || kind === "user") return opt.by || "owner";
  if (opt.relay) return "relay";
  if (kind !== "msg") return kind;
  if (/приёмк/i.test(msg)) return "acceptance";
  if (/ревью/i.test(msg)) return "review";
  return isOrch(key) ? orchWake(msg).kind : "message";
}
function settleBudget(a,usage,accounting) {
  const hold = a.tokenHold
  if (!hold) return
  try { hold.finish(a.runtimeName,usage,accounting); a.tokenHold = null }
  catch(e) { push(a,{id:"budget-"+a.rev,t:"status",bad:true,text:e.message}) }
}
export function deliver(a, msg, kind = "msg", opt = {}) {
  if (engineerBusy(a.key)) throw Error("Оркестратор разбирает исключение")
  if (isOrch(a.key) && manualOrch() && !orchRequest(kind,opt)) {
    logEvent("orch.blocked",{key:a.key,kind,reason:opt.reason || kind})
    throw Error("Служебные вызовы отключены. Чат доступен по прямому запросу")
  }
  // 04.12: пауза эпика — сообщение не уходит и не появляется в ленте: «ход» и есть работа эпика
  const pauseWhy = pauseRefusalFor(a.key, "ход агента"); if (pauseWhy) throw new Error(pauseWhy)
  const wave = waveOfAgent(a.key)
  // Прямой чат сохраняет сессию и оставляет накопленные материалы следующему автоматическому ходу.
  const direct = kind === "owner" && opt.owner && !opt.by
  if (opt.discussion && direct && (a.rt?.prepare || a.runtimeName === "codex" && runtime("codex").caps.permissionHook)) {
    if (a.busy || a.switching) throw Error("Дождитесь завершения хода слота")
    kind = "discussion"
  }
  if (wave) { diskGate(DATA); diskGate(a.cwd) }
  let attachedPlan = ""
  if (!a.rt?.prepare && !direct && kind !== "discussion" && wave && factory("sandbox") && !DRY && !opt.reserveOp) {
    const t = treeByKey(a.key)
    const { planFileOf, wagonPlanFile } = late("stations.mjs", ["planFileOf","wagonPlanFile"])
    const file = trainWaveOf(a.key) ? wagonPlanFile(t,wave) : planFileOf({...t,wave})
    if (file) {
      const plan = mask(fs.readFileSync(file,"utf8"))
      if (a.planStamp !== fingerprint(wave+plan)) {
        attachedPlan = fingerprint(wave+plan)
        msg += "\n\n"+prompt("factory-plan",{plan})
      }
    }
  }
  if (a.protectedError) throw Error(a.protectedError)
  if (a.protecting) throw Error("Дождитесь проверки защищённых файлов")
  if (budget && (a.tokenHold || a.busy && !opt.reserveOp)) throw Error("Дождитесь расхода предыдущего хода")
  const operationInput = msg
  const guarded = feature("attempts") && !DRY && wave
  if (guarded && !opt.reserveOp && pending(DATA,a.key)) throw Error("Незакрытая операция слота. Проверьте процесс и изменения.")
  if (guarded && (a.operation || ((a.busy || a.switching) && !opt.reserveOp))) throw Error("Дождитесь завершения хода слота")
  if (a.runtimeName === "codex") a.turnOutput = a.permissionSeen = false
  const oldStamp = a.planStamp
  const previous = {memory:a.memory,symbols:a.symbols,autonomyWave:a.autonomyWave}
  a.turnFindingIds = opt.findingIds
  a.turnResultJobs = opt.resultJobs
  a.turnReason = wakeReason(a.key, msg, kind, opt)
  if (!direct && kind !== "triz") msg = withPrimer(a, msg)
  a.turnWave = slotAgentKey(a.key) ? waveOfAgent(a.key) : ""
  // В уже открытой сессии старый системный текст. Передаём правило при ближайшем рабочем ходе без отдельного вызова.
  if (!opt.relay && a.turnWave && !treeByKey(a.key)?.readOnly && a.autonomyWave !== a.turnWave && !opt.owner && kind !== "commit-plan" && kind !== "triz") {
    a.autonomyWave = a.turnWave
    msg += "\n\n" + prompt("slot-autonomy")
  }
  a.targetWave = opt.targetWave || a.turnWave
  if (!direct && !(manualOrch() && isOrch(a.key))) {
    if (a.memory && a.memory.wave === a.turnWave) msg += "\n\n" + a.memory.text
    a.memory = null
    if (a.symbols && a.symbols.wave === a.turnWave) msg += "\n\n"+a.symbols.text
    a.symbols = null
    if (feature("reads") && (a.turnWave || isOrch(a.key)) && a.rereads >= 3) msg += "\n\n" + prompt("read-budget")
  }

  a.turnRepeated = !!opt.repeated
  a.reads = 0
  a.rereads = 0
  a.turnTools = 0
  a.contextBefore = a.ctxTok || 0
  const nk = "notice/" + a.key
  const notes = a.turnWave && a.targetWave === a.turnWave && !opt.owner && !["commit-plan", "triz", "checklist"].includes(a.turnReason) && S.orchHeld?.[nk]
  if (notes?.length) {
    const current = notes.filter(n => n.wave === a.turnWave)
    if (current.length) msg += "\n\n" + current.map(n => n.text).join("\n")
  }
  const by = opt.by !== undefined ? opt.by : opt.owner ? "auto-owner" : ""
  try {
    if (budget && a.resumed && !a.contextBefore) throw Error("Нет размера продолженной сессии, нужен чистый контекст")
    let chars=msg.length
    if (a.rt?.prepare) {
      const feedback=opt.reason==="wagon" || kind==="fresh" ? "" : operationInput
      a.reviewBlock=undefined
      chars=a.rt.prepare(kind,feedback,opt.focus,opt.reviewCase,opt.formatRetry)
      if (kind==="results") msg=feedback
      a.contextBefore=0
    }
    a.tokenHold = reserveBudget(a.key,a.turnWave || a.targetWave,isOrch(a.key) ? "orch":"turn",chars,a.contextBefore,false,
      a.model,"",kind==="results",opt.operationId,opt.reason==="wagon",undefined,a.runtimeName,opt.formatRetry?.prior)
  } catch (e) {
    Object.assign(a,previous)
    if (e.code==="FLASH_REVIEW_SCOPE" && opt.resultJobs?.length)
      a.reviewBlock={jobs:opt.resultJobs,reason:short(mask(e.message),350)}
    push(a,{id:"budget-"+a.rev,t:"status",bad:true,text:e.message})
    throw e
  }
  if (guarded) {
    try {
      a.operation = opt.reserveOp || claim(DATA,{key:a.key, wave, model:a.model, id:opt.operationId, kind, input:operationInput})
      a.turnOutput = a.permissionSeen = false
    } catch (e) { settleBudget(a,{in:0,out:0},{basis:"unsent"}); Object.assign(a,previous); throw e }
  }
  if (a.operation) a.operationText = msg
  a.turnId = a.operation?.row.attempt || randomUUID()
  if (attachedPlan) a.planStamp = attachedPlan
  logEvent("agent.message", { key: a.key, kind, turnId: a.turnId, reason: a.turnReason, wave: a.targetWave || undefined,
    chars: msg.length, brief: brief(msg), ...(by ? { by } : {}) })
  push(a, { id: "u-" + a.rev, t: "user", text: msg, ...(opt.owner ? { owner: true } : {}), ...(by ? { by } : {}) })
  if (opt.reviewCase) logEvent("review.delivery",{key:a.key,job:opt.reviewCase.job,turnId:a.turnId,ids:opt.findingIds,sources:opt.reviewCase.sources.map(x=>x.id)})
  a.preparedOnly = false
  a.turnKind = kind; a.busy = true
  // Агент слота должен знать, КТО с ним говорит: слово владельца из чата слота помечаем явно (оркестратор и диспетчерская
  // приходят со своими шапками), иначе он отвечает на любой вопрос докладом оркестратору. В чате показываем без метки.
  const toAgent = !direct && kind === "owner" && opt.owner && !isOrch(a.key) && !/^\[(Владелец|Диспетчерская)/.test(msg) ? OWNER_TAG + msg : msg
  const question = "Только обсуждение. Ответь на вопрос без изменений, запусков и команд диспетчерской.\n"
  try { agentSend(a, kind === "discussion" ? question + toAgent : toAgent) } catch (e) {
    a.planStamp = oldStamp
    settleBudget(a,{in:0,out:0})
    a.busy = false
    if (a.operation) finishOperation(a,{ok:false})
    throw e
  }
  if (notes?.length) { delete S.orchHeld[nk]; saveHeld() }
}

/**
 * Сообщение агенту, когда он освободится. Оркестратору сведения, не требующие решения, — попутно со следующим сообщением;
 * about — предмет сведения ({ tree, what }) для копилки: по нему новое заменяет старое, а устаревшее не уезжает.
 */
export function sendWhenFree(key, text, about = null) {
  // 04.12: пауза эпика — сведение не копится и не уходит: после снятия паузы эпик должен получить свежее, а не стопку старого
  if (pauseRefusalFor(key, "ход агента")) return
  if (isOrch(key) && manualOrch() && !about?.interactive) return holdForOrch(key,text,about)
  if (isOrch(key) && !about?.interactive && !orchWake(text).wake) return holdForOrch(key, text, about || {})
  deliverWhenFree(key, text, 0, about?.reason,about?.interactive)
}
// Ждём освобождения опросом раз в 15 с, не дольше 480 попыток (~2 ч): занятый агент не теряет сообщение, а зависший
// не копит таймеры бесконечно.
function deliverWhenFree(key, text, tries = 0, reason, interactive) {
  if (pauseRefusalFor(key, "ход агента")) return // 04.12: пауза эпика — не копим таймеры на возобновление
  const a = agents.get(key)
  if (a && !a.dead && a.busy) { if (tries < 480) setTimeout(() => deliverWhenFree(key, text, tries + 1, reason, interactive), 15000); return }
  ensureAgent(key).then((ag) => deliver(ag, text, "msg", {reason,interactive})).catch((e) => console.error("сообщение → " + key + ":", e.message))
}
