// autochain-manual.test.mjs — POST /api/autochain при выключенном settings.autoTrain не трогает глобальную настройку.
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-autochain-manual-"))
process.env.DASH_DATA = path.join(TMP, "data")
fs.mkdirSync(path.join(process.env.DASH_DATA, "logs"), { recursive: true })
after(async () => {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
        const busy = manualChain.size > 0 || procs.size > 0 || jobList().some((j) => ["running", "queued", "waiting"].includes(j.status))
        if (!busy) break
        await new Promise((r) => setTimeout(r, 30))
    }
    for (const q of resultQ.values()) clearTimeout(q.timer)
    resultQ.clear()
    manualChain.clear()
    await settled()
    // Windows держит папку, пока в ней сидит git или антивирус: уборка временной папки не должна красить тест.
    try {
        fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch { /* временную папку уберёт система */ }
})

await import("./wiring.mjs")
const { jobList, loadJobs } = await import("./jobs.mjs")
const { loadInbox } = await import("./inbox.mjs")
const { loadStationMarks, loadSummaries } = await import("./stations.mjs")
loadJobs([])
loadInbox()
loadStationMarks()
loadSummaries()
const { settings, SETTINGS_FILE, TOKEN } = await import("./config.mjs")
const { settled } = await import("./store.mjs")
const { TREES } = await import("./trees.mjs")
const { rebuildOne } = await import("./snapshot.mjs")
const { enqueue, procs } = await import("./runner.mjs")
const { resultQ } = await import("./relay.mjs")
const { autoChain, autoRan, autoTrain, autoTrainActive, manualChain, nextHint, startManualChain, stuckTold } = await import("./autochain.mjs")
const { api } = await import("./http.mjs")

// Временный git-репозиторий для слота, чтобы autoChain дошёл до асинхронного rebuildOne().
const repo = path.join(TMP, "slot-repo")
fs.mkdirSync(repo)
const g = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" })
g("init", "-q", "-b", "staging")
g("config", "user.email", "t@t")
g("config", "user.name", "t")
fs.writeFileSync(path.join(repo, "a.txt"), "1\n")
g("add", ".")
g("commit", "-qm", "init")
g("checkout", "-qb", "dev/wv-0001-demo")

function postApi(pathname, body) {
    return new Promise((resolve) => {
        const req = new EventEmitter()
        req.method = "POST"
        req.url = pathname
        req.headers = { host: "127.0.0.1:4777", "x-dash-token": TOKEN }
        req.setEncoding = () => {}
        req.destroy = () => {}
        const res = new EventEmitter()
        res.code = 0
        res.headers = {}
        res.body = ""
        res.writeHead = (c, h) => { res.code = c; res.headers = h || {} }
        res.end = (s) => {
            res.body = String(s || "")
            res.emit("finish")
            resolve({ code: res.code, json: JSON.parse(res.body || "{}") })
        }
        api(req, res, new URL("http://127.0.0.1:4777" + pathname))
        queueMicrotask(() => {
            req.emit("data", JSON.stringify(body))
            req.emit("end")
        })
    })
}

test("POST /api/autochain при settings.autoTrain === false не меняет настройку, и /api/settings пишет false", async () => {
    settings.autoTrain = false
    const key = "slot-manual-1"
    TREES.push({ key, kind: "slot", tag: "S1", path: repo, readOnly: false })
    try {
        const r1 = await postApi("/api/autochain", { tree: key })
        assert.equal(r1.code, 200)
        // Сразу после ответа autoChain ещё в полёте (ждёт rebuildOne): глобальная настройка должна остаться false.
        assert.equal(settings.autoTrain, false, "settings.autoTrain не должен становиться true во время хода /api/autochain")
        const r2 = await postApi("/api/settings", { autoCommit: false })
        assert.equal(r2.code, 200)
        assert.equal(r2.json.settings.autoTrain, false, "ответ /api/settings не должен содержать autoTrain: true")
        await settled()
        const onDisk = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"))
        assert.equal(onDisk.autoTrain, false, "на диск в settings.json должно записаться autoTrain: false")
        // Дождаться завершения autoChain, чтобы не оставлять git-подпроцессов в TMP.
        const end = Date.now() + 5000
        while (Date.now() < end && manualChain.has(key))
            await new Promise((r) => setTimeout(r, 20))
        assert.equal(manualChain.has(key), false, "без кода цепочка должна завершиться и снять метку")
    }
    finally {
        const idx = TREES.findIndex((t) => t.key === key)
        if (idx >= 0) TREES.splice(idx, 1)
    }
})

test("manualChain действует только на выбранный слот и виден в autoTrainActive и nextHint", () => {
    settings.autoTrain = false
    manualChain.add("slot-a")
    try {
        assert.equal(autoTrainActive("slot-a"), true)
        assert.equal(autoTrainActive("slot-b"), false)
        const base = { verdict: { build: "ok", guards: "none", tests: "none", regress: "none" }, stages: [] }
        assert.match(nextHint({ key: "slot-a", ...base }), /дашборд запустит сам/)
        assert.match(nextHint({ key: "slot-b", ...base }), /запустит владелец/)
    }
    finally {
        manualChain.delete("slot-a")
    }
})

test("manualChain: при тупике (chain.stuck) метка снимается, чтобы не оставлять скрытый автопоезд", async () => {
    settings.autoTrain = false
    const key = "slot-stuck-1"
    const webFile = path.join(repo, "apps", "web", "x.js")
    fs.mkdirSync(path.dirname(webFile), { recursive: true })
    fs.writeFileSync(webFile, "export const x = 1\n")
    TREES.push({ key, kind: "slot", tag: "S2", path: repo, readOnly: false })
    try {
        const snap = await rebuildOne(key)
        assert.ok(snap && snap.hasCode && snap.fp, "слот с правкой в apps/web должен иметь hasCode и fp")
        // Имитируем тупик: станцию guards на этом коде уже пробовали, итога нет → once("guards") вернёт false.
        autoRan.add(key + "|chain|" + snap.fp + "|guards")
        await startManualChain(key, "тест тупика")
        assert.equal(manualChain.has(key), false, "при тупике chain.stuck метка manualChain должна быть снята")
        assert.equal(autoTrainActive(key), false)
        assert.ok([...stuckTold].some((k) => k.startsWith(key + "|stuck|")), "должен сработать noteStuck")
    }
    finally {
        manualChain.delete(key)
        const idx = TREES.findIndex((t) => t.key === key)
        if (idx >= 0) TREES.splice(idx, 1)
        fs.rmSync(path.join(repo, "apps"), { recursive: true, force: true })
    }
})

test("manualChain: во время идущего прогона метка стоит, по завершении красного прогона — снимается", async () => {
    settings.autoTrain = false
    const key = "slot-run-1"
    TREES.push({ key, kind: "slot", tag: "S3", path: repo, readOnly: false })
    let releaseFail = null
    try {
        // 1. Запускаем реальный прогон через runner.mjs, который сначала висит в running, а затем падает (fail).
        const job = await enqueue({
            treeKey: key,
            cwd: repo,
            label: "Красный прогон",
            taskId: "lint",
            steps: [{ show: "fail", cwd: repo, js: () => new Promise((_, rej) => { releaseFail = () => rej(new Error("красный прогон")) }) }],
        })
        const waitRun = Date.now() + 3000
        while (Date.now() < waitRun && !releaseFail)
            await new Promise((r) => setTimeout(r, 15))
        assert.equal(job.status, "running")
        assert.equal(typeof releaseFail, "function")

        // 2. Пока прогон идёт, startManualChain откладывает шаг и сохраняет метку manualChain.
        const button = startManualChain(key, "кнопка владельца")
        const answer = autoChain(key, "решение «перепрогон»")
        assert.equal(answer, button, "два одновременных запроса делят один шаг и один таймер")
        await button
        assert.equal(manualChain.has(key), true, "во время идущего прогона метка manualChain должна стоять")
        assert.equal(autoTrainActive(key), true)

        // 3. Прогон завершается красным (fail) — runner.mjs обязан снять метку manualChain.
        releaseFail()
        const waitEnd = Date.now() + 3000
        while (Date.now() < waitEnd && job.status === "running")
            await new Promise((r) => setTimeout(r, 15))
        assert.equal(job.status, "fail")
        assert.equal(manualChain.has(key), false, "после красного прогона метка manualChain должна быть снята")

        // 4. Прямой вызов autoTrain с красным итогом также снимает метку.
        manualChain.add(key)
        await autoTrain({ id: "j-red-2", tree: key, task: "lint", status: "fail" })
        assert.equal(manualChain.has(key), false, "autoTrain при fail должен снимать manualChain")

        // 5. Лимит повторов (tries = 360) при занятом слоте также снимает метку.
        manualChain.add(key)
        loadJobs([{ id: "j-busy", tree: key, task: "lint", status: "running" }])
        await autoChain(key, "тест лимита повторов", 360)
        assert.equal(manualChain.has(key), false, "при исчерпании лимита повторов метка должна сниматься")
    }
    finally {
        if (releaseFail) try { releaseFail() } catch { }
        for (const q of resultQ.values()) clearTimeout(q.timer)
        resultQ.clear()
        loadJobs([])
        manualChain.delete(key)
        const idx = TREES.findIndex((t) => t.key === key)
        if (idx >= 0) TREES.splice(idx, 1)
    }
})

test("строгое ревью ждёт сборку и гарды, пропускает ненужные станции и готовый вердикт", async () => {
    const { strictReviewDue } = await import("./autochain.mjs")
    const rv = { id: "review", done: false }
    const ready = { build: "ok", guards: "green", tests: "green" }
    const proofs = [{state:"ok"}]
    for (const state of ["none", "fail", "stale", "running"]) {
        assert.equal(strictReviewDue({ ...ready, tests:state }, rv, true, proofs), false)
        assert.equal(strictReviewDue(ready, rv, true, [{state}]), false)
        assert.equal(strictReviewDue({ ...ready, build: state }, rv, true, proofs), false)
        assert.equal(strictReviewDue({ ...ready, guards: state }, rv, true, proofs), false)
    }
    assert.equal(strictReviewDue(ready, rv, true, proofs), true)
    assert.equal(strictReviewDue({ ...ready, tests: "fail" }, rv, true, proofs), false)
    assert.equal(strictReviewDue(ready, rv, true, [{ task: "jest", state: "fail" }]), false)
    assert.equal(strictReviewDue({ build: "notneeded", guards: "notneeded", tests: "notneeded" }, rv, true, proofs), true)
    assert.equal(strictReviewDue(ready, { ...rv, done: true }, true), false)
    assert.equal(strictReviewDue(ready, undefined, true), false)
    assert.equal(strictReviewDue(ready, rv, false), false)
})

test("отрицательное ревью не ставится второй раз через общую очередь и не будит автора",async()=>{
    const {queueResult,dedicatedReview}=await import("./relay.mjs")
    const job={id:"j88",tree:"slot-red",task:"review",status:"fail",review:{verdict:"ВОПРОСЫ"}}
    const previous=settings.stagingSlots
    settings.stagingSlots=[job.tree]
    try {
        assert.equal(dedicatedReview(job,true),true)
        assert.equal(dedicatedReview(job,false),false)
        assert.equal(dedicatedReview({...job,status:"ok"},true),false)
        assert.equal(dedicatedReview({...job,task:"tests"},true),false)
        queueResult(job)
        assert.equal(resultQ.has(job.tree),false)
    } finally { settings.stagingSlots=previous }
})

test("подсказка слота сначала показывает границы плана, затем регресс и только потом ревью", async()=>{
    const { automaticHold }=await import("./autochain.mjs")
    const t={key:"slot-a",verdict:{build:"ok",guards:"green",tests:"green",regress:"none"},
        stages:[{id:"review",done:false}],planError:"За границами волны"}
    assert.equal(nextHint(t),t.planError)
    assert.equal(automaticHold(t),t.planError)
    delete t.planError
    assert.match(nextHint(t),/регресс/)
    t.verdict.regress="green"
    assert.match(nextHint(t),/ревью/)
})

test("после последнего отказа исправленный код доходит только до адресных проверок",async()=>{
    const {verifyEditedSlot}=await import("./autochain.mjs")
    const t={review:{fresh:false,verdict:"ПРОТИВ",jobId:"j8"},stages:[{id:"tests",done:false}]}
    const balance={review:{capped:true}}
    assert.equal(verifyEditedSlot(t,balance),true)
    assert.equal(verifyEditedSlot({...t,review:{...t.review,fresh:true}},balance),false)
    assert.equal(verifyEditedSlot({...t,stages:[{id:"regress",done:false}]},balance),false)
    assert.equal(verifyEditedSlot(t,{...balance,epic:{unknown:1}}),false)
})

test("два таймера восстановления ставят ровно один технический повтор с исходным фильтром",async () => {
    const {S}=await import("./state.mjs")
    const {TASKS}=await import("./tasks.mjs")
    const {PROJECT}=await import("../slots.mjs")
    const {codeFp}=await import("./fingerprint.mjs")
    const {requeueInterrupted}=await import("./runner.mjs")
    const {scheduleTechnical}=await import("./recovery-rules.mjs")
    // Предыдущий ручной прогон обновляет снимок асинхронно. Завершаем старый обход до подмены слота.
    await S.rebuilding
    const fp=await codeFp(repo,true),key="slot-recovery",task="retry-check"
    const tree={key,kind:"slot",tag:"S4",plannedBranch:"dev/wv-0001-demo",epic:"demo",path:repo,exists:true,fp,wave:"WV-0001"}
    const prev={snap:S.snap,auto:settings.autoTrain,off:settings.autoTrainOff}
    const job={id:"j51",epic:tree.epic,tree:key,task,input:"demo.spec.ts",auto:true,status:"fail",
        fpStart:fp,fpEnd:fp,envFail:"network",queuedAt:Date.now()-40000,endedAt:Date.now()-30000}
    try {
        TREES.push(tree)
        const now=Date.now()
        S.snap={t0:now,merges:[],trees:[{...tree,snapAt:now}]}
        TASKS[task]={id:task,input:{},label:"Проверка",lane:"main",dynamic:async()=>[
            {show:"Проверка",cwd:repo,js:async()=>{throw Error("ECONNRESET")}}]}
        PROJECT.stations.tests.push(task)
        assert.ok(scheduleTechnical(job,PROJECT.stations,tree,"",Date.now()-20000))
        loadJobs([JSON.parse(JSON.stringify(job))])
        settings.autoTrain=true
        settings.autoTrainOff={[key]:true}
        await requeueInterrupted()
        assert.equal(jobList().length,1)
        assert.ok(!jobList()[0].requeued)
        settings.autoTrainOff={}
        await Promise.all([requeueInterrupted(),requeueInterrupted()])
        const retry=jobList()[1]
        assert.ok(retry,"повтор поставлен")
        assert.equal(retry.envRetryOf,job.id)
        assert.equal(retry.input,job.input)
        const end=Date.now()+5000
        while (Date.now()<end && ["queued","waiting","running"].includes(retry.status))
            await new Promise(resolve=>setTimeout(resolve,25))
        assert.equal(retry.status,"fail")
        assert.ok(!retry.retryAt)
        await requeueInterrupted()
        assert.equal(jobList().length,2)
    } finally {
        settings.autoTrain=prev.auto
        settings.autoTrainOff=prev.off
        S.snap=prev.snap
        TREES.splice(TREES.indexOf(tree),1)
        PROJECT.stations.tests.splice(PROJECT.stations.tests.indexOf(task),1)
        delete TASKS[task]
        for (const q of resultQ.values()) clearTimeout(q.timer)
        resultQ.clear()
        loadJobs([])
    }
})
