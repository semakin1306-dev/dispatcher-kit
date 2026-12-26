import { exceptionMode } from "./orch-exception.mjs";
import { factory } from "../factory.mjs";
import { independentMerge } from "./peer-merge.mjs";
import { stagingSlot } from "./settings.mjs";
// auto-merge.mjs — исполнитель автовлива ветки в staging и автоподтягивания staging при конфликте. Работает только при
// включённом settings.autoMerge; проверки перед вливом — те же, что у кнопки «Влить».
import { DRY, logEvent, settings } from "./config.mjs";
import { addCard, addOwnerQuestion, ibId, saveInbox } from "./inbox.mjs";
import { jobList } from "./jobs.mjs";
import { agents, push, sendWhenFree } from "./agents.mjs";
import { snapNow, rebuildOne } from "./snapshot.mjs";
import { epicSlots, openEpics, treeByKey } from "./trees.mjs";
import { drainState, syncReport, syncSlot } from "./epics.mjs";
import { epicPaused } from "./epic-pause.mjs";
import { slotDecisionOf, waveFinalOf } from "./slot-done.mjs";
import { late } from "./late.mjs";
import { syncBeforeChecks, mergeEnabled, askDoneAct, askDoneText, autoMergeAct, autoSyncAct, conflictTellAct, conflictTellText, holdReason, mergePin, silentDoneDue } from "./auto-merge-rules.mjs";
import { git } from "./git.mjs";
import { TASKS } from "./tasks.mjs";
import { MAIN, PROJECT } from "../slots.mjs";

const { preflight, recipe } = late("pipeline.mjs", ["preflight", "recipe"]);
const { enqueue } = late("runner.mjs", ["enqueue"]);
const { autoChain } = late("autochain.mjs", ["autoChain"]);
// Автовлив и автоподтягивание включаются только явно (settings.json); по умолчанию выключены.
export const autoMergeOn = (key) => mergeEnabled(settings, key);
export const autoSyncOn = () => settings.autoSyncConflict === true;
const LIVE = ["queued", "waiting", "running"];
const mergeLive = () => jobList().some((j) => j.task === "merge" && LIVE.includes(j.status));
// Приёмка и сид стенда — ворота автовлива: не вливаем под работающий стенд (BL-0239).
const standBusy = () => jobList().some((j) => ["accept-run", "accept-shard", "reminder"].includes(j.task) && LIVE.includes(j.status));

const busyOf = (key) => {
    const a = agents.get(key);
    return !!(a && !a.dead && (a.busy || (a.pending && a.pending.size))) || jobList().some((j) => j.tree === key && LIVE.includes(j.status));
};

const say = (key, text) => {
    const a = agents.get(key);
    if (a)
        push(a, { id: "am-" + a.rev + Math.random().toString(36).slice(2, 4), t: "status", text });
};

const refused = new Map();
let inflight = false;

export async function autoMerge(key, why = "автопоезд") {
    if (DRY || inflight)
        return { ok: false, why: inflight ? "влив уже ставится" : "сухой режим" };
    // Захватываем до первого await: параллельные обновления снимка иначе ставят один и тот же влив несколько раз.
    inflight = true;
    try {
        let t = (snapNow() && snapNow().trees.find((x) => x.key === key)) || null;
        if (t && t.ahead > 0 && t.conflict == null)
            t = (await rebuildOne(key).catch(() => null)) || t;
        const d = autoMergeAct({
            on: autoMergeOn(key),
            drain: !!drainState(),
            t,
            final: !!t && waveFinalOf(t),
            mergeLive: mergeLive(),
            busy: busyOf(key),
            hold: t ? holdReason(slotDecisionOf(key), t.fp) : "",
        });
        if (d.act !== "merge")
            return { ok: false, why: d.why };
        if (standBusy()) {
            logEvent("merge.auto.stand-busy", { tree: key, why });
            return { ok: false, why: "идёт приёмка/сид стенда — автовлив подождёт" };
        }
        const p = await preflight("merge", key);
        const bad = (p.checks || []).filter((c) => c.ok === false);
        if (bad.some(c => c.id === "base") && !bad.some(c => ["dep", "branch", "clean"].includes(c.id))) {
            const slot = treeByKey(key);
            if (!slot || !(autoSyncOn() || stagingSlot(settings,key)) || settings.autoTrainOff?.[key] || slot.plannedBranch !== t.branch ||
                t.dirtyUntracked || busyOf(key) || !autoMergeOn(key))
                return { ok: false, why: "сначала синхронизация свободного слота" };
            const r = await syncSlot({ ...slot, ...t }, { ffOnly: false, why: "проверка совместимости перед автовливом" });
            syncReport(t, r);
            if (r.ok) {
                await rebuildOne(key);
                setTimeout(() => autoChain(key, "проверки после синхронизации staging").catch(e => console.error(e.message)), 1000).unref();
            }
            return { ok: false, why: r.text || r.fail || r.skip || "конфликт со staging" };
        }
        if (bad.length) {
            const sig = t.fp + "|" + bad.map((c) => c.id).join(",");
            if (refused.get(key) !== sig) {
                refused.set(key, sig);
                logEvent("merge.auto.refused", { tree: key, why, detail: bad.map((c) => c.text + (c.detail ? " (" + c.detail + ")" : "")).join("; ").slice(0, 300) });
                // Недостающую станцию влива ставим сами: иначе отказ называет факт, но ничего не делает (BL-0219).
                const fixable = bad.filter((c) => [...PROJECT.stations.beforeBuild, "build", "tests", "guards", "sec", "review", "regress"].includes(c.id));
                if (fixable.length) {
                    logEvent("merge.auto.refill", { tree: key, checks: fixable.map((c) => c.id) });
                    setTimeout(() => autoChain(key, "автовлив: недостаёт " + fixable.map((c) => c.id).join(", ")).catch(() => { }), 3000);
                }
            }
            return { ok: false, why: "проверка влива: " + bad.map((c) => c.text).join("; ") };
        }
        const tt = (p.trees || []).find((x) => x.key === key) || {}, br = tt.branch || t.branch;
        const pin = mergePin({ head: (await git(MAIN, ["rev-parse", "--verify", "--quiet", br + "^{commit}"])).out, snapSha: (t.last || {}).sha });
        if (!pin.ok || !p.pin || p.pin.source !== pin.sha || p.pin.branch !== br) {
            logEvent("merge.auto.refused", { tree: key, why, detail: pin.why || "снимок проверки не совпадает с закреплённым SHA" });
            return { ok: false, why: pin.why || "снимок проверки не совпадает с закреплённым SHA" };
        }
        const r = recipe("merge", { slotKey: key, branch: br, pin: p.pin });
        const job = await enqueue({
            treeKey: r.treeKey,
            cwd: r.cwd,
            label: r.label,
            taskId: "merge",
            lane: r.lane,
            steps: r.steps,
            extra: { pipeline: true, actionPin: p.pin, by: "автовлив (слово владельца 20.11)", auto: true, slot: key },
        });
        refused.delete(key);
        logEvent("merge.auto", { tree: key, why, job: job && job.id, branch: br, sha: pin.sha });
        say(
            key,
            "Автовлив: ветка " +
                br +
                " @" +
                pin.sha.slice(0, 10) +
                " — в staging (" +
                (job ? job.id : "") +
                "). Коммиты после него в этот влив не войдут. После влива ветка подтянет staging, и следующий вагон очереди придёт сам.",
        );
        return { ok: true, why: "вливаю (" + (job ? job.id : "") + ")" };
    }
    finally {
        inflight = false;
    }
}

export async function autoMergeReady(why = "проверка простоя", epic = "") {
    if (DRY || (!autoMergeOn() && !settings.stagingSlots?.length) || !snapNow() || mergeLive())
        return;
    // 04.12: эпик на паузе — его ветки не вливаются сами (влив — работа эпика, а не общий фон)
    const keys = new Set(epicSlots().filter((x) => !x.archived && (!epic || x.__epic === epic) && autoMergeOn(x.slot) && !epicPaused(x.__epic)).map((x) => x.slot));
    for (const t of snapNow().trees.filter((x) => keys.has(x.key))) {
        if (autoMergeAct({ t: t.conflict == null ? { ...t, conflict: [] } : t, final: waveFinalOf(t), busy: busyOf(t.key), hold: holdReason(slotDecisionOf(t.key), t.fp) }).act !== "merge") {
            askDone(t);
            continue;
        }
        const r = await autoMerge(t.key, why);
        if (r.ok)
            return;
    }
}

/** ключ → { fp, at } — когда и на каком коде спрашивали агента про «ГОТОВО»; escalated — на каком коде уже позвали человека. */
const askedDone = new Map(), askedEscalated = new Map();

function askDone(t) {
    const d = autoMergeAct({ drain: !!drainState(), t, final: waveFinalOf(t) });
    const asked = askedDone.get(t.key) || {};
    const a = askDoneAct({ d, t, busy: busyOf(t.key), asked: asked.fp === t.fp ? t.fp : "" });
    if (a.act === "ask") {
        askedDone.set(t.key, { fp: t.fp, at: Date.now() });
        logEvent("merge.auto.ask-done", { tree: t.key, fp: t.fp, wave: t.wagon || "", why: a.why });
        sendWhenFree(t.key, askDoneText({ ...t, key: t.key }));
        return;
    }
    // Спросили — и тишина: агент не ответил ни «ГОТОВО», ни «ЖДУ», а станции зелёные и не хватает только доклада.
    // Решение (влить без доклада или ждать агента) уходит человеку карточкой, а не висит молчаливой паузой
    // (02.12.2026: 16 и 11 минут тишины).
    if (!silentDoneDue({ asked, fp: t.fp, why: d.why, busy: busyOf(t.key) }) || askedEscalated.get(t.key) === t.fp)
        return;
    askedEscalated.set(t.key, t.fp);
    const wave = t.wagon || t.wave || "", mins = Math.round((Date.now() - asked.at) / 60000);
    logEvent("merge.auto.silent", { tree: t.key, fp: t.fp, wave, min: mins });
    addOwnerQuestion({
        id: ibId(),
        kind: "ownerq",
        tree: t.key,
        text:
            "Станции " + (t.train ? "вагона " : "волны ") + wave + " (" + (t.tag || t.key) + ") зелёные на нынешнем коде, но доклада «ГОТОВО» нет: " +
            "спросили агента " + mins + " мин назад — он молчит. Влить без доклада (окно «Влить…» → «Влить всё равно») или ждать агента?",
        at: Date.now(),
        sid: null,
    });
    saveInbox();
    const ag = agents.get(t.key)
    if (ag)
        push(ag, {
            id: "doneask-" + Date.now(),
            t: "status",
            text: "Позвал владельца: доклада «ГОТОВО» нет " + mins + " мин, станции зелёные.",
        })
}

// Задачи станций — все задачи проекта и сборка ветки.
const stationTask = (id) => id === "build" || Object.hasOwn(TASKS, id);

function redOnCode(t) {
    if (!t || !t.fp)
        return false;
    const last = new Map();
    for (const j of jobList())
        if (j.tree === t.key && stationTask(j.task) && ["ok", "fail"].includes(j.status))
            last.set(j.task + "|" + (j.input || ""), j);
    return [...last.values()].some((j) => j.status === "fail" && (j.fpEnd || j.fpStart) === t.fp);
}

const syncTried = new Map();
let syncRun = false;

const conflictTold = new Map();

export async function autoSyncConflicts() {
    if (DRY || syncRun || !snapNow() || !openEpics().length || drainState())
        return;
    syncRun = true;
    try {
        // Все открытые эпики, а не только открытый на странице: ночью вид стоял на другом эпике, и конфликт Т1 не видел никто.
        const staging = (snapNow().pl && snapNow().pl.staging) || "", eps = new Set(openEpics().filter(e => !epicPaused(e.id)).map(e => e.id));
        for (const t0 of snapNow().trees.filter((x) => eps.has(x.epic))) {
            const sig = staging + "|" + t0.fp;
            const tell = conflictTellAct({ on: autoSyncOn(), t: t0, busy: busyOf(t0.key), told: conflictTold.get(t0.key) === sig });
            if (tell.act === "tell") {
                if (exceptionMode()) continue;
                conflictTold.set(t0.key, sig);
                logEvent("slot.conflict.told", { tree: t0.key, why: tell.why.slice(0, 200) });
                sendWhenFree(t0.key, conflictTellText(t0));
                continue;
            }
            if (!autoSyncOn())
                continue;
            const d = autoSyncAct({ on: autoSyncOn(), t: t0, busy: busyOf(t0.key), tried: syncTried.get(t0.key) === sig, red: redOnCode(t0) });
            if (d.act !== "sync")
                continue;
            syncTried.set(t0.key, sig);
            const x = treeByKey(t0.key);
            if (!x)
                continue;
            const tt = { ...x, ...t0 };
            const r = await syncSlot(tt, { ffOnly: false, why: "авто: конфликт со staging" }).catch((e) => ({ fail: e.message }));
            syncReport(tt, r);
            logEvent("slot.sync.auto", {
                tree: t0.key,
                result: r.ok ? "ok" : r.conflict ? "conflict" : r.skip ? "skip" : "fail",
                detail: String(r.text || r.skip || r.fail || (r.conflict || []).join(", ")).slice(0, 200),
            });
            if (r.skip)
                syncTried.delete(t0.key);
            if (r.ok)
                await rebuildOne(t0.key).catch(() => { });
        }
    }
    finally {
        syncRun = false;
    }
}

export async function syncBeforeRun(t) {
    const key = t.key, slot = treeByKey(key);
    if (!t.behind || DRY || !(autoSyncOn() || stagingSlot(settings,key)) || !autoMergeOn(key) ||
        holdReason(slotDecisionOf(key), t.fp) || !waveFinalOf(t)) return false;
    if (t.conflict == null && syncBeforeChecks({ ...t, conflict: [] }, slot)) {
        // Пробное слияние рассчитывается в фоне. Не запускаем дорогую проверку на старой базе.
        setTimeout(() => autoChain(key, "ожидание проверки совместимости staging").catch(e => console.error(e.message)), 3000).unref();
        return true;
    }
    if (!syncBeforeChecks(t, slot)) return false;
    if (factory("proof") && await independentMerge(t.path,jobList())) return false;
    if (inflight || mergeLive() || busyOf(key) || drainState() || epicPaused(t.epic)) return true;
    inflight = true;
    try {
        const [branch, st] = await Promise.all([git(t.path, ["branch", "--show-current"]), git(t.path, ["status", "--porcelain"])]);
        if (!branch.ok || branch.out !== slot.plannedBranch || !st.ok || st.out || busyOf(key) ||
            !(autoSyncOn() || stagingSlot(settings,key)) || !autoMergeOn(key) || drainState()) return true;
        const r = await syncSlot({ ...slot, ...t }, { ffOnly: false, why: "актуальный staging перед проверками" });
        syncReport(t, r);
        if (r.ok) {
            await rebuildOne(key);
            setTimeout(() => autoChain(key, "проверки после синхронизации staging").catch(e => console.error(e.message)), 1000).unref();
        }
        return true;
    } finally { inflight = false; }
}

// Только перемотка. Git сохраняет непересекающиеся локальные правки, отказ оставляет их в слоте.
export async function syncDependency(t) {
    const key = t.key, slot = treeByKey(key);
    if (DRY || inflight || drainState() || busyOf(key) || mergeLive() || epicPaused(t.epic) || !stagingSlot(settings,key)) return;
    inflight = true;
    try {
        const branch = await git(t.path,["branch","--show-current"]);
        const staged = await git(t.path,["diff","--cached","--quiet"]);
        if (!branch.ok || !staged.ok || !slot?.plannedBranch || branch.out !== slot.plannedBranch ||
            !stagingSlot(settings,key) || drainState() || busyOf(key) || holdReason(slotDecisionOf(key),t.fp)) return;
        const result = await syncSlot(t,{ffOnly:true,why:"готова зависимая волна"});
        syncReport(t,result);
        if (result.ok) {
            await rebuildOne(key);
            setTimeout(() => autoChain(key,"после перемотки зависимости").catch(e => console.error(e.message)),1000).unref();
        }
    } finally { inflight = false; }
}
