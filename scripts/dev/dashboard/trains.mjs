import { budget as tokenBudget } from "./service-usage.mjs";
import { dependencyCycle, issueBarrier } from "./completion.mjs";
import { factory } from "../factory.mjs";
import { checkProofPlan } from "./evidence.mjs";
import { expandScope, saveScope } from "./plan-scope.mjs";
import { scenarioSource } from "./accept-scenario.mjs";
import { readFileSync } from "node:fs";
import { PROJECT } from "../slots.mjs";
import { waveChecks } from "./wave-manifest.mjs";
// trains.mjs — слоты-поезда на сервере диспетчерской: состояние поездов (файл trains.json, владелец поля S.trains — этот
// модуль), очередь вагонов дерева по git для снимка (applyTrain), выдача следующего вагона агенту той же сессии после
// влива и подпись влива с номерами вагонов. Правила — train-rules.mjs.
import path from "node:path";
import { readJson, saveJson } from "./store.mjs";
import { S } from "./state.mjs";
import { DATA, DRY, logEvent, settings } from "./config.mjs";
import { agents, agentSession, ensureAgent, deliver, freshAgent, genSlotPrompt, sendWhenFree } from "./agents.mjs";
import { drainState, syncSlot } from "./epics.mjs";
import { git, stagingTreeSha } from "./git.mjs";
import { snapNow } from "./snapshot.mjs";
import { PRESETS, trainWaveOf, setTrainPresets, treeByKey } from "./trees.mjs";
import { pauseRefusalFor } from "./epic-pause.mjs";
import { slotDoneOf, waveFinalOf } from "./slot-done.mjs";
import { jobList } from "./jobs.mjs";
import { late } from "./late.mjs";
import { MERGE_LOG_FORMAT, WAVE_LOG_FORMAT, missingDependencies, parseWaveLog, queueState, stagedMarks, trainMergeMessage, wagonOfTree } from "./train-rules.mjs";

const { wagonPlanFile } = late("stations.mjs", ["wagonPlanFile"]);
export const TRAINS_FILE = path.join(DATA, "trains.json");

/**
 * Новый вагон — новая сессия агента поезда. Иначе к четвёртому вагону контекст несёт все прошлые вагоны, и каждый
 * ход перечитывает их целиком (замер по журналу: 3–6 млн токенов на ход у поездов, 70 % всего расхода).
 * Выключить — `DASH_TRAIN_FRESH=0` или `settings.trainFreshSession: false`.
 */
export const trainFreshSessionOn = () =>
    process.env.DASH_TRAIN_FRESH === "1" ? true : process.env.DASH_TRAIN_FRESH === "0" ? false : settings.trainFreshSession !== false;

export function normTrainRec(v) {
    const r = v && typeof v === "object" ? v : {}, out = {};
    if (r.issued) {
        out.issued = String(r.issued);
        if (r.issuedAt)
            out.issuedAt = r.issuedAt;
    }
    if (r.times && typeof r.times === "object")
        out.times = r.times;
    if (r.landed && typeof r.landed === "object")
        out.landed = r.landed;
    return out;
}

export function loadTrains() {
    const raw = readJson(TRAINS_FILE, {}) || {}, norm = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, normTrainRec(v)]));
    S.trains = norm;
    if (!DRY && JSON.stringify(raw) !== JSON.stringify(norm))
        saveJson(TRAINS_FILE, S.trains, 1);
}

const save = () => saveJson(TRAINS_FILE, S.trains, 1);
const rec = (key) => (S.trains || {})[key] || {};
export const trainOf = (key) => ({ ...rec(key) });
export const trainsAll = () => ({ ...(S.trains || {}) });

function patch(key, p) {
    if (!S.trains)
        S.trains = {};
    S.trains[key] = { ...(S.trains[key] || {}), ...p };
    save();
    return S.trains[key];
}

function patchTimes(key, wave, p) {
    const r = rec(key), times = { ...(r.times || {}) };
    times[wave] = { ...(times[wave] || {}), ...p };
    return patch(key, { times });
}

export function markIssued(key, wave, at = Date.now()) {
    if (rec(key).issued === wave)
        return;
    patch(key, { issued: wave, issuedAt: at });
    patchTimes(key, wave, { issuedAt: at });
    logEvent("train.wagon", { tree: key, wave });
}

export function markLanded(key, wave, sha, at = Date.now()) {
    const landed = { ...(rec(key).landed || {}), [wave]: { sha, at } };
    patch(key, { landed });
    logEvent("train.wagon.landed", { tree: key, wave, sha });
}

const landedAll = () => Object.values(S.trains || {}).reduce((m, r) => Object.assign(m, r.landed || {}), {});
let stagedCache = { tree: "", set: new Set(), marks: new Map(), at: 0 };

export async function stagedInfo(cwd) {
    const tree = stagingTreeSha();
    if (stagedCache.tree && stagedCache.tree === tree && Date.now() - stagedCache.at < 10 * 60e3)
        return stagedCache;
    const [r, m] = await Promise.all([git(cwd, ["log", "staging", "-E", "--grep=^Wave: WV-", "-400", "--format=" + WAVE_LOG_FORMAT], 60000, true),
        git(cwd, ["log", "staging", "--merges", "--grep=поезд", "-200", "--format=" + MERGE_LOG_FORMAT], 60000, true)]);
    const marks = stagedMarks(parseWaveLog(r.out), m.out), v = { tree, set: new Set(marks.keys()), marks, at: Date.now() };
    if (r.ok && m.ok)
        stagedCache = v;
    return v;
}

const timesOf = (r, w, x, mk) => ({
    issuedAt: ((r.times || {})[w] || {}).issuedAt || 0,
    firstCommitAt: x.firstAt || (mk && mk.firstAt) || 0,
    doneAt: ((r.times || {})[w] || {}).doneAt || 0,
    doneSha: ((r.times || {})[w] || {}).doneSha || "",
    mergedAt: x.state === "staging" && mk ? mk.mergedAt || 0 : 0,
    mergeSha: x.state === "staging" && mk ? mk.mergeSha || "" : "",
});

export async function applyTrain(t) {
    if (!t || !t.train || !t.exists)
        return t;
    const [own, st] = await Promise.all([
        git(t.path, ["log", "--no-merges", "staging..HEAD", "--format=" + WAVE_LOG_FORMAT], 60000, true).then((r) => parseWaveLog(r.out, { bySubject: true })),
        stagedInfo(t.path)
    ]);
    const landed = landedAll(), staged = new Set([...st.set, ...Object.keys(landed)]);
    const markOf = (w) => st.marks.get(w) || (landed[w] ? { firstAt: 0, lastAt: 0, mergedAt: landed[w].at, mergeSha: landed[w].sha } : undefined);
    const qs = queueState({ wagons: t.wagons || [], own, staged, depOk: (d) => staged.has(d.split("@")[0]) });
    const head = qs.list.find((x) => x.wave === qs.head);
    if (head && head.commits > 0 && rec(t.key).issued !== head.wave)
        markIssued(t.key, head.wave, head.firstAt || Date.now());
    const r0 = rec(t.key), wave = wagonOfTree(qs, r0.issued || "");
    if (head && wave === head.wave && head.commits > 0 && !((r0.times || {})[wave] || {}).doneAt && waveFinalOf(t)) {
        const sd = slotDoneOf(t.key);
        patchTimes(t.key, wave, { doneAt: (sd && sd.fp === t.fp && sd.at) || Date.now(), doneSha: (t.last && t.last.sha) || "" });
    }
    // Реестр вагонов (тесты, зависимости) снимается до замены t.wagons видом очереди: в виде очереди полей реестра нет, и
    // тесты вагона, взятые после замены, всегда выходили пустыми — станция «Тесты» решала, что у вагона своих тестов нет.
    const regList = t.wagons || [], r = rec(t.key), reg = (w) => regList.find((z) => z.wave === w) || {};
    Object.assign(t, { wagons: qs.list.map((x) => ({ ...x, after: reg(x.wave).after || [], times: timesOf(r, x.wave, x, markOf(x.wave)) })),
        wagon: wave, wave: wave ? wave.toLowerCase() : "", head: qs.head, current: qs.current, issued: r.issued || "" });
    // После позднего добавления зависимости вагон уже мог получить код на старой базе.
    // Дождаться влива недостаточно — контракт должен появиться и в рабочей ветке.
    delete t.missingWaves;
    delete t.dependencyUnknown;
    const refs = (reg(wave).after || []).filter(d=>d.includes("@")).map(d=>d.split("@")[0]);
    if (refs.length && wave===r.issued && head?.state==="work" && head.wave===wave && t.behind>0) {
        const log = await git(t.path,["log","HEAD..staging","--format="+WAVE_LOG_FORMAT],20000,true);
        const missing = log.ok ? missingDependencies(refs,log.out) : refs;
        if (!log.ok) t.dependencyUnknown=true;
        if (missing.length) t.missingWaves=missing;
    }
    if (!issuing.has(t.key)) setTrainPresets(t.key, reg(wave).presets || [], wave);
    return t;
}

export function nextWagonText({ tag, prev = "", wave, title = "", plan = "", presets = [] }) {
    return [
        "[Диспетчерская, поезд " +
            tag +
            "] " +
            (prev ? "Вагон " + prev + " влит в staging, ветка поезда подтянула staging. " : "") +
            "Следующий вагон очереди — " +
            wave +
            (title ? " «" + title + "»" : "") +
            ".",
        plan
            ? "План вагона: " +
              plan +
              " — прочитай его целиком и работай по станциям плана так же, как с прошлым вагоном (разведка, красный тест при изменении поведения, код, проверка по плану, доклад)."
            : "Плана вагона в папке оркестратора не нашлось — спроси оркестратора, прежде чем писать код.",
        "Код прошлых вагонов уже в staging — его не переделывай. Коммиты этого вагона — тема «тип(область): " +
            wave +
            " — суть» и строка «Wave: " +
            wave +
            "» в последнем абзаце (навык slot-commit)." +
            (presets.length
                ? " Тесты вагона: " +
                  presets.map((p) => p.task + (p.input ? " " + p.input : "")).join(", ") +
                  " — их запустит диспетчерская."
                : ""),
    ].join("\n\n");
}

const { slotStarting } = late("relay.mjs", ["slotStarting"]);
const issuing = new Set();
export const wagonStarting = key => issuing.has(key);

// Номер нужен до старта для промпта, модели и хуков. Выданным вагон становится только после передачи.
export async function dispatchWagon(key, wave, presets, by, send) {
    const prior = trainWaveOf(key), previous = PRESETS[key] || [];
    if (rec(key).issued === wave) return { ok:false, why:"вагон уже выдан" };
    setTrainPresets(key, presets, wave);
    try {
        await send();
    } catch (e) {
        setTrainPresets(key, previous, prior);
        const why = String(e.message || e).slice(0, 180);
        logEvent("train.issue.held", { tree:key, wave, by, why });
        return {ok:false,why};
    }
    markIssued(key, wave);
    logEvent("train.issue", {tree:key, wave, by});
    return {ok:true, why:"вагон " + wave + " передан агенту поезда"};
}
const noPlanTold = new Set();

export async function issueWagon(t, wave, { by = "автопоезд" } = {}) {
    if (!t || !t.train || !wave)
        return { ok: false, why: "не поезд или нет вагона" };
    // 04.12: эпик на паузе — вагон не выдаётся ни автопоезду, ни кнопке: выдача вагона и есть запуск работы
    const paused = pauseRefusalFor(t.key, "выдача вагона " + wave);
    if (paused) {
        logEvent("train.issue.held", { tree: t.key, wave, by, why: paused });
        return { ok: false, why: paused };
    }
    if (drainState()) return {ok:false, why:"диспетчерская готовится к перезапуску"};
    if (t.head && t.head !== wave) return {ok:false, why:"очередь изменилась, первый вагон " + t.head};
    const cycle=dependencyCycle({...t,wagon:wave},snapNow()?.trees);
    if (cycle.length) return {ok:false,why:"Цикл зависимостей "+cycle.join(" → ")};
    const wait=t.wagons?.find(w=>w.wave===wave && w.state==="wait")?.waitFor;
    if (wait?.length) return {ok:false,why:"Сначала нужны "+wait.join(", ")};
    if (tokenBudget && t.epic && !DRY) {
        const policy=tokenBudget.config(t.epic);
        const why=issueBarrier(tokenBudget.status(t.epic,wave),policy.turn);
        if (why) return {ok:false,why};
    }
    if (rec(t.key).issued === wave) return {ok:false, why:"вагон уже выдан"};
    if (issuing.has(t.key) || slotStarting(t.key))
        return { ok: false, why: "вагон уже выдаётся" };
    issuing.add(t.key);
    try {
        const a = agents.get(t.key);
        if (a && !a.dead && ((a.busy && !a.pinging) || (a.pending && a.pending.size)))
            return { ok: false, why: "агент поезда сейчас отвечает — вагон выдам после его хода" };
        const live = (jobList() || []).filter((j) => j.tree === t.key && ["running", "queued", "waiting"].includes(j.status));
        if (live.length) {
            const why = "по поезду идут прогоны (" + live.map((j) => j.task).join(", ") + ") — вагон " + wave + " выйдет после их итога";
            logEvent("train.issue.held", { tree: t.key, wave, by, why });
            return { ok: false, why };
        }
        if (t.ahead > 0 || (t.dirtyTracked || 0) + (t.dirtyUntracked || 0) > 0)
            return { ok: false, why: "в ветке поезда невлитый код — следующий вагон после влива в staging" };
        const x = treeByKey(t.key), w = (t.wagons || []).find((z) => z.wave === wave) || {}, prev = rec(t.key).issued || "";
        if (t.behind > 0 && x && !DRY) {
            const s = await syncSlot(x, { ffOnly: true, why: "поезд: следующий вагон" }).catch((e) => ({ fail: e.message }));
            if (!s.ok)
                return { ok: false, why: "ветка поезда не подтянула staging: " + (s.skip || s.fail || "конфликт") };
        }
        // План вагона — до выдачи: без него агент начнёт код по памяти, а автосохранение могло не дойти (BL-0094).
        let plan = "";
        try {
            plan = (wagonPlanFile(t, wave) || "").replace(/\\/g, "/");
        }
        catch { }
        if (!plan && !DRY) {
            const nk = t.key + "|" + wave;
            if (!noPlanTold.has(nk)) {
                noPlanTold.add(nk);
                logEvent("train.issue.noplan", { tree: t.key, wave, by });
                const msg = "[Диспетчерская, поезд " + t.tag + "] Плана вагона " + wave + " в папке оркестратора не нашлось — вагон не выдаю. " +
                    "Проверьте, что план записан и сохранён, потом выдайте вагон снова.";
                sendWhenFree(t.key, msg);
            }
            return { ok: false, why: "план вагона " + wave + " не найден — вагон не выдан" };
        }
        const reg = ((x && x.wagons) || []).find((z) => z.wave === wave) || {};
        let presets = reg.presets || [], scenario = "";
        if (plan && !DRY) {
            try {
                const source = readFileSync(plan, "utf8");
                presets = waveChecks(source, wave, PROJECT.tasks, presets, x?.trainArea, reg.after);
                if (factory("proof")) checkProofPlan(source,wave,presets);
                if (PROJECT.accept?.specGlob) scenario = scenarioSource(source, wave);
                saveScope(plan, source, expandScope(source, wave, PROJECT, x?.trainArea), wave);
            } catch (e) { return { ok:false, why: "План " + wave + " — " + e.message.slice(0, 180) }; }
        }
        return await dispatchWagon(t.key, wave, presets, by, async () => {
            if (DRY) return;
            const resume = agentSession(t.key) && !trainFreshSessionOn();
            const intro = nextWagonText({ tag: t.tag, prev, wave, title: w.title || reg.title || "", plan, presets });
            const task = resume ? "" : genSlotPrompt(t.key, { standalone: false });
            if (!resume && !task) throw Error("Нет стартового промпта вагона");
            const b = resume ? await ensureAgent(t.key) : await freshAgent(t.key, "", { why: "поезд " + t.tag + ": новый вагон " + wave });
            if (!b) throw Error("Агент поезда ещё не готов");
            await b.rt?.sessionReady?.();
            const current = snapNow()?.trees.find(row => row.key === t.key);
            if (!current || current.head !== wave || current.ahead > 0 || current.dirtyTracked || current.dirtyUntracked ||
                !treeByKey(t.key)?.wagons?.some(row => row.wave === wave) || trainWaveOf(t.key) !== wave)
                throw Error("Очередь или код поезда изменились во время запуска");
            if (drainState() || b.dead || b.stopping || b.busy || b.pending?.size || agents.get(t.key) !== b)
                throw Error("Агент поезда занят или остановлен");
            const extra = resume ? (scenario ? "\nСверь и включи в спеку приёмки до ревью.\n" + scenario : "") : "\n\n" + task;
            deliver(b, intro + extra, resume ? "msg" : "fresh", { reason:"wagon" });
        });
    }
    finally {
        issuing.delete(t.key);
    }
}

export function trainMergeNote(key, branch) {
    const t = treeByKey(key);
    if (!t || !t.train)
        return null;
    const snap = ((snapNow() || {}).trees || []).find((x) => x.key === key), ws = (snap && snap.wagons) || [];
    const waves = ws.filter((w) => w.commits > 0).map((w) => w.wave), list = waves.length ? waves : snap && snap.wagon ? [snap.wagon] : [];
    if (!list.length)
        return null;
    const n = Math.max(0, ws.findIndex((w) => w.wave === list[0])) + 1;
    return trainMergeMessage(branch, t.tag, n, list);
}
