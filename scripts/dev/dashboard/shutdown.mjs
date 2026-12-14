// shutdown.mjs — синхронная остановка сервера по сигналу (SIGINT, SIGTERM, SIGHUP, SIGBREAK).
//
// Дочерние процессы из потока-помощника spawner.mjs нельзя снимать через postMessage перед process.exit(): главный поток
// выходит раньше, чем помощник успеет получить сообщение, и агенты с прогонами остаются сиротами. Поэтому здесь деревья
// процессов снимаются синхронно прямо в главном потоке (POSIX — killPosixTree с эскалацией SIGTERM → SIGKILL,
// Windows — taskkill /T /F через spawnSync), и только после этого сбрасываются журналы и вызывается exit(0).
import cp from "node:child_process"
import fs from "node:fs"
import { killPosixTree, parentTable, treeOf } from "./proc-tree.mjs"

export const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]
const DEFAULT_GRACE_MS = 2000
const POLL_MS = 50
const KILL_WAIT_MS = 300

const sleepSync = (ms) => {
    try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    }
    catch { }
}

const isZombie = (pid) => {
    if (process.platform !== "linux")
        return false
    try {
        const s = fs.readFileSync("/proc/" + pid + "/stat", "utf8")
        const i = s.lastIndexOf(")")
        return i >= 0 && s[i + 2] === "Z"
    }
    catch {
        return false
    }
}

const pidAlive = (pid) => {
    if (!(pid > 0))
        return false
    try {
        process.kill(pid, 0)
        return !isZombie(pid)
    }
    catch (e) {
        return !!(e && e.code === "EPERM")
    }
}

const waitGone = (pids, maxMs, alive = pidAlive) => {
    const end = Date.now() + maxMs
    while (Date.now() < end) {
        if (!pids.some(alive))
            return true
        sleepSync(POLL_MS)
    }
    return !pids.some(alive)
}

/** Синхронно снять деревья процессов: на Windows — taskkill /T /F, на POSIX — SIGTERM с ожиданием и эскалацией до SIGKILL. */
export function killTreesSync(children, {
    graceMs = DEFAULT_GRACE_MS,
    parentTable: readTable = parentTable,
    killPosixTree: killTree = killPosixTree,
    pidAlive: alive = pidAlive,
    killPid = (p, sig) => process.kill(p, sig),
    platform = process.platform,
} = {}) {
    const roots = []
    const seen = new Set()
    for (const c of children || []) {
        if (!c)
            continue
        // Снять задание из очереди ворот ssh, если оно ещё не стартовало (безопасно и для уже запущенного двойника).
        if (typeof c.treeKill === "function") {
            try {
                c.treeKill()
            }
            catch { }
        }
        if (c.exitCode != null || c.signalCode != null)
            continue
        const pid = Number(c.pid)
        if (pid > 0 && !seen.has(pid)) {
            seen.add(pid)
            roots.push(pid)
        }
    }
    if (!roots.length)
        return

    if (platform === "win32") {
        for (const pid of roots) {
            try {
                cp.spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 15000 })
            }
            catch { /* уже вышел */ }
        }
        return
    }

    // Снимок таблицы процессов до SIGTERM: если родитель умрёт раньше упрямого потомка, потомок перевешается на init,
    // но мы всё равно сохраним его pid для эскалации SIGKILL.
    let table
    try {
        table = readTable() || new Map()
    }
    catch (e) {
        console.error("таблица процессов при выходе:", (e && e.message) || e)
        table = new Map()
    }
    const allPids = new Set()
    for (const pid of roots) {
        for (const p of treeOf(pid, table))
            allPids.add(p)
        killTree(pid, "SIGTERM")
    }
    const list = [...allPids]
    if (waitGone(list, graceMs, alive))
        return

    for (const pid of roots) {
        if (alive(pid))
            killTree(pid, "SIGKILL")
    }
    for (const p of list) {
        if (alive(p)) {
            try {
                killPid(p, "SIGKILL")
            }
            catch { /* уже вышел */ }
        }
    }
    waitGone(list, KILL_WAIT_MS, alive)
}

/** Последовательность остановки сервера: остановка прогонов и агентов → отметка выхода → сброс журналов → exit(0). */
export function shutdownNow({
    signal = "",
    procs,
    agents,
    noteExit,
    flushRuns,
    flushSync,
    graceMs = DEFAULT_GRACE_MS,
    killTrees = killTreesSync,
    exit = (c) => process.exit(c),
} = {}) {
    let killErr = null
    try {
        const children = []
        if (procs) {
            for (const c of procs.values())
                if (c)
                    children.push(c)
        }
        if (agents) {
            for (const a of agents.values()) {
                if (!a || a.dead)
                    continue
                try {
                    if (a.rt && a.rt.kill)
                        a.rt.kill()
                }
                catch { /* уже остановлен */ }
                if (a.rt && a.rt.proc)
                    children.push(a.rt.proc)
                if (a.proc)
                    children.push(a.proc)
            }
        }
        killTrees(children, { graceMs })
    }
    catch (e) {
        killErr = e
        console.error("остановка деревьев при выходе:", (e && e.message) || e)
    }
    finally {
        if (noteExit) {
            try {
                noteExit(killErr ? { signal, code: 0, err: killErr, origin: "shutdown.killTrees" } : { signal, code: 0 })
            }
            catch { /* отметка выхода не должна срывать сброс журналов */ }
        }
        if (flushRuns) {
            try {
                flushRuns(true)
            }
            catch (e) {
                console.error("сброс прогонов при выходе:", (e && e.message) || e)
            }
        }
        if (flushSync) {
            try {
                flushSync()
            }
            catch (e) {
                console.error("сброс состояния при выходе:", (e && e.message) || e)
            }
        }
        exit(0)
    }
}

/** Повесить единый обработчик остановки на все сигналы, доступные на этой ОС. Возвращает функцию снятия обработчиков. */
export function installShutdown(deps, signals = SHUTDOWN_SIGNALS) {
    let stopping = false
    const added = []
    for (const sig of signals) {
        const fn = () => {
            if (stopping)
                return
            stopping = true
            shutdownNow({ ...deps, signal: sig })
        }
        try {
            process.on(sig, fn)
            added.push([sig, fn])
        }
        catch { /* сигнала нет на этой ОС */ }
    }
    return () => {
        for (const [sig, fn] of added)
            process.removeListener(sig, fn)
    }
}
