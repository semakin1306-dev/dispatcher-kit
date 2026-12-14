// restart-fd.test.mjs — POST /api/restart закрывает дескриптор restart.log в родителе после spawn.
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-restart-fd-"))
process.env.DASH_DATA = path.join(TMP, "data")
fs.mkdirSync(process.env.DASH_DATA, { recursive: true })
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

await import("./wiring.mjs")
const { TOKEN } = await import("./config.mjs")
const { api } = await import("./http.mjs")

test("POST /api/restart закрывает открытый fd файла restart.log в родительском процессе", async () => {
    const prevPrefix = process.env.DASH_RESTART_SPAWN
    // Безвредная команда-префикс без пробелов в имени бинарника (работает на Linux, macOS и Windows).
    process.env.DASH_RESTART_SPAWN = "node -e 0 --"
    const origOpen = fs.openSync, origClose = fs.closeSync
    const opened = [], closed = []
    fs.openSync = (p, ...rest) => {
        const fd = origOpen.call(fs, p, ...rest)
        if (String(p).endsWith("restart.log"))
            opened.push(fd)
        return fd
    }
    fs.closeSync = (fd) => {
        closed.push(fd)
        return origClose.call(fs, fd)
    }
    try {
        const res = await new Promise((resolve) => {
            const req = new EventEmitter()
            req.method = "POST"
            req.url = "/api/restart"
            req.headers = { host: "127.0.0.1:4777", "x-dash-token": TOKEN }
            req.setEncoding = () => {}
            req.destroy = () => {}
            const r = new EventEmitter()
            r.code = 0
            r.writeHead = (c) => { r.code = c }
            r.end = (s) => { r.emit("finish"); resolve({ code: r.code, json: JSON.parse(String(s || "{}")) }) }
            api(req, r, new URL("http://127.0.0.1:4777/api/restart"))
            queueMicrotask(() => {
                req.emit("data", JSON.stringify({ by: "тест" }))
                req.emit("end")
            })
        })
        assert.equal(res.code, 200)
        assert.equal(res.json.ok, true)
        assert.equal(opened.length, 1, "restart.log должен открываться один раз")
        assert.ok(closed.includes(opened[0]), "дескриптор restart.log (" + opened[0] + ") должен закрываться в родителе после spawn")
    }
    finally {
        fs.openSync = origOpen
        fs.closeSync = origClose
        // Убрать за собой незакрытый fd в случае падения теста до исправления.
        for (const fd of opened)
            if (!closed.includes(fd))
                try { origClose.call(fs, fd) } catch { }
        if (prevPrefix === undefined) delete process.env.DASH_RESTART_SPAWN
        else process.env.DASH_RESTART_SPAWN = prevPrefix
    }
})
