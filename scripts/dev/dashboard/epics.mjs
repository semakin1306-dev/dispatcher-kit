import { engineerBusy, exceptionMode } from "./orch-exception.mjs"
// epics.mjs — эпики и слоты на сервере диспетчерской: вкладки эпиков, подготовка папок слотов очередью прогонов (slot-up
// и запреты слота), закрытие эпика командой epic.mjs, перемотка папки оркестратора и слотов на staging и разбор
// конфликтов такой перемотки.
//
// Кто зовёт: boot.mjs по таймерам (provisionMissing, orchFollow, autoSyncSlots), http.mjs (кнопки эпиков, «подтянуть staging»,
// закрытие), runner.mjs (orchFollow после влива), auto-merge.mjs и trains.mjs (syncSlot перед вливом и следующим вагоном).
// Данные: реестр эпиков — через slots.mjs (пишет только activateEpic и setEpicStatus; закрытие — сам epic.mjs, чтобы
// проверки закрытия были одни); sync-marks.json — когда и как слот последний раз подтягивал staging (S.syncMarks).
//
// Инварианты: чужую работу перемотка не трогает — пока агент слота занят или у слота идут прогоны, слот не двигается;
// автоматически — только перемотка вперёд (ff), влив staging в ветку со своими коммитами — по кнопке или автовливу;
// неудачный влив откатывается (merge --abort), и папка остаётся как была.
import { EPIC_CLI, MAIN, PROJECT, WT, isForeignEpic, loadEpics, saveEpics } from "../slots.mjs";
import fs from "node:fs";
import path from "node:path";
import { S } from "./state.mjs";
import { readJson, saveJson } from "./store.mjs";
import { shardApi } from "./shard.mjs";
import { jobList } from "./jobs.mjs";
import { agentCwd, agents, agentSession, operationHold, epicOfSlot, push, sendWhenFree } from "./agents.mjs";
import { DATA, DRY, FINAL, HERE, logEvent, settings, sleep } from "./config.mjs";
import { stagingSlot } from "./settings.mjs";
import { spawn as spawnP } from "./spawner.mjs";
import { git } from "./git.mjs";
import { syncMemo, syncTargets } from "./idle.mjs";
import { late } from "./late.mjs";
import { isSyncing, kick, markSyncing, rebuildOne, snapNow, unmarkSyncing } from "./snapshot.mjs";
import { SAFE_GIT } from "./regress.mjs";
import { applyEpics, epicById, epicOfKey, epicSlots, openEpics, orchKey, setViewEpic, treeByKey, viewEpic } from "./trees.mjs";
import { dependencyRoute, dirtyBlockers, parseSync, syncConflictText, syncDirtyText } from "./sync-rules.mjs";
import { provisionArgs, provisionDue } from "./slot-rules.mjs";
import { epicPaused } from "./epic-pause.mjs";
import { slotDecisionOf } from "./slot-done.mjs";
import { holdReason } from "./auto-merge-rules.mjs";

// Очередь прогонов (runner.mjs) импортирует этот модуль — обратная ссылка поздней привязкой, без цикла импортов.
const { enqueue } = late("runner.mjs", ["enqueue"]);

/** Режим «к перезапуску»: новые прогоны, подготовка и перемотка не начинаются, чтобы сервер можно было остановить. */
export const drainState = () => S.drainMode;

export const setDrain = (v) => {
    S.drainMode = v;
};

export const epicsPublic = (view) =>
    loadEpics().epics.map((e) => ({
        id: e.id,
        title: e.title,
        status: isForeignEpic(e) ? "closed" : e.status,
        active: (view || (viewEpic() && viewEpic().id)) === e.id,
        slots: e.slots.length,
        orchBranch: e.orch.branch,
        // 04.12: пауза — поле реестра; страница рисует ⏸/▶ на вкладке и не обещает работу у эпика на паузе
        paused: !!e.pausedAt,
        pausedAt: e.pausedAt || "",
        pausedBy: e.pausedBy || "",
    }));

/** Сделать эпик активным (вкладка страницы): запись в реестр и смена эпика, который сервер показывает. */
export function activateEpic(id) {
    const reg = loadEpics(), ep = reg.epics.find((e) => e.id === id && e.status !== "closed" && !isForeignEpic(e));
    if (!ep)
        return { code: 404, body: { error: "нет такого открытого эпика" } };
    if (!DRY && reg.active !== ep.id) {
        reg.active = ep.id;
        saveEpics(reg);
        setViewEpic(epicById(ep.id) || viewEpic());
    }
    return { code: 200, body: { ok: true, id: ep.id, view: true } };
}

export const SLOT_UP = process.env.DASH_SLOTUP_SCRIPT || path.join(HERE, "..", "slot-up.mjs");
const SLOT_WS = path.join(HERE, "..", "slot-workspaces.mjs");
// Папки слота нет, пока нет её .git (файла worktree): пустая или недоделанная папка — тоже «нет», подготовку надо повторить.
export const slotMissing = (x) => !fs.existsSync(path.join(WT, x.slot, ".git"));
// Обход спек задачи и разбор фильтра — в spec-list.mjs: тот же слой нужен regress.mjs, а импорт оттуда дал бы цикл.
import { specsMatching } from "./spec-list.mjs";
export { specCache, taskSpecs } from "./spec-list.mjs";

/**
 * Сколько спек задачи подходит под фильтр (-1 — фильтр не разобрать). У задачи без ввода фильтра нет — null.
 * Фильтры задач двух пород: шаблон-регулярка (jest, `--testPathPattern`; имена через `|`) и список подстрок
 * (storefront-vitest-filter и родня: «подстрока спеки, через запятую»). Считаем совпадением и то, и другое: иначе
 * список через запятую («wv-1207,wv-1206») не совпадал ни с одной спекой, прогон отказывался ставиться, станция
 * «Тесты» стояла красной, а кнопка отвечала «нет ни одной спеки» (02.12.2026, Т1).
 */
export function taskSpecMatches(dir, taskId, input, project = PROJECT) {
    const t = project.tasks[taskId];
    if (!t || !t.input)
        return null;
    const raw = String(input || "").trim();
    if (!raw)
        return null;
    try {
        new RegExp(raw);
    }
    catch {
        // фильтр не разобрать и как регулярку: остаётся список подстрок — по нему и считаем
    }
    const hit = specsMatching(dir, taskId, raw, project);
    return hit ? hit.length : -1;
}

/** Задачи, которым нужна сборка: задачи областей со сборкой (`areas.<id>.build`). */
export const NEED_PKGS = new Set(Object.values(PROJECT.areas).filter((a) => a.build).flatMap((a) => a.tasks));
const provLocks = new Map();
const liveProvision = (key) => jobList().find((j) => j.task === "slot-up" && j.tree === key && ["queued", "waiting", "running"].includes(j.status));

/**
 * Подготовка папки слота — прогоном очереди (дорожка prep): slot-up, затем запреты слота (slot-workspaces).
 * Повторный вызов отдаёт уже идущую подготовку: provLocks закрывает гонку двух вызовов до появления прогона в очереди,
 * liveProvision — прогон, который уже стоит в очереди или идёт.
 */
export function enqueueProvision(x) {
    if (x && x.__epic && epicPaused(x.__epic))
        return Promise.reject(new Error("эпик на паузе: подготовка слота не запускается"));
    if (provLocks.has(x.slot))
        return provLocks.get(x.slot);
    const live = liveProvision(x.slot);
    if (live)
        return Promise.resolve(live);
    const p = (async () => {
        const args = [SLOT_UP, ...provisionArgs(x, slotMissing(x))];
        const steps = [{ cmd: process.execPath, args, show: "node scripts/dev/slot-up.mjs " + args.slice(1).join(" "), cwd: MAIN }];
        const epicId = x.__epic || (epicOfSlot(x.slot) || {}).id;
        if (epicId) {
            const wa = [SLOT_WS, "--epic", epicId, "--only", x.slot];
            steps.push({ cmd: process.execPath, args: wa, show: "node scripts/dev/slot-workspaces.mjs " + wa.slice(1).join(" "), cwd: MAIN });
        }
        return enqueue({ treeKey: x.slot, cwd: MAIN, label: "Подготовка слота " + x.tag, taskId: "slot-up", lane: "prep", steps, extra: { provision: true, pipeline: true, by: "подготовка слота" } });
    })().finally(() => provLocks.delete(x.slot));
    provLocks.set(x.slot, p);
    return p;
}

/** Каким слотам открытых эпиков пора готовить папку и почему (решение — slot-rules.mjs provisionDue). */
export function provisionPlan(now = Date.now()) {
    const out = [];
    for (const x of epicSlots()) {
        // 04.12: эпик на паузе — папки не готовятся (это установка пакетов, окна, git-операции — работа эпика)
        if (epicPaused(x.__epic))
            continue;
        const t = snapNow() && snapNow().trees.find((z) => z.key === x.slot);
        const d = provisionDue({
            archived: !!x.archived,
            missing: slotMissing(x),
            merged: !!(t && t.verdict && t.verdict.merged),
            jobs: jobList().filter((j) => j.task === "slot-up" && j.tree === x.slot),
            now,
            drain: drainState(),
        });
        if (d.due)
            out.push({ x, d });
    }
    return out;
}

export async function provisionMissing() {
    if (DRY || !openEpics().length)
        return;
    for (const { x, d } of provisionPlan()) {
        try {
            await enqueueProvision(x);
            console.log("подготовка слота поставлена в очередь:", x.slot, "—", d.why);
            logEvent("slot.provision", { key: x.slot, why: d.why, reuse: !!d.reuse });
        }
        catch (e) {
            console.error("подготовка слота:", e.message);
        }
    }
}

/**
 * Сменить статус эпика из страницы. Единственный открытый эпик не закрывается: страница осталась бы без эпика.
 * Закрытие с проверками веток — closeEpicOp; это — пометка без проверок (вернуть закрытый, скрыть эпик).
 */
export function setEpicStatus(id, status) {
    const reg = loadEpics(), e = reg.epics.find((x) => x.id === id);
    if (!e)
        return { code: 404, body: { error: "нет такого эпика" } };
    if (isForeignEpic(e))
        return { code: 409, body: { error: "эпик другого репозитория — только запись в истории: диспетчерская ведёт один проект" } };
    if (status === "closed" && viewEpic() && viewEpic().id === id && !reg.epics.some((x) => x.id !== id && x.status !== "closed"))
        return { code: 409, body: { error: "это единственный открытый эпик" } };
    e.status = status;
    if (status === "closed" && reg.active === id)
        reg.active = (reg.epics.find((x) => x.status !== "closed") || e).id;
    if (DRY)
        return { code: 403, body: { error: "сухой режим: реестр не меняю" } };
    saveEpics(reg);
    applyEpics();
    kick();
    return { code: 200, body: { ok: true } };
}

/**
 * Закрыть эпик командой epic.mjs close: проверки закрытия (невлитые ветки, несохранённые файлы) живут в одном месте.
 * Отказ команды → 409 со списком причин из её вывода (строки «  - …»).
 */
export function closeEpicOp(id, { force = false } = {}) {
    const e = (loadEpics().epics || []).find((x) => x.id === id);
    if (!e)
        return Promise.resolve({ code: 404, body: { error: "нет такого эпика" } });
    if (e.status === "closed")
        return Promise.resolve({ code: 409, body: { error: "эпик уже закрыт" } });
    if (DRY)
        return Promise.resolve({ code: 403, body: { error: "сухой режим: реестр не меняю" } });
    return new Promise((resolve) => {
        let out = "";
        const c = spawnP(process.execPath, [EPIC_CLI, "close", id, ...(force ? ["--force"] : [])], { windowsHide: true, env: { ...process.env, DASH_DATA: DATA } });
        c.stdout.on("data", (d) => {
            out += d;
        });
        c.stderr.on("data", (d) => {
            out += d;
        });
        c.on("error", (er) => resolve({ code: 500, body: { error: er.message } }));
        c.on("close", (code) => {
            logEvent("epic.close", { epic: id, code, force });
            if (code === 0) {
                applyEpics();
                kick();
                return resolve({ code: 200, body: { ok: true, out: out.trim(), message: "эпик " + id + " закрыт" } });
            }
            const problems = out.split("\n").filter((l) => /^\s+- /.test(l)).map((l) => l.replace(/^\s+- /, "").trim());
            resolve({
                code: 409,
                body: {
                    error: problems.length
                        ? "эпик нельзя закрыть: " + problems.join("; ")
                        : "epic.mjs close: код " + code + " — " + out.trim().slice(-400),
                    problems,
                    out: out.trim(),
                },
            });
        });
    });
}

/** Подтянуть папки оркестраторов всех открытых эпиков до staging (после влива и при запуске). */
export async function orchFollow(why) {
    if (DRY)
        return;
    for (const e of openEpics()) {
        if (epicPaused(e.id))
            continue; // 04.12: папка эпика на паузе не подтягивается — это git-операция его ветки
        await orchFollowOne(orchKey(e.id), why).catch((er) => console.error("папка оркестратора", e.id, er.message));
    }
}

/**
 * Подтянуть папку эпика (оркестратора) до staging → { ok, how: "ff"|"merge"|"", behind, text }. Сначала перемотка вперёд;
 * ветка эпика разошлась со staging (свои коммиты оркестратора) — слияние, но только если пробное слияние (merge-tree) без
 * конфликтов: в папке незакоммиченные планы оркестратора, и посреди конфликта их не вернуть. Свои правки в файлах, которые
 * трогает слияние, git отказывает до начала — папка не меняется. Хуки и rerere выключены (SAFE_GIT).
 */
export async function followStaging(cwd) {
    const st = await git(cwd, ["rev-list", "--left-right", "--count", "staging...HEAD"]);
    const [behind, ahead] = String(st.out || "0 0").trim().split(/\s+/).map(Number);
    if (!behind)
        return { ok: true, how: "", behind: 0, text: "уже на staging" };
    const ff = await git(cwd, ["merge", "--ff-only", "staging"], 120000);
    if (ff.ok)
        return { ok: true, how: "ff", behind, text: "перемотка: +" + behind };
    const why = (r) => (r.err || r.out || "").split("\n").filter(Boolean).slice(-2).join(" ");
    if (!ahead)
        return { ok: false, how: "", behind, text: why(ff) || "перемотка невозможна" };
    const probe = await git(cwd, ["merge-tree", "--write-tree", "--name-only", "HEAD", "staging"], 120000, true);
    if (!probe.ok) {
        const files = String(probe.out || "").split(/\r?\n/).slice(1).map((x) => x.trim()).filter(Boolean).slice(0, 8);
        return { ok: false, how: "", behind, text: "ветка эпика разошлась со staging (" + ahead + " своих коммитов), слияние даст конфликт" + (files.length ? ": " + files.join(", ") : "") };
    }
    const m = await git(cwd, [...SAFE_GIT, "merge", "--no-ff", "--no-edit", "-m", "merge: staging в папку эпика (диспетчерская)", "staging"], 180000);
    if (!m.ok) {
        await git(cwd, [...SAFE_GIT, "merge", "--abort"], 60000, true);
        return { ok: false, how: "", behind, text: "слияние staging не прошло: " + (why(m) || "см. git status") };
    }
    return { ok: true, how: "merge", behind, text: "слияние staging: +" + behind + " (своих коммитов эпика " + ahead + ")" };
}

/**
 * Папка оркестратора держится на коде staging (followStaging: перемотка, при разошедшейся ветке — слияние без конфликта).
 * Не вышло — строка в его чат с причиной.
 */
export async function orchFollowOne(okey, why) {
    const cwd = agentCwd(okey);
    if (!cwd)
        return;
    const r = await followStaging(cwd);
    if (!r.behind)
        return;
    const a = agents.get(okey);
    if (!r.ok) {
        if (a)
            push(a, { id: "of-" + a.rev, t: "status", text: "Папка эпика не подтянута до staging (" + why + "): " + r.text, bad: true });
        logEvent("orch.follow.fail", { key: okey, why: r.text.slice(0, 200) });
        return;
    }
    if (a)
        push(a, { id: "of-" + a.rev, t: "status", text: "Папка эпика подтянута до staging (" + why + "): " + r.text + ". Твои незакоммиченные планы на месте." });
    kick();
}

// Последний итог автоперемотки по слоту: одинаковый итог таймера не пишется в журнал каждый проход.
const syncLogged = new Map();
export const SYNC_MARKS_FILE = path.join(DATA, "sync-marks.json");

export function loadSyncMarks() {
    const v = readJson(SYNC_MARKS_FILE, {});
    S.syncMarks = v && typeof v === "object" ? v : {};
}

export const syncMarkOf = (key) => (S.syncMarks || {})[key] || null;

// Отметка «слот подтянул staging» (как: перемотка или влив) — только при настоящем сдвиге, «уже на staging» не в счёт.
function markSynced(key, r) {
    if (!r || !r.ok || /^уже/.test(r.text || ""))
        return;
    S.syncMarks = { ...(S.syncMarks || {}), [key]: { at: Date.now(), how: /влит/.test(r.text || "") ? "merge" : "ff" } };
    if (!DRY)
        saveJson(SYNC_MARKS_FILE, S.syncMarks, 1);
}

// Перед автоматической синхронизацией закрепляем обе ревизии со снимка.
export async function syncPin(t, staging = snapNow()?.pl?.staging) {
    if (!t.last?.sha || !staging || !t.branch) return;
    const refs = await git(t.path, ["rev-parse", "HEAD", "refs/heads/staging"]);
    if (!refs.ok) return;
    const [source, base] = refs.out.split("\n");
    if (!source.startsWith(t.last.sha) || !base?.startsWith(staging)) return;
    return { source, base, branch:t.branch };
}

/**
 * Подтянуть staging в слот. opts: { ffOnly — только перемотка вперёд, why — кто просит (в журнал) }.
 * → { ok, text } | { skip } | { conflict: [файлы] } | { fail, dirty? }.
 */
export async function syncSlot(t, opts) {
    const r = await syncSlotNow(t, opts);
    markSynced(t.key, r);
    const result = r.ok ? "ok" : r.skip ? "skip" : r.conflict ? "conflict" : "fail",
        detail = String(r.text || r.skip || r.fail || (r.conflict ? r.conflict.length + " файл(ов)" : "")).slice(
            0,
            200,
        ),
        sig = result + "|" + detail;
    if (opts.why !== "авто" || syncLogged.get(t.key) !== sig) {
        syncLogged.set(t.key, sig);
        logEvent("slot.sync", { key: t.key, result, why: opts.why || "", detail });
    }
    return r;
}

// Отметка «идёт перемотка» на время git-команд: снимок слота не пересчитывается по полуизменённой папке, автопоезд
// и сброс ветки слота в это время не начинают (snapshot.mjs isSyncing).
export async function syncSlotNow(t, opts) {
    if (engineerBusy(t.key)) return {skip:"Слот занят оркестратором"};
    if (opts.automatic && isSyncing(t.key)) return {skip:"Слот уже синхронизируется",retry:true};
    markSyncing(t.key);
    try {
        return await syncSlotRaw(t, opts);
    }
    finally {
        unmarkSyncing(t.key);
    }
}

// Порядок проверок: занятый агент и идущие прогоны — первыми, они пишут в ту же папку; дальше без своих коммитов —
// перемотка, со своими — влив (если не ffOnly). Неудачный влив откатывается сразу: агент получает чистую папку и
// сообщение с файлами конфликта (syncReport), а не полувлитое дерево.
async function syncSlotRaw(t, { ffOnly, why, automatic, pin, allowed }) {
    // 04.12: эпик на паузе — ветка слота не двигается (ни перемотка, ни влив staging). Один шов на все пути:
    // кнопка, авто-перемотка, автовлив, выдача вагона.
    if (epicPaused(epicOfKey(t.key)))
        return { skip: "эпик на паузе — ветка не двигается" };
    const a = agents.get(t.key);
    if (a && !a.dead && (a.busy || a.pending.size))
        return { skip: "агент слота сейчас работает — подтяну, когда закончит" };
    if (jobList().some((j) => j.tree === t.key && !FINAL.includes(j.status)))
        return { skip: "у слота идут прогоны" };
    const [ah, bh] = await Promise.all([git(t.path, ["rev-list", "--count", "staging..HEAD"]), git(t.path, ["rev-list", "--count", "HEAD..staging"])]);
    const ahead = Number(ah.out || 0), behind = Number(bh.out || 0);
    if (!ah.ok || !bh.ok || !Number.isInteger(behind) || !Number.isInteger(ahead))
        return {fail:"Не удалось проверить расхождение со staging",retry:true};
    if (!behind)
        return { ok: true, text: "уже на staging" };
    // Снимок мог устареть во время ожидания. При автоматическом переносе
    // проверяем файлы на диске и используем ровно рассмотренный коммит.
    let target="staging";
    if (automatic || ffOnly) {
        const [branch,status,refs] = await Promise.all([
            git(t.path,["branch","--show-current"]),
            git(t.path,["status","--porcelain","--untracked-files=all","--ignore-submodules=none"]),
            git(t.path,["rev-parse","HEAD","refs/heads/staging"]),
        ]);
        const [source,base]=refs.out.split("\n");
        const agent=agents.get(t.key);
        if (!branch.ok || !t.plannedBranch || t.plannedBranch!==branch.out ||
            t.readOnly || t.archived || !status.ok || status.out || !refs.ok || !/^[a-f0-9]{40,64}$/.test(base) ||
            pin && (source!==pin.source || base!==pin.base || branch.out!==pin.branch) ||
            drainState() || epicPaused(epicOfKey(t.key)) || engineerBusy(t.key) ||
            automatic && (settings.autoTrainOff?.[t.key] || agentSession(t.key)?.pausedTurn || operationHold(t.key) ||
                holdReason(slotDecisionOf(t.key),t.fp)) ||
            agent && !agent.dead && (agent.busy || agent.pending?.size) ||
            jobList().some(j=>j.tree===t.key && !FINAL.includes(j.status)) || allowed && !allowed())
            return {skip:"Условия синхронизации изменились, проверьте ветку и чистоту папки",retry:true};
        target=base;
    }
    if (!ahead) {
        const ff = await git(t.path, ["merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "-q", target], 120000);
        return ff.ok ? { ok: true, text: "перемотано на staging (+" + behind + ")" } : { fail: "перемотка не прошла: " + (ff.err || ff.out).split("\n").slice(-2).join(" ") };
    }
    if (ffOnly)
        return { skip: "у ветки свои коммиты — нужна команда оркестратора или кнопка владельца" };
    const m = await git(t.path, ["merge", "--no-edit", ...(automatic ? ["--no-autostash","--no-overwrite-ignore"] : []), "-q", target], 180000);
    if (m.ok)
        return { ok: true, text: "staging влит в ветку волны (+" + behind + ")" };
    const conf = (await git(t.path, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
    await git(t.path, ["merge", "--abort"]);
    const dirty = conf.length ? [] : dirtyBlockers(m.err || m.out);
    if (dirty.length)
        return { fail: "в слоте незакоммиченные правки в файлах, которые правит и staging: " + dirty.slice(0, 4).join(", ") + (dirty.length > 4 ? " …" : "") + " — влив не начат", dirty };
    return conf.length
        ? { conflict: conf }
        : {
              fail:
                  "влив staging не прошёл, конфликтных файлов нет: " +
                  String(m.err || m.out || "")
                      .split("\n")
                      .filter(Boolean)
                      .slice(-2)
                      .join(" ")
                      .slice(0, 200) +
                  " — влив откатан",
          };
}

export { parseSync };
// Слоты, которым отправлена просьба разрешить конфликт со staging: страница показывает, что ждём агента.
const syncAsks = new Map();
export const syncAskOf = (key) => syncAsks.get(key) || null;

/** Итог перемотки → агенту слота: конфликт или незакоммиченные правки в общих со staging файлах — сообщение, когда освободится. */
export function syncReport(t, r) {
    if (r && r.ok)
        syncAsks.delete(t.key);
    if (r && ((r.dirty && r.dirty.length) || (r.conflict && r.conflict.length)))
        syncAsks.set(t.key, { at: Date.now(), files: (r.conflict || r.dirty).slice(0, 8), kind: r.conflict ? "conflict" : "dirty" });
    if (r.dirty && r.dirty.length)
        return sendWhenFree(t.key, syncDirtyText(t.branch, r.dirty));
    if (!r.conflict || !r.conflict.length || exceptionMode())
        return;
    sendWhenFree(t.key, syncConflictText(t.branch, r.conflict));
}

// syncDone — что уже пробовали на этом sha staging (не повторять до нового staging или срока, idle.mjs syncTargets);
// syncRun — идущий проход: таймер не запускает второй поверх первого.
const syncDone = new Map();
let syncRun = null;

/**
 * Автоперемотка слотов, дождавшихся зависимости, только вперёд (ffOnly). Слоты идут по одному с паузой:
 * каждая перемотка двигает файлы, на которые смотрят снимок и агенты. Эпик сменился или включён режим «к перезапуску» —
 * проход останавливается на следующем слоте.
 */
export function autoSyncSlots() {
    if (DRY || syncRun || !snapNow() || !openEpics().length || S.drainMode)
        return syncRun || Promise.resolve();
    const staging = (snapNow().pl && snapNow().pl.staging) || "";
    const busy = new Set(snapNow().trees.filter((t) => {
        const a = agents.get(t.key);
        return (a && !a.dead && (a.busy || a.pending.size)) || jobList().some((j) => j.tree === t.key && !FINAL.includes(j.status));
    }).map((t) => t.key));
    // Все открытые эпики: ночью страница стояла на одном эпике, и ветки другого не подтягивались вовсе.
    // 04.12: слоты эпика на паузе не перематываются: это git-правка его ветки, а пауза — полный запрет операций эпика
    const eps = openEpics().filter((e) => !epicPaused(e.id)).map((e) => e.id), list = syncTargets({ trees: snapNow().trees, epic: eps, staging, done: syncDone, busy });
    if (!list.length)
        return Promise.resolve();
    S.autoSyncAt = Date.now();
    syncRun = (async () => {
        for (const t0 of list) {
            const t = treeByKey(t0.key);
            const allowed=()=>!!t && (settings.autoTrain || stagingSlot(settings,t.key)) && !settings.autoTrainOff?.[t.key] &&
                openEpics().some(e=>e.id===t.epic) && !S.drainMode && snapNow()?.pl?.staging===staging &&
                dependencyRoute(snapNow()?.trees.find(x=>x.key===t.key),treeByKey(t.key))==="ff";
            if (!allowed()) continue;
            const pin = await syncPin(t0, staging);
            if (!pin) continue;
            const r = await syncSlot({...t,...t0}, { ffOnly: true, automatic:true, pin, allowed, why: "авто" }).catch((e) => ({ fail: e.message }));
            const memo = !r.retry && syncMemo(r);
            if (memo)
                syncDone.set(t.key, { sha: staging, result: memo, at: Date.now() });
            if (r.ok && r.text !== "уже на staging")
                console.log("слот перемотан на staging:", t.tag, r.text);
            if (r.ok)
                await rebuildOne(t.key).catch(() => { });
            await sleep(1000);
        }
    })().catch((e) => console.error("автоперемотка слотов:", e.message)).finally(() => {
        syncRun = null;
    });
    return syncRun;
}
