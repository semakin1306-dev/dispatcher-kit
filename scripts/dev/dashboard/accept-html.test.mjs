// accept-html.test.mjs — экранирование HTML и Content-Type в маршрутах /api/accept-rec и /api/accept-trace.
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-accept-html-"))
process.env.DASH_DATA = path.join(TMP, "data")
process.env.DASH_DRY = "1"
fs.mkdirSync(process.env.DASH_DATA, { recursive: true })
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

await import("./wiring.mjs")
const { DATA, TOKEN } = await import("./config.mjs")
const { setModuleStates } = await import("./modules.mjs")
const { api } = await import("./http.mjs")
setModuleStates({ accept: true })

function getApi(pathnameAndQuery) {
    return new Promise((resolve) => {
        const req = new EventEmitter()
        req.method = "GET"
        req.url = pathnameAndQuery
        req.headers = { host: "127.0.0.1:4777" }
        const res = new EventEmitter()
        res.code = 200
        res.headers = {}
        res.writeHead = (c, h) => { res.code = c; res.headers = h || {} }
        res.end = (s) => {
            res.emit("finish")
            resolve({ code: res.code, headers: res.headers, body: String(s || "") })
        }
        api(req, res, new URL("http://127.0.0.1:4777" + pathnameAndQuery))
    })
}

test("/api/accept-rec: отдаёт text/html; charset=utf-8 и экранирует wave, test и name", async () => {
    const wave = "<script>x</script>"
    const safeDir = wave.replace(/[^\w.-]+/g, "_")
    // Символы & и ' разрешены в именах файлов на Linux, macOS и Windows, но требуют HTML-экранирования.
    const testDir = path.join(DATA, "accept-rec", safeDir, "case&'1")
    fs.mkdirSync(testDir, { recursive: true })
    fs.writeFileSync(path.join(testDir, "shot&'a.png"), "x")

    const r = await getApi("/api/accept-rec?t=" + encodeURIComponent(TOKEN) + "&wave=" + encodeURIComponent(wave))
    assert.equal(r.code, 200)
    assert.equal(r.headers["content-type"], "text/html; charset=utf-8")
    assert.ok(!r.body.includes("<script>x</script>"), "wave не должен попадать в HTML неэкранированным")
    assert.ok(r.body.includes("&lt;script&gt;x&lt;/script&gt;"))
    assert.ok(r.body.includes("<h4>case&amp;&#39;1</h4>"), "имя теста должно экранироваться")
    assert.ok(r.body.includes("<small>shot&amp;&#39;a.png</small>"), "имя файла должно экранироваться")
})

test("/api/accept-trace: требует токен, отдаёт text/html; charset=utf-8 и экранирует z и cap", async () => {
    // Имя каталога с & и ' разрешено на Windows, macOS и Linux, но требует HTML-экранирования.
    const rel = "wave&'1/trace.zip"
    const zip = path.join(DATA, "accept-rec", rel)
    fs.mkdirSync(path.dirname(zip), { recursive: true })
    fs.writeFileSync(zip, "stub-zip")

    // Без токена — отказ 403.
    const noTok = await getApi("/api/accept-trace?p=" + encodeURIComponent(rel))
    assert.equal(noTok.code, 403)

    // На POSIX подкладываем поддельный unzip в PATH (без внешних зависимостей), чтобы проверить и экранирование cap.
    const prevPath = process.env.PATH || ""
    const canFakeUnzip = process.platform !== "win32"
    if (canFakeUnzip) {
        const bin = path.join(TMP, "bin")
        fs.mkdirSync(bin, { recursive: true })
        const fakeScript = path.join(bin, "unzip-fake.mjs")
        const script = [
            'const flag = process.argv[2];',
            'if (flag === "-l") console.log("  100  2026-01-01 00:00   resources/page@1-1020.jpeg");', // publish-check: allow имя кадра Playwright trace
            'else if (flag === "-p") {',
            '  console.log(JSON.stringify({ type: "context-options", wallTime: 1000, monotonicTime: 0 }));',
            '  console.log(JSON.stringify({ type: "before", startTime: 10, title: "клик <img src=x onerror=1> & \\"q\\" \'s\'" }));',
            '}',
        ].join("\n") + "\n"
        fs.writeFileSync(fakeScript, script)
        const shQ = (s) => '"' + s.replace(/[\\"$`]/g, "\\$&") + '"'
        const unzipPath = path.join(bin, "unzip")
        fs.writeFileSync(unzipPath, "#!/bin/sh\nexec " + shQ(process.execPath) + " " + shQ(fakeScript) + ' "$@"\n', { mode: 0o755 })
        process.env.PATH = bin + path.delimiter + prevPath
    }
    try {
        const r = await getApi("/api/accept-trace?t=" + encodeURIComponent(TOKEN) + "&p=" + encodeURIComponent(rel))
        assert.equal(r.code, 200)
        assert.equal(r.headers["content-type"], "text/html; charset=utf-8")
        assert.ok(r.body.includes("<title>Кадры wave&amp;&#39;1/trace.zip</title>"), "z в <title> должен экранироваться")
        assert.ok(!r.body.includes("wave&'1"), "сырое z не должно попадать в HTML")
        if (canFakeUnzip) {
            assert.ok(r.body.includes("f=resources%2Fpage%401-1020.jpeg"), "Кадр должен открываться по пути внутри архива")
            assert.ok(!r.body.includes("<img src=x onerror=1>"), "сырой cap не должен попадать в HTML")
            assert.ok(
                r.body.includes("<figcaption>1. клик &lt;img src=x onerror=1&gt; &amp; &quot;q&quot; &#39;s&#39;</figcaption>"),
                "cap в <figcaption> должен экранироваться через h()",
            )
        }
    }
    finally {
        process.env.PATH = prevPath
    }
})

test("Прямая ссылка на стенд сохраняет фильтры и исключает команды API", async () => {
    const { standLink } = await import("./ui/accept-view.js")
    const base = "https://stand.example.org"
    assert.equal(standLink("Стенд /report?group=a,b,c", base), base + "/report?group=a,b,c")
    assert.equal(standLink("POST /api/data", base), "")
    assert.equal(standLink("//outside.example.org", base), "")
})

test("Маршрут стенда выбирает только подходящую роль", async () => {
    const { standRoute } = await import("./ui/accept-view.js")
    const paths = ["/space/", "/space/team/"]
    assert.equal(standRoute("https://example.org/space/team/report", paths), "/space/team/")
    assert.equal(standRoute("https://example.org/spaces/report", paths), "")
})
