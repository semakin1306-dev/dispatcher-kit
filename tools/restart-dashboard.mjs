// restart-dashboard.mjs — безопасный перезапуск сервера диспетчерской: ожидание свободного окна без остановки работы,
// короткая блокировка новых ходов, остановка и запуск заново с проверкой готовности.
//
//   node tools/restart-dashboard.mjs                — дождаться тишины (до 90 мин) и перезапустить
//   node tools/restart-dashboard.mjs --wait-min=30  — свой предел ожидания; не дождались — подготовка снимается, код 2
//   node tools/restart-dashboard.mjs start|status|stop — управлять только подтверждённым экземпляром
//   node tools/restart-dashboard.mjs --skip-checks  — без проверок перед перезапуском (только если сломана сама проверка)
//   node tools/restart-dashboard.mjs --reason="…"   — причина: попадёт в событие server.start нового сервера
//   node tools/restart-dashboard.mjs --no-wait-run  — не ждать конца полного прогона перед подготовкой к перезапуску
//   node tools/restart-dashboard.mjs --keep-drain   — после перезапуска ждать команды ▶ владельца
//
// Порядок (безопасный перезапуск): дождаться конца полного прогона (его части стартуют из очереди — подготовка к
// перезапуску их не пустила бы) → подготовка (drain) → дождаться конца идущих задач → перезапуск. Подготовка живёт только
// в памяти сервера. С --keep-drain передаём новому процессу просьбу об ожидании через одноразовый маркер перезапуска.
//
// Перед перезапуском проверяем слияния, загрузку модулей и журнал в сухом режиме; полный набор тестов — отдельно.
// Ошибка проверки оставляет старый сервер работать (код 3). Неответ /api/drain не считается тишиной (код 2).
// Окружение то же, что у сервера: DISPATCHER_PROJECT, DASH_PORT, DASH_DATA.
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { DRAIN_PAUSE_MS, drainRetry, fullRunLive, pageToken } from "../scripts/dev/dashboard/restart-rules.mjs"
import { DATA, PORT } from "../scripts/dev/dashboard/config.mjs"
import { portOpen } from "./port-pid.mjs"
import { askLocalStop, verifiedLocalControl } from "../scripts/dev/dashboard/local-control.mjs"
import { homeEntryOf, homeExists, homeFile, loadHome, projectFile } from "../scripts/dev/project.mjs"

// Процесс проекта дома ведёт хаб (scripts/dev/hub/server.mjs): перезапуск отсюда столкнулся бы с ним на порту, а
// остановка по порту 4777 сняла бы сам хаб. Упавший процесс проекта хаб поднимает сам.
if (homeExists() && homeEntryOf(loadHome({ file: homeFile() }), projectFile())) {
  console.log("Проект ведёт хаб дома: перезапуск — остановите хаб (Ctrl+C в его окне) и запустите снова: node scripts/dev/hub/server.mjs")
  process.exit(3)
}

const DIR = process.env.DASH_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const B = "http://127.0.0.1:" + PORT, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const reasonArg = (process.argv.find((a) => a.startsWith("--reason=")) || "").slice("--reason=".length).trim()
const waitMin = Number((process.argv.find((a) => a.startsWith("--wait-min=")) || "").split("=")[1]) || 90

const ops = new Set(["start", "status", "stop", "restart"])
const op = ops.has(process.argv[2]) ? process.argv[2] : "restart"
const keepDrain = op === "restart" && process.argv.includes("--keep-drain")
const portUp = () => portOpen(PORT)
const controlStatus = () => verifiedLocalControl(DATA, PORT)

let T = null
const token = async () => T || (T = pageToken(await (await fetch(B + "/", { signal: AbortSignal.timeout(8000) })).text()))
const drain = async (on) => {
  if (!on && keepDrain) return
  const r = await (
    await fetch(B + "/api/drain", {
      method: "POST",
      headers: { "content-type": "application/json", "x-dash-token": await token() },
      body: JSON.stringify({ on, by: "restart-dashboard", ifIdle: true }),
      signal: AbortSignal.timeout(8000),
    })
  ).json()
  if (r.error) throw new Error(r.error)
  return r
}
// Выход после сетевых запросов — через process.exitCode: немедленный process.exit на Windows бывает аварийным.
class Quit { constructor(code) { this.code = code } }

// Сервер под службой (systemd --user, launchd): после слива перезапускает служба, иначе новый сервер поднялся бы
// отсоединённым процессом вне службы, а служба осталась бы остановленной или подняла бы второй экземпляр на занятом порту.
// Пример: DASH_SERVICE_RESTART="systemctl --user restart dispatcher-dashboard"
const SERVICE_RESTART = process.env.DASH_SERVICE_RESTART || ""
async function serviceRestart(previous) {
  console.log("перезапуск через службу: " + SERVICE_RESTART)
  try { execFileSync("sh", ["-c", SERVICE_RESTART], { stdio: "inherit" }) }
  catch { console.log("команда перезапуска службы упала"); throw new Quit(1) }
  for (let i = 0; i < 40; i++) {
    const instance = await controlStatus()
    if (instance && (!previous || instance.key !== previous.key)) { console.log("сервер поднят службой, pid", instance.pid); return }
    await sleep(1000)
  }
  console.log("служба не подняла подтверждённый сервер: см. журнал службы (journalctl --user -u <служба>)")
  throw new Quit(1)
}
const drainPause = Number(process.env.DASH_DRAIN_PAUSE_MS) || DRAIN_PAUSE_MS
const drainOrQuit = async () => {
  const r = await drainRetry(() => drain(true), { pauseMs: drainPause })
  if (r.ok) {
    // Старый сервер не знает ifIdle. Не держим его в режиме подготовки между проверками.
    if (!r.st.idle && r.st.drain?.by === "restart-dashboard") await drain(false)
    return r.st
  }
  try { await drain(false) } catch { /* сервер не отвечает */ }
  console.log(
    "Сервер не ответил на /api/drain " +
      r.errors.length +
      " раза подряд (" +
      r.errors[r.errors.length - 1] +
      "): перезапуск не делаю — идущее не оборвётся. Повторите позже или проверьте свою службу.",
  )
  throw new Quit(2)
}

function checks() {
  let bad = ""
  try {
    if (execFileSync("git", ["-C", DIR, "diff", "--name-only", "--diff-filter=U"], { encoding: "utf8" }).trim())
      bad = "в рабочей копии незавершённое слияние (git diff --diff-filter=U)"
  } catch {
    /* не git — проверка слияния не нужна */
  }
  if (!bad) {
    let m = ""
    try {
      m = execFileSync(
        "git",
        ["-C", DIR, "grep", "-l", "-E", "^(<<<<<<<|>>>>>>>) ", "--", "scripts", "tools", "setup"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim()
    } catch {
      /* маркеров нет */
    }
    if (m) bad = "маркеры конфликта в файлах: " + m.split("\n").join(", ")
  }
  if (!bad) {
    try {
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import(${JSON.stringify("file:///" + DIR.replace(/\\/g, "/") + "/scripts/dev/dashboard/http.mjs")}).then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1) })`,
        ],
        {
          cwd: DIR,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          env: { ...process.env, DASH_IMPORT_CHECK: "1", DASH_DRY: "1" },
        },
      )
    } catch (e) {
      bad =
        "модули сервера не грузятся: " +
        String(e.stderr || e.message)
          .trim()
          .split("\n")
          .slice(0, 3)
          .join(" | ")
    }
  }
  if (bad) { console.log("Перезапуск отменён: " + bad + ". Живой сервер не тронут."); process.exit(3) }
  console.log("проверка перед перезапуском: слияния и модули сервера — ок")
  const name = "сухая проверка журналов loops.check.mjs"
  try {
    const res = execFileSync(process.execPath, ["scripts/dev/dashboard/loops.check.mjs", "--quiet", "--data=" + DATA], {
      cwd: DIR,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    console.log("проверка перед перезапуском: " + name + " — ок\n  " + res.trim())
  } catch (e) {
    process.stdout.write(String(e.stdout || "").slice(-4000) + String(e.stderr || "").slice(-2000))
    console.log("Перезапуск отменён: " + name + " — не прошла (код " + (e.status ?? "?") + ").")
    console.log("Почините код и повторите; --skip-checks — только если сломана сама проверка.")
    process.exit(3)
  }
}

/** Дождаться конца полного прогона (до waitMin) — до подготовки к перезапуску. Не дождались — код 2, сервер не тронут. */
async function waitFullRun() {
  const until = Date.now() + waitMin * 60000
  let said = false
  for (;;) {
    let pub = null
    try { pub = await (await fetch(B + "/api/shard", { headers: { "x-dash-token": await token() }, signal: AbortSignal.timeout(8000) })).json() } catch { return }
    if (!fullRunLive(pub)) return
    const r = pub.run || pub
    if (!said) { console.log("Идёт полный прогон " + (r.id || "") + ": жду его конца перед подготовкой к перезапуску (до " + waitMin + " мин)."); said = true }
    if (Date.now() > until) {
      console.log("Полный прогон не кончился за " + waitMin + " мин: перезапуск не делаю. Повторите позже.")
      throw new Quit(2)
    }
    await sleep(30000)
  }
}

async function waitForIdle() {
  let st = await drainOrQuit()
  if (!st.idle) console.log("Жду завершения работы (до " + waitMin + " мин).")
  const until = Date.now() + waitMin * 60000
  while (!st.idle) {
    if (Date.now() > until) {
      try { await drain(false) } catch { /* сервер не отвечает */ }
      console.log("Не дождался свободного окна: сервер оставлен работать.")
      throw new Quit(2)
    }
    await sleep(1000)
    st = await drainOrQuit()
  }
  if (keepDrain && st.queued) {
    console.log("В очереди есть задания. Чтобы их сохранить, оставляю сервер в режиме ожидания без перезапуска.")
    throw new Quit(2)
  }
}

async function stopInstance(own) {
  if (!(await askLocalStop(own))) {
    try { await drain(false) } catch { /* сервер не отвечает */ }
    console.log("Сервер уже занят: остановка отменена.")
    throw new Quit(2)
  }
  for (let i = 0; i < 40; i++) {
    const current = await controlStatus()
    if ((current && current.key !== own.key) || (!current && !(await portUp()))) return
    await sleep(500)
  }
  console.log("Не дождался остановки: процессы принудительно не завершаю.")
  throw new Quit(2)
}

async function main() {
  const own = await controlStatus()
  if (!own && await portUp()) {
    console.log("Порт " + PORT + " занят неподтверждённым процессом: ничего не меняю.")
    throw new Quit(2)
  }
  if (op === "status") { console.log(own ? "Диспетчерская работает, pid " + own.pid : "Диспетчерская не запущена."); return }
  if (op === "start" && own) { console.log("Диспетчерская уже работает, pid " + own.pid); return }
  if (keepDrain && !own) {
    console.log("Для перезапуска с ожиданием нужен работающий экземпляр. Новый сервер не запущен.")
    throw new Quit(2)
  }
  if (op === "stop" && !own) { console.log("Диспетчерская не запущена."); return }
  if (own) {
    if (!process.argv.includes("--no-wait-run")) await waitFullRun()
    await waitForIdle()
    // Не продолжать, если за время ожидания сервер успел смениться.
    if ((await controlStatus())?.key !== own.key) throw new Quit(2)
    if (op === "restart") {
      try {
        fs.mkdirSync(DATA, { recursive: true })
        fs.writeFileSync(path.join(DATA, "restart-safe.json"), JSON.stringify({ at: Date.now(), by: "restart-dashboard", reason: reasonArg || "", keepDrain }))
      } catch (e) {
        if (keepDrain) {
          console.log("Перезапуск отменён. Не удалось передать режим ожидания — " + e.message)
          throw new Quit(2)
        }
      }
      if (SERVICE_RESTART) return await serviceRestart(own)
    }
    await stopInstance(own)
    console.log("Диспетчерская остановлена.")
    if (op === "stop") return
  }
  if (await portUp()) {
    console.log("Порт " + PORT + " занят: запуск отменён.")
    throw new Quit(2)
  }
  if (SERVICE_RESTART && op === "restart") return await serviceRestart()
  const reason = reasonArg || (own ? "перезапуск со сливом (restart-dashboard)" : "запуск диспетчерской")
  fs.mkdirSync(DATA, { recursive: true })
  const out = fs.openSync(path.join(DATA, "server.log"), "a"), err = fs.openSync(path.join(DATA, "server.err.log"), "a")
  let child
  try {
    child = spawn(process.execPath, ["scripts/dev/dashboard/server.mjs"], {
      cwd: DIR, detached: true, windowsHide: true, stdio: ["ignore", out, err],
      env: { ...process.env, DASH_PORT: String(PORT), DASH_START_REASON: reason.slice(0, 300) },
    })
  } finally { fs.closeSync(out); fs.closeSync(err) }
  let launchError = null
  child.once("error", (e) => { launchError = e })
  child.unref()
  for (let i = 0; i < 40 && !launchError; i++) {
    const instance = await controlStatus()
    if (instance?.pid === child.pid) { console.log("сервер поднят, pid", instance.pid); return }
    if (instance || child.exitCode !== null) break
    await sleep(1000)
  }
  console.log("Не поднялся подтверждённый экземпляр: " + (launchError?.message || path.join(DATA, "server.err.log")))
  throw new Quit(1)
}

if (process.argv.includes("--force")) console.log("--force больше не завершает процессы принудительно.")
if (op === "restart" && !process.argv.includes("--skip-checks")) checks()
try { await main() } catch (e) { if (e instanceof Quit) process.exitCode = e.code; else throw e }
