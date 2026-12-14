// shutdown.test.mjs — проверка синхронной остановки дочерних процессов (spawner.mjs в потоке-помощнике) по SIGTERM.
import { test } from "node:test"
import assert from "node:assert/strict"
import cp from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { killTreesSync, shutdownNow } from "./shutdown.mjs"
import { DEMO_PROJECT } from "../project.mjs"
import { freePort } from "../../../test/fixtures/fake-runtime.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const KIT = path.resolve(HERE, "..", "..", "..")
const SPAWNER_URL = pathToFileURL(path.join(HERE, "spawner.mjs")).href
const SHUTDOWN_URL = pathToFileURL(path.join(HERE, "shutdown.mjs")).href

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

const alive = (pid) => {
    try {
        process.kill(pid, 0)
        return !isZombie(pid)
    }
    catch {
        return false
    }
}

function runParent(script, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        const env = { ...process.env }
        delete env.DASH_SPAWN_INLINE
        const p = cp.spawn(process.execPath, ["--input-type=module", "-e", script], {
            stdio: ["ignore", "pipe", "pipe"],
            env,
        })
        let out = "", err = "", ready = null, settled = false
        const killParent = () => {
            if (p.exitCode === null && p.signalCode === null)
                try { p.kill("SIGKILL") } catch { }
        }
        const finish = (fn, v) => {
            if (settled)
                return
            settled = true
            clearTimeout(timer)
            fn(v)
        }
        const timer = setTimeout(() => {
            killParent()
            finish(reject, new Error("таймаут ожидания родителя (" + timeoutMs + " мс), stdout: " + out + " / stderr: " + err))
        }, timeoutMs)
        timer.unref()
        p.stderr.on("data", (d) => { err += d })
        p.stdout.on("data", (d) => {
            out += d
            const nl = out.indexOf("\n")
            if (nl >= 0 && !ready) {
                try {
                    ready = JSON.parse(out.slice(0, nl))
                }
                catch (e) {
                    killParent()
                    return finish(reject, new Error("не разобран ответ родителя: " + out + " / " + err + " (" + e.message + ")"))
                }
                p.kill("SIGTERM")
            }
        })
        p.on("error", (e) => { killParent(); finish(reject, e) })
        p.on("exit", (code, sig) => finish(resolve, { code, sig, ready, out, err }))
    })
}

test("shutdownNow: при исключении в killTrees всё равно выполняются noteExit с ошибкой, flushRuns, flushSync и exit(0)", () => {
    const calls = []
    let exitInfo = null, exitCode = null
    const boom = new Error("ps недоступен")
    const prevErr = console.error
    const logged = []
    console.error = (...a) => logged.push(a.join(" "))
    try {
        shutdownNow({
            signal: "SIGTERM",
            procs: new Map(),
            agents: new Map(),
            killTrees: () => { throw boom },
            noteExit: (x) => { calls.push("noteExit"); exitInfo = x },
            flushRuns: (s) => calls.push("flushRuns:" + s),
            flushSync: () => calls.push("flushSync"),
            exit: (c) => { calls.push("exit:" + c); exitCode = c },
        })
    }
    finally {
        console.error = prevErr
    }
    assert.deepEqual(calls, ["noteExit", "flushRuns:true", "flushSync", "exit:0"])
    assert.equal(exitCode, 0)
    assert.equal(exitInfo.signal, "SIGTERM")
    assert.equal(exitInfo.err, boom)
    assert.ok(logged.some((s) => s.includes("ps недоступен")), "ошибка снятия деревьев должна писаться в console.error")
})

test("killTreesSync: при ошибке parentTable пишет в console.error и всё равно шлёт сигналы корням", () => {
    const sent = []
    const logged = []
    const prevErr = console.error
    console.error = (...a) => logged.push(a.join(" "))
    const aliveSet = new Set([99999991, 99999992])
    try {
        killTreesSync([{ pid: 99999991 }, { pid: 99999992 }], {
            graceMs: 0,
            platform: "linux",
            parentTable: () => { throw new Error("ps недоступен") },
            killPosixTree: (pid, sig) => {
                sent.push([pid, sig])
                if (pid === 99999991 || sig === "SIGKILL")
                    aliveSet.delete(pid)
            },
            pidAlive: (pid) => aliveSet.has(pid),
            killPid: (pid, sig) => {
                sent.push(["pid", pid, sig])
                aliveSet.delete(pid)
            },
        })
    }
    finally {
        console.error = prevErr
    }
    assert.ok(logged.some((s) => s.includes("ps недоступен")), "ошибка parentTable должна писаться в console.error")
    assert.deepEqual(sent, [
        [99999991, "SIGTERM"],
        [99999992, "SIGTERM"],
        [99999992, "SIGKILL"],
    ])
})

test("SIGTERM родителю синхронно снимает процесс, запущенный через поток-помощник spawner.mjs", { skip: process.platform === "win32" }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dash-shutdown-"))
    const mark = path.join(tmp, "marks.json")
    try {
        const script = `
            import fs from "node:fs"
            import { spawn } from ${JSON.stringify(SPAWNER_URL)}
            import { installShutdown } from ${JSON.stringify(SHUTDOWN_URL)}
            const log = []
            const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"])
            const procs = new Map([["j1", child]])
            installShutdown({
                procs,
                agents: new Map(),
                noteExit: (x) => log.push("exit:" + x.signal),
                flushRuns: (s) => log.push("runs:" + s),
                flushSync: () => { log.push("store"); fs.writeFileSync(${JSON.stringify(mark)}, JSON.stringify(log)) },
                graceMs: 500,
            })
            child.on("spawn", () => console.log(JSON.stringify({ pid: child.pid })))
        `
        const r = await runParent(script)
        assert.equal(r.code, 0, "ожидался выход 0, stderr: " + r.err)
        assert.ok(r.ready && r.ready.pid > 0, "дочерний процесс не стартовал: " + r.err)
        try {
            assert.equal(alive(r.ready.pid), false, "дочерний процесс остался сиротой после SIGTERM")
        }
        finally {
            if (alive(r.ready.pid))
                try { process.kill(r.ready.pid, "SIGKILL") } catch { }
        }
        assert.deepEqual(JSON.parse(fs.readFileSync(mark, "utf8")), ["exit:SIGTERM", "runs:true", "store"])
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test("эскалация SIGTERM → SIGKILL и остановка агента (rt.kill + дерево proc)", { skip: process.platform === "win32" }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dash-shutdown-esc-"))
    const mark = path.join(tmp, "marks.json")
    try {
        const script = `
            import fs from "node:fs"
            import { spawn } from ${JSON.stringify(SPAWNER_URL)}
            import { installShutdown } from ${JSON.stringify(SHUTDOWN_URL)}
            const log = []
            // Дочерний процесс намеренно игнорирует SIGTERM — проверка эскалации до SIGKILL.
            const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); console.log('armed'); setInterval(() => {}, 10000)"])
            const agents = new Map([["slot1", { dead: false, proc: child, rt: { proc: child, kill() { log.push("rt.kill") } } }]])
            installShutdown({
                procs: new Map(),
                agents,
                noteExit: (x) => log.push("exit:" + x.signal),
                flushRuns: () => log.push("runs"),
                flushSync: () => { log.push("store"); fs.writeFileSync(${JSON.stringify(mark)}, JSON.stringify(log)) },
                graceMs: 250,
            })
            let sent = false
            child.stdout.on("data", () => {
                if (!sent && child.pid > 0) {
                    sent = true
                    console.log(JSON.stringify({ pid: child.pid }))
                }
            })
        `
        const r = await runParent(script)
        assert.equal(r.code, 0, "ожидался выход 0, stderr: " + r.err)
        assert.ok(r.ready && r.ready.pid > 0)
        try {
            // Выход родителя и удаление дочернего PID ядром наблюдаются в разном порядке под нагрузкой.
            const deadline = Date.now() + 1000
            while (alive(r.ready.pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
            assert.equal(alive(r.ready.pid), false, "упрямый агент должен быть снят SIGKILL")
        }
        finally {
            if (alive(r.ready.pid))
                try { process.kill(r.ready.pid, "SIGKILL") } catch { }
        }
        assert.deepEqual(JSON.parse(fs.readFileSync(mark, "utf8")), ["rt.kill", "exit:SIGTERM", "runs", "store"])
    }
    finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test("реальный сервер (boot.mjs) стартует и выходит по SIGTERM с кодом 0", { skip: process.platform === "win32" }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dash-boot-sigterm-"))
    const port = await freePort()
    const dataDir = path.join(tmp, "data")
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    for (const k of ["DASH_DATA", "DASH_PORT", "DASH_DRY", "DASH_EPIC_FILE", "DISPATCHER_MAIN", "DISPATCHER_WT"]) delete env[k]
    Object.assign(env, {
        DISPATCHER_PROJECT: DEMO_PROJECT,
        DISPATCHER_HOME: path.join(tmp, "no-home.json"),
        DISPATCHER_MAIN: path.join(tmp, "repo"),
        DISPATCHER_WT: path.join(tmp, "wt"),
        DASH_DATA: dataDir,
        DASH_PORT: String(port),
    })
    fs.mkdirSync(env.DISPATCHER_MAIN, { recursive: true })
    const srv = cp.spawn(process.execPath, ["scripts/dev/dashboard/server.mjs"], { cwd: KIT, env, stdio: ["ignore", "pipe", "pipe"] })
    let out = "", err = ""
    srv.stdout.on("data", (d) => { out += d })
    srv.stderr.on("data", (d) => { err += d })
    try {
        const deadline = Date.now() + 15000
        let up = false
        while (Date.now() < deadline && srv.exitCode === null) {
            const ok = await fetch(`http://127.0.0.1:${port}/api/summary`, { signal: AbortSignal.timeout(1000) }).then((r) => r.status === 200, () => false)
            if (ok) { up = true; break }
            await new Promise((r) => setTimeout(r, 150))
        }
        assert.equal(up, true, "сервер не поднялся: " + out + "\n" + err)
        srv.kill("SIGTERM")
        const done = await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error("сервер не вышел по SIGTERM за 10 с: " + err)), 10000)
            t.unref()
            srv.once("exit", (code, sig) => { clearTimeout(t); resolve({ code, sig }) })
        })
        assert.equal(done.code, 0, "сервер должен выйти с кодом 0, stderr: " + err)
        assert.equal(done.sig, null)
        const rec = JSON.parse(fs.readFileSync(path.join(dataDir, "last-exit.json"), "utf8"))
        assert.equal(rec.signal, "SIGTERM")
        assert.equal(rec.code, 0)
    }
    finally {
        if (srv.exitCode === null && srv.signalCode === null)
            try { srv.kill("SIGKILL") } catch { }
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
})
