import { childEnv } from "./child-env.mjs"
import { resumedUsage } from "./codex-usage.mjs"
import { factory } from "../factory.mjs"
import os from "node:os"
import { fenced, sandboxHome } from "../dashboard/sandbox.mjs"
import { DATA, logEvent } from "../dashboard/config.mjs"
import { codexEnv, feature } from "../runtime-guards.mjs"
import { onceUsage } from "./once-usage.mjs"
// runtimes/index.mjs — интерфейс рантайма агента: выбор адаптера по `PROJECT.agent.runtime`, общие типы событий и разовый
// запуск (ревью, ретро). Остальной код диспетчерской говорит с агентом только через этот интерфейс и agents.mjs и не знает
// ни флагов CLI, ни формата протокола, ни имён инструментов конкретного рантайма.
//
// ── Контракт адаптера (runtimes/<имя>.mjs) ──
//
//   name, label, experimental?           имя для конфига и подпись для страницы.
//   caps { permissionHook, persistentProcess, rateLimits }
//       permissionHook    — рантайм спрашивает разрешение на каждый инструмент (событие `permission`, ответ answerPermission).
//                           Нет — права задаются заранее (песочница, список разрешённого), карточек «Разрешить?» не бывает.
//       persistentProcess — один процесс живёт между ходами (send пишет в него). Нет — каждый ход отдельный процесс,
//                           продолжение беседы — по id сессии.
//       rateLimits        — рантайм сообщает о лимитах (событие `limits`); диспетчерская их только показывает.
//   directNetwork?                       сеть рантайма своя: туннель Anthropic (agent.proxy) в разовый запуск не
//                                        передаётся. Так у ACP: туннель нужен Claude, DeepSeek/Polza ходят напрямую.
//   probe() → { ok, bin, why }           есть ли рантайм на этой машине (без запуска модели).
//   start(opts, { spawn, onEvent }) → handle
//       opts: { cwd, model, resume (id сессии | null), systemPrompt, acceptEdits, userSettings, addDirs[], disallow[], env }
//       handle: { proc | null, send(text), interrupt(), setModel(model), answerPermission(id, { allow, input?, message? }), kill() }
//       proc у рантайма без постоянного процесса — процесс текущего хода (геттер; между ходами null): кто считает
//       память и ЦП агента, читает handle.proc в момент замера, а не запоминает его при запуске.
//       Всё, что приходит от рантайма, адаптер отдаёт в onEvent нормализованными событиями (ниже). Ошибка запуска — исключение.
//   latestSession(cwd) → { id, at } | null       последняя сессия рантайма для папки.
//   readHistory(cwd, id) → [{ t: "user"|"assistant", text } | { t: "tool", name, kind, input }]
//   readTail(cwd, id, bytes) → string            хвост записи сессии как есть (для lastAnswer).
//   lastAnswer(tail) → { text, at, id } | null   последний законченный ответ агента (ход без незавершённых инструментов).
//   onceCommand(opts) → { cmd, args, env, input }   разовый запуск (см. runOnce); input — текст в stdin. Тот же набор годится
//                           шагом очереди прогонов (ревью идёт прогоном): { cmd, args, env } + задание в stdin.
//   onceText?(stdout) → string                   ответ разового запуска из его вывода (нет — вывод как есть).
//   writeSlotPolicy(dir, policy)                 запреты слота в формате рантайма (policy — нейтральный раздел `deny` и `editDeny`).
//
// ── Нормализованные события (onEvent) ──
//
//   { type: "session", id, model }                        беседа началась или продолжена (id может смениться при продолжении)
//   { type: "text.delta", msgId, text }                   кусок ответа по ходу печати; text "" — начало нового ответа
//   { type: "text", msgId, text }                         ответ целиком (text может быть "", если в сообщении только инструменты)
//   { type: "tool.start", id, name, kind, input }         вызов инструмента; kind — один из KINDS, input — NeutralInput
//   { type: "tool.end", id, ok, result }                  итог инструмента (result — короткий текст)
//   { type: "permission", id, name, kind, input }         рантайм спрашивает разрешение (только при caps.permissionHook)
//   { type: "turn.end", ok, why, ms, cost, usage: { in, out, cacheRead, cacheWrite }, ctxTokens }   ход окончен
//   { type: "limits", limit, util, status, resetsAt }      сведения о лимитах (только при caps.rateLimits)
//   { type: "stderr", text } · { type: "error", message }
//   { type: "exit", code }                                агент закончился (процесс ушёл); у рантайма без постоянного процесса —
//                                                         только после kill(), не после каждого хода
//   { type: "turn.start", queued }                        только у рантайма без постоянного процесса: адаптер сам начал ход из
//                                                         сообщений, накопленных во время прошлого хода (queued — сколько их);
//                                                         агент снова занят. Обычный ход начинает send() вызывающего — события нет.
//
//   NeutralInput: { command?, description?, path?, pattern?, content?, old?, neu?, offset?, limit?, text?, raw }
//       raw — исходный ввод инструмента как есть (нужен только адаптеру и для показа «прочего»).
//
// Codex: чаты через app-server по stdio. Разовые прогоны и резервный режим DASH_CODEX_EXEC=1 используют exec.
// Песочница задаёт исходные права. В чате запросы Codex поступают диспетчеру через permission.

// ── opencode (runtimes/opencode.mjs, проверен вживую) ──
//
//   Ход — процесс `opencode run --format json` (продолжение — `--session <ses_…>`), задание в stdin. caps = { permissionHook: false,
//   persistentProcess: false, rateLimits: false }: разрешений не спрашивают (слот идёт с `--auto`, разовый запуск — `--agent plan`),
//   права держит только текст AGENTS.md. directNetwork: true — сеть у opencode своя, туннель Anthropic ему не нужен.
//   Зачем рантайм: бесплатные модели opencode шлюз отдаёт только самому opencode (сторонним клиентам — 429), поэтому
//   «работать ими в диспетчерской» можно лишь запуская opencode. Как подключить — docs/recipes/opencode.md.
import path from "node:path"
import { PROJECT } from "../slots.mjs"
import * as claude from "./claude.mjs"
import * as codex from "./codex.mjs"
import * as acp from "./acp.mjs"
import * as opencode from "./opencode.mjs"
import { spawn, killTree } from "../dashboard/spawner.mjs"

/** Виды инструментов, которые понимает диспетчерская. Политика прав и лента работают только с ними. */
export const KINDS = ["bash", "read", "write", "edit", "search", "other"]
export const EVENT_TYPES = ["session", "text.delta", "text", "tool.start", "tool.end", "permission", "turn.end", "limits", "stderr", "error", "exit", "turn.start"]

const ADAPTERS = new Map([[claude.name, claude], [codex.name, codex], [acp.name, acp], [opencode.name, opencode]])

/** Подключить адаптер (новый рантайм регистрируется здесь, не правкой вызывающих модулей). */
export function registerRuntime(adapter) {
  for (const k of ["name", "caps", "start", "onceCommand", "latestSession", "readHistory"]) if (!(k in adapter)) throw new Error("адаптер рантайма без `" + k + "`")
  ADAPTERS.set(adapter.name, adapter)
}

/** Харнес роли из конфига (`agent.runtimes.<роль>`), иначе общий `agent.runtime`. */
export const runtimeFor = (role, project = PROJECT) => {
  const r = (project.agent && project.agent.runtimes) || {}
  return runtime(r[role] || project.agent.runtime)
}

/** Выбранный адаптер. Имя — из конфига проекта; можно спросить конкретный. */
export function runtime(name = PROJECT.agent.runtime) {
  const a = ADAPTERS.get(name || "claude")
  if (!a) throw new Error("рантайм агента «" + name + "» не подключён в этой версии диспетчерской; доступны: " + [...ADAPTERS.keys()].join(", "))
  return a
}

// Результат описывает режим разового запуска, а не изоляцию интерактивного слота.
export function onceWritePolicy(rt = runtimeFor("review")) {
  if (rt.name === "codex") return "cli-read-only"
  if (rt.name === "claude") return "tool-policy"
  return "not-enforced"
}

export const caps = () => ({ ...runtime().caps, onceWritePolicy: onceWritePolicy(runtime()) })

/** Модель роли: явный выбор сильнее, иначе — `PROJECT.agent.models[role]`; пусто — умолчание рантайма. */
export const modelOf = (role, explicit = "") => String(explicit || "").trim() || (PROJECT.agent.models && PROJECT.agent.models[role]) || ""

/** Окружение процесса агента: прокси из конфига (`agent.proxy`), если он задан. */
export function proxyEnv(proxy = PROJECT.agent.proxy) {
  if (!proxy) return {}
  return { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: "127.0.0.1,localhost" }
}

/** Разовый агент наследует только разрешённые переменные своего рантайма. */
export function onceEnv(rt, extra = {}, env = process.env) {
  const directNetwork = !!rt?.directNetwork
  const merged = childEnv("agent", { runtime: rt?.name, env, extra: { ...(directNetwork ? {} : proxyEnv()), ...extra }, directNetwork })
  return rt?.name === "codex" ? codexEnv(merged) : merged
}

/**
 * Разовый запуск агента: задание в stdin, ответ — текст из stdout.
 * readOnly — без записи файлов; allowBash — false, true или список начал команд (например ["git diff", "git log"]);
 * addDirs — папки, которые агенту можно читать вне cwd; maxTurns — предел ходов; timeoutMs — предел времени.
 * @returns {Promise<{ok:boolean, text:string, code:number|null, err:string}>}
 */
export function runOnce({
    onUsage = null, resume = null, captureSession = false, reviewIdentity = "",
    prompt,
    cwd,
    model = "",
    readOnly = true,
    images = [],
    allowBash = false,
    addDirs = [],
    maxTurns = 60,
    timeoutMs = 30 * 60e3,
    onProc = null,
    rt = runtimeFor("review"),
    spawnFn = spawn,
    killFn = killTree,
} = {}) {
    return new Promise((resolve) => {
        let child, c, home
        try {
            if (readOnly && onceWritePolicy(rt) !== "cli-read-only")
                throw Error("Рантайм " + (rt.name || "не указан") + " не обеспечивает разовое ревью только для чтения; выберите Codex")
            c = rt.onceCommand({
                ...(resume ? { resume } : {}),
                reviewIdentity,
                prompt,
                model,
                readOnly,
                ...(images.length ? { images } : {}),
                allowBash,
                addDirs: addDirs.map((d) => path.resolve(d)),
                maxTurns,
            })
            if (readOnly && !c.args.some((v, i) => v === "-s" && c.args[i + 1] === "read-only"))
                throw Error("Команда Codex не подтверждает режим только для чтения")
            if (feature("routes") && rt.name === "codex" && model && !c.args.some((v,i) => v === "-m" && c.args[i+1] === model))
                throw Error("Команда Codex не подтверждает выбранную модель")
            const launch = rt.name === "codex" && readOnly ? fenced(spawnFn,{cwd,data:DATA,key:"once:"+model,readOnly,agent:true,reviewIdentity},logEvent) : spawnFn
            const env=onceEnv(rt,c.env)
            if ((resume || captureSession) && rt.name==="codex") {
                home=readOnly && factory("sandbox")
                    ? sandboxHome(DATA,"once:"+model,cwd,/^[a-f0-9]{64}$/.test(reviewIdentity) ? reviewIdentity : "")
                    : env.CODEX_HOME || path.join(env.HOME || os.homedir(),".codex")
            }
            child = launch(c.cmd, c.args, { cwd, windowsHide: true, env })
        } catch (e) {
            resolve({ ok: false, text: "", code: null, err: e.message })
            return
        }
        if (onProc) onProc(child)
        const out = [],
            err = []
        let timedOut = false
        const lim = setTimeout(() => {
            timedOut = true
            try {
                killFn(child)
            } catch {
                /* уже закончился */
            }
        }, timeoutMs)
        child.stdout.on("data", (b) => out.push(Buffer.from(b)))
        child.stderr.on("data", (b) => err.push(Buffer.from(b)))
        child.on("error", (e) => {
            clearTimeout(lim)
            resolve({ ok: false, text: "", code: null, err: e.message })
        })
        child.on("close", async (code) => {
            clearTimeout(lim)
            const raw = Buffer.concat(out).toString("utf8"),
                e =
                    Buffer.concat(err).toString("utf8") +
                    (timedOut ? "\nснят по времени: " + Math.round(timeoutMs / 60e3) + " мин" : "")
            const text = rt.onceText ? rt.onceText(raw) : raw // ok — по ответу, а не по служебному выводу (у Codex stdout — JSONL)
            const thread = (captureSession || resume) && onceSession(rt.name, raw)
            const sessionId = captureSession && thread
            if (onUsage) {
                try {
                    const usage=onceUsage(rt.name,raw)
                    const continued=home && resume===thread
                    const fresh=home && !resume && thread
                    const proof=(continued || fresh) && await resumedUsage(home,{session:thread,usage,prompt,at:Date.now(),fresh:!!fresh})
                    const accounting=proof ? {basis:fresh ? "first" : "turn",context:proof.context,calls:proof.calls,turnId:proof.turnId,total:usage,base:proof.base}
                        : continued ? {basis:"unverified",total:usage} : undefined
                    onUsage({runtime:rt.name,model,ok:code===0 && !timedOut && !!text.trim(),usage:proof?.usage || usage,...(accounting ? {accounting} : {})})
                } catch { console.error("Не удалось записать расход разового вызова") }
            }
            resolve({ ok: code === 0 && !timedOut && !!text.trim(), text, code, err: e.trim(), ...(sessionId ? { sessionId } : {}) })
        })
        child.stdin.on("error", () => {})
        child.stdin.end(c.input || "")
    })
}

export function onceSession(name, raw) {
    for (const line of raw.split("\n")) {
        let v
        try { v = JSON.parse(line) } catch { continue }
        const id = name === "codex" && v?.type === "thread.started" ? v.thread_id :
            name === "claude" && v?.type === "result" ? v.session_id : null
        if (typeof id === "string" && /^[a-z0-9][a-z0-9_-]{7,127}$/i.test(id)) return id
    }
    return null
}
