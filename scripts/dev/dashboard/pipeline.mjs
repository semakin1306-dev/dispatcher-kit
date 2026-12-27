import { mergeCandidate, withMergeCandidate } from "./peer-merge.mjs";
import { runCompatibility } from "./merge-checks.mjs";
import { ensurePackages } from "./build-packages.mjs";
import { fullRunGate, releaseRisk, riskLabel } from "./change-risk.mjs";
import { factory } from "../factory.mjs";
import { attest } from "./evidence.mjs";
import { liveId, changedFiles as auditChanges, privateFile } from "./audit-tree.mjs";
import { reviewScope } from "./review-scope.mjs";
import { reviewDocs } from "./review-docs.mjs";
// pipeline.mjs — конвейер веток: влив слота в staging (ядро) и, под модулем release, влив staging → main с выкатом
// стенда и прода командами из конфига проекта. Здесь же поезд staging → стенд → прод и порядок вливов.
//
// Кто зовёт: http.mjs (кнопки «Влить в staging», «Выкат», карточки порядка), autochain.mjs и auto-merge.mjs (автовлив),
// stations.mjs (зависимости волн, станции), snapshot.mjs (подсказки порядка). Сами действия — задачи раннера (runner.mjs
// enqueue): здесь только проверки перед действием (preflight) и рецепт шагов (recipe).
//
// Состояние: S.train — проверочный поезд влива (data/train.json), S.orderDismissed — пары веток, которые человек отметил
// «не связаны» (data/order-dismissed.json). Порядок «ветка после ветки» пишется в реестр эпиков (slot.after).
//
// Инварианты:
// - в staging попадает только ветка волны (не staging/main/HEAD), через merge --no-ff; упавший влив откатывается
//   git merge --abort, чтобы основная папка не осталась посреди слияния;
// - main — всегда предок staging: выкат вливает staging в main и пушит, только если деревья main и staging совпали;
// - пуш main переживает обрыв связи: повторы, затем сверка ls-remote — пуш, который дошёл без ответа, не считается провалом;
// - выкат стенда и прода есть только при модуле release; влив в staging — ядро и есть всегда.
import { MAIN, PROJECT, REMOTE, UP_MAIN, UP_STAGING, WT, fwd, loadEpics, saveEpics } from "../slots.mjs";
import { execFile, spawn } from "./spawner.mjs";
import fs from "node:fs";
import { readJson, saveJson } from "./store.mjs";
import path from "node:path";
import { S } from "./state.mjs";
import { shardApi } from "./shard.mjs";
import { snapNow } from "./snapshot.mjs";
import { jobList } from "./jobs.mjs";
import { accAll, accKey, accWaves } from "./accept.mjs";
import { epicOfSlot, slotOf } from "./agents.mjs";
import { DATA, MAIN_WT, logEvent, readLog } from "./config.mjs";
import { TREES, epicOfKey, openEpics, treeByKey } from "./trees.mjs";
import { codeFp, jobFresh } from "./fingerprint.mjs";
import { lastFreshOk } from "./loops.mjs";
import { git, pipelineState, stagingTreeSha, treeState, withGitPriority } from "./git.mjs";
import { late, lateObject } from "./late.mjs";
import { SAFE_GIT, failingSpecs, inheritedRed } from "./regress.mjs";
import { TASKS, stepOfTask } from "./tasks.mjs";
import { trainMergeNote } from "./trains.mjs";
import { waveFinalOf } from "./slot-done.mjs";
import { wagonUnfinished } from "./auto-merge-rules.mjs";
import { enabled } from "./modules.mjs";
import { inEpic } from "./sync-rules.mjs";

const { enqueue, remoteCmdFor, remoteOn, spawnStep } = late("runner.mjs", ["enqueue", "remoteCmdFor", "remoteOn", "spawnStep"]);

/** Гарды проекта — задачи станции «Гарды» (stations.guards). */
const guardIds = () => PROJECT.stations.guards.filter((id) => TASKS[id]);
const upName = (up) => String(up || "").slice(REMOTE.length + 1);
const { manualReviewStamp, noteConflict, planFileOf, wagonPlanFile } = late("stations.mjs", ["manualReviewStamp","noteConflict","planFileOf","wagonPlanFile"]);
const procs = lateObject("runner.mjs", "procs");
/** Задача taskId зелёная на дереве treeSha: прогон начинался на чистой папке (иначе дерево не то, что проверяли). */
export const lastOk = (treeKey, taskId, treeSha) => jobList().some((j) => j.tree === treeKey && j.task === taskId && j.status === "ok" && j.cleanAtStart && j.treeSha === treeSha);
/** Строка проверки перед действием: ok — true (пройдено), false (блокирует), null (предупреждение, не блокирует). */
export const chk = (id, ok, text, detail = "") => ({ id, ok, text, detail });

/** Номер волны из имени ветки → { wave, re } (re — шаблон для git log --grep по коммитам волны) или "". */
export function depWave(branch) {
    const m = /wv-?0*(\d{1,4})/i.exec(String(branch || ""));
    if (!m)
        return "";
    return { wave: "WV-" + m[1].padStart(4, "0"), re: "WV-?0*" + m[1] + "([^0-9]|$)" };
}

/** Вся ветка уже в staging по содержимому: в выводе git cherry нет строк «+»; ошибка git — «нет». */
export const cherryMerged = (r) => !!r && r.ok && !String(r.out || "").split("\n").some((l) => l.trim().startsWith("+"));

// Общий предок пустых веток ничего не говорит о наличии реализации.
// Незакоммиченные правки другого агента никогда не переносим в рабочее дерево.
export async function dependencyState(own,br,wave,run) {
    const waiting = {merged:false,present:false};
    if (!br || !own || br === own) return waiting;
    const tip = await run(["rev-parse","--verify",br+"^{commit}"]);
    if (!tip.ok || !tip.out.trim()) return waiting;
    const sha = tip.out.trim();
    const staged = (await run(["merge-base","--is-ancestor",sha,"staging"])).ok;
    if (staged && wave) {
        const commit = await run(["log","-1","--format=%H","-i","-E","--grep="+wave.re,sha]);
        if (!commit.ok || !commit.out.trim()) return waiting;
        return {merged:true,present:(await run(["merge-base","--is-ancestor",commit.out.trim(),own])).ok};
    }
    const merged = staged || cherryMerged(await run(["cherry","staging",sha]));
    const present = (await run(["merge-base","--is-ancestor",sha,own])).ok ||
        (merged && cherryMerged(await run(["cherry",own,sha])));
    return {merged,present};
}

/**
 * Зависимости слота (slot.after) и влиты ли они: [{ key, tag, branch, merged }].
 * Статус в staging и наличие изменений в рабочей ветке вычисляются отдельно.
 */
export async function depsOf(key) {
    const x = slotOf(key), EPIC = epicOfSlot(key);
    if (!x || !EPIC || !(x.after || []).length)
        return [];
    return Promise.all(x.after.map(async (k) => {
        const d = EPIC.slots.find((z) => z.slot === k), tr = treeByKey(k), br = (d && d.branch) || (tr && tr.branch) || "";
        const own = (x && x.branch) || ((treeByKey(key) || {}).branch) || "";
        const wave = depWave(br);
        const dep = {key:k,tag:d?.tag || tr?.tag || k,branch:br};
        return {...dep,...await dependencyState(own,br,wave,args => git(MAIN,args))};
    }));
}

/**
 * Асинхронные внешние команды конвейера (подменяются в тестах). run → { code, out, err }: 124 — снята по времени,
 * 127 — не запустилась. archiveTo — выложить пути дерева git в папку (git archive | tar -x) без рабочей копии.
 * Асинхронно, а не spawnSync: долгий merge-tree не должен останавливать цикл событий сервера.
 */
export const sh = {
    run: (cmd, args, { cwd, timeout = 60000, env } = {}) =>
        new Promise((res) =>
            execFile(
                cmd,
                args,
                { cwd, timeout, ...(env ? { env } : {}), windowsHide: true, maxBuffer: 64e6, encoding: "utf8" },
                (e, so, se) => {
                    const code = !e ? 0 : typeof e.code === "number" ? e.code : e.killed ? 124 : 127;
                    res({
                        code,
                        out: String(so || ""),
                        err:
                            String(se || "") +
                            (code === 124
                                ? `\n(снята по времени: ${Math.round(timeout / 1000)} с)`
                                : code === 127
                                  ? "\n" + e.message
                                  : ""),
                    });
                },
            ),
        ),
    archiveTo: (cwd, tree, paths, dir, timeout = 60000, pre = []) =>
        new Promise((res) => {
            let err = "",
                code = 0,
                left = 2;
            const ar = spawn("git", [...pre, "archive", tree, "--", ...paths], { cwd, windowsHide: true }),
                tx = spawn("tar", ["-x"], { cwd: dir, windowsHide: true });
            const timer = setTimeout(() => {
                err += "снято по времени: " + Math.round(timeout / 1000) + " с\n";
                code = code || 124;
                ar.kill();
                tx.kill();
            }, timeout);
            const fin = (c) => {
                code = code || c;
                if (--left === 0) {
                    clearTimeout(timer);
                    res({ code, err });
                }
            };
            for (const [p, name] of [
                [ar, "git archive"],
                [tx, "tar"],
            ]) {
                let done = false;
                const end = (c) => {
                    if (!done) {
                        done = true;
                        fin(c);
                    }
                };
                p.stderr.on("data", (d) => {
                    err += String(d);
                });
                p.on("error", (e) => {
                    err += name + ": " + e.message + "\n";
                    end(127);
                });
                p.on("close", (c) => end(c === null ? 124 : c));
            }
            // tar может закрыться раньше (ошибка, снятие по времени): запись в закрытый вход не должна ронять сервер.
            tx.stdin.on("error", () => {});
            ar.stdout.pipe(tx.stdin);
        }),
    git: (cwd, args, timeout) => git(cwd, args, timeout),
};

/**
 * Файлы конфликта из вывода git merge-tree --name-only: первая строка — sha дерева, дальше имена до пустой строки;
 * после пустой строки идут сообщения слияния (Auto-merging, CONFLICT) — в перечень они не входят.
 */
export const mergeTreeFiles = (stdout) => {
    const files = [];
    for (const l of String(stdout || "").split(/\r?\n/).slice(1)) {
        if (!l.trim())
            break;
        files.push(l.trim());
    }
    return files;
};

const mtcBusy = new Map();

/**
 * Проверка «ветка вливается в staging без конфликтов» без рабочей копии (git merge-tree). Одновременные запросы по
 * одной ветке получают одно обещание: два нажатия кнопки — одна проверка, а не два merge-tree подряд.
 */
export function mergedTreeChecks(t) {
    const k = t.key + "|" + t.branch;
    if (!mtcBusy.has(k))
        mtcBusy.set(k, mergedTreeChecksRun(t).finally(() => mtcBusy.delete(k)));
    return mtcBusy.get(k);
}

async function mergedTreeChecksRun(t) {
    const out = [], mt = await sh.run("git", ["merge-tree", "--write-tree", "--name-only", "staging", t.branch], { cwd: MAIN, timeout: 60000 });
    const tree = mt.out.split(/\r?\n/)[0].trim();
    if (mt.code === 0)
        out.push(chk("conflict", true, "ветка вливается в staging без конфликтов"));
    else if (mt.code === 1) {
        const files = mergeTreeFiles(mt.out);
        noteConflict(t.key, files);
        out.push(
            chk(
                "conflict",
                false,
                "ветка вливается в staging без конфликтов",
                "конфликтуют со staging" +
                    (files.length
                        ? " (" + files.length + "): " + files.slice(0, 8).join(", ") + (files.length > 8 ? " …" : "")
                        : "") +
                    " — влейте staging в ветку и разрешите в слоте («⤓ Подтянуть staging»)",
            ),
        );
    }
    // Код 128 и прочие — git сам не отработал: тоже отказ, но с причиной, а не пустым «конфликтуют».
    else
        out.push(chk("conflict", false, "ветка вливается в staging без конфликтов", "git merge-tree не отработал (код " + mt.code + "): " + mt.err.trim().slice(0, 200)));
    return out;
}

/** Действия конвейера: влив в staging — ядро; выкат стенда и прода — модуль release. */
export const PIPELINE_ACTIONS = ["merge", "deploy-staging", "release"];

/** Допуск опирается на явный вердикт, а не список отрисованных станций. */
export const stageSatisfied = (results, id) => {
    const outcome = (results || []).find((x) => x && x.id === id)?.outcome;
    return ["passed", "not_required", "overridden"].includes(outcome);
};
export const releaseAction = (action) => action === "deploy-staging" || action === "release";

/**
 * Проверки перед действием конвейера → { checks, ok, trees, pl }: ok — ни одна проверка не false (null — предупреждение).
 * Идёт с приоритетом git: человек ждёт ответа на нажатие, фоновые git-команды снимка подождут.
 */
const oid = (s) => typeof s === "string" && /^[0-9a-f]{40}$/.test(s);
const ref = (cwd, name) => git(cwd, ["rev-parse", "--verify", name + "^{commit}"]);
const latestStand = () => (jobList() || []).findLast(j => j.task === "deploy-staging");

export function releaseAcceptance(rows) {
    const entries = accAll();
    const decisions = rows ?? (enabled("accept") ? accWaves().map(t => ({ tag: t.tag, verdict: entries[accKey(t)]?.verdict })) : []);
    const rejected = decisions.filter(d => d.verdict === "rejected").map(d => d.tag);
    const accepted = decisions.filter(d => d.verdict === "accepted").length;
    return { rejected, accepted, total: decisions.length };
}

// Перед пушем локальный main уже указывает на слияние. Риск считаем по исходной паре подтверждённых коммитов.
export async function assertReleaseEvidence(pin) {
    assertNoRejectedStand();
    const stand = latestStand();
    if (!pin || stand?.status !== "ok" || stand.id !== pin.stand || stand.deployedCommit !== pin.source)
        throw Error("После подтверждения изменился выкат стенда");
    if (enabled("machines") && PROJECT.fullRun?.task) {
        const risk = await releaseRisk(git, MAIN, pin.base + ".." + pin.source);
        const gate = fullRunGate(risk, shardApi().summary(), pin.source, true);
        if (gate.ok === false) throw Error(gate.detail);
    }
}

export function assertNoRejectedStand() {
    const { rejected } = releaseAcceptance();
    if (rejected.length) throw Error("Выкат запрещён: отклонена приёмка " + rejected.join(", "));
}

export function sameActionPin(a, b) {
    return !!a && !!b && a.source === b.source && a.base === b.base && a.branch === b.branch && a.stand === b.stand;
}

/** Снимок допустимых входов: ссылки веток не подставляются в команды выполнения. */
export async function actionPin(action, slotKey) {
    const stage = await ref(MAIN, "refs/heads/staging");
    if (!stage.ok || !oid(stage.out)) return null;
    if (action === "deploy-staging") return { source: stage.out };
    if (action === "release") {
        const main = await ref(MAIN, "refs/heads/main"), stand = latestStand();
        return main.ok && oid(main.out) && stand?.status === "ok" && stand.deployedCommit === stage.out
            ? { source: stage.out, base: main.out, stand: stand.id } : null;
    }
    if (action !== "merge") return null;
    const [checkout, branchNow] = await Promise.all([ref(MAIN, "HEAD"), git(MAIN, ["branch", "--show-current"])]);
    if (!checkout.ok || checkout.out !== stage.out || !branchNow.ok || branchNow.out !== "staging") return null;
    const slot = treeByKey(slotKey);
    if (!slot) return null;
    const head = await ref(slot.path, "HEAD"), branch = await git(slot.path, ["branch", "--show-current"]);
    if (!head.ok || !oid(head.out) || !branch.ok || !branch.out || ["main", "staging"].includes(branch.out)) return null;
    const live = await ref(MAIN, "refs/heads/" + branch.out);
    return live.ok && live.out === head.out ? { source: head.out, base: stage.out, branch: branch.out } : null;
}

export async function assertActionPin(action, slotKey, pin, read = actionPin) {
    if (!sameActionPin(pin, await read(action, slotKey)))
        throw Error("Коммит, база или выкат стенда изменились. Откройте проверку заново.");
}

export const preflight = (action, slotKey, opt = {}) => withGitPriority(async () => {
    if (releaseAction(action) && !enabled("release")) return preflightRun(action, slotKey, opt);
    const pin = await actionPin(action, slotKey);
    const p = await preflightRun(action, slotKey, opt);
    if (!sameActionPin(pin, await actionPin(action, slotKey))) {
        const detail = action === "release"
            ? "Нужен успешный выкат текущего SHA на стенд. После обновления повторите выкат и приёмку."
            : "Не удалось подтвердить неизменность коммитов. Откройте проверку заново.";
        p.checks.push(chk("pin", false, "Подтверждённая версия", detail));
        return { ...p, ok: false, pin: null };
    }
    p.checks.push(chk("pin", true, "Код: " + pin.source.slice(0, 12) + (pin.base ? " · база: " + pin.base.slice(0, 12) : "")));
    return { ...p, pin };
});

/**
 * Гарды зелёные на коде с отпечатком fp: каждый гард проекта прошёл на этом коде (или на дереве поезда).
 * Три способа узнать «на этом коде»: свежий прогон по снимку, прогон на том же дереве git с чистой папки, прогон, во время
 * которого отпечаток кода не менялся и равен нынешнему. Продуктовый код не тронут — гарды не нужны.
 */
function guardsGreen(t, fp, { noProd, trainOk }) {
    const ids = guardIds();
    if (!ids.length || noProd || trainOk)
        return true;
    const sn = snapNow() && snapNow().trees.find((x) => x.key === t.key);
    return ids.every((g) => {
        // Старый успех не закрывает более позднее падение даже при совпадении дерева Git.
        return !!lastFreshOk(jobList(), {
            tree: t.key, task: g,
            fresh: j => (sn && sn.fp === fp && jobFresh(j, sn) === "ok") ||
                (j.cleanAtStart && j.treeSha === t.tree) || (j.fpStart && j.fpStart === j.fpEnd && j.fpEnd === fp),
        });
    });
}

async function preflightRun(action, slotKey, opt = {}) {
    if (releaseAction(action) && !enabled("release"))
        return { checks: [chk("module", false, "выкат выключен: модуль release не включён в конфиге проекта")], ok: false, trees: [], pl: null };
    const tk = action === "merge" && slotKey ? TREES.find((x) => x.key === slotKey) : null;
    const trees = tk ? [await treeState(tk)] : [];
    const pl = await pipelineState();
    const sf = pl.stagingFolder, mf = pl.mainFolder;
    const c = [];
    if (releaseAction(action)) {
        const risk = await releaseRisk(git, MAIN);
        c.push(chk("risk", true, riskLabel(risk)));
        if (action === "release" && enabled("machines") && PROJECT.fullRun?.task) {
            const gate = fullRunGate(risk, shardApi().summary(), (await git(MAIN, ["rev-parse","staging"])).out, true);
            c.push(chk("fullRun", gate.ok, gate.detail, gate.ok === false ? "Нужен успешный полный прогон на этом коммите" : ""));
        }
    }
    if (action === "merge") {
        const t = trees.find((x) => x.key === slotKey);
        c.push(chk("slot", !!t && t.exists, "слот существует"));
        if (t && t.exists) {
            c.push(chk("branch", t.branch && t.branch !== "staging" && t.branch !== "main" && t.branch !== "HEAD", `ветка слота — ${t.branch}`, "вливать можно только ветку волны"));
            c.push(chk("clean", t.dirtyTracked === 0, "в слоте нет незакоммиченных изменений", t.dirtyTracked ? `изменённых файлов: ${t.dirtyTracked} — сначала коммит` : ""));
            const base = await git(t.path, ["merge-base", "--is-ancestor", "staging", "HEAD"]);
            const candidate = !base.ok && await mergeCandidate(t.path,jobList());
            c.push(chk("base", base.ok || !!candidate,
                candidate ? "Правки независимы. Перед вливом проверим совместимость в отдельной копии" : "ветка проверена поверх актуального staging",
                "Независимость правок не подтверждена. Проверьте пересечения со staging и состояние слота."));
            c.push(chk("ahead", t.ahead > 0, `в ветке есть что вливать (впереди staging: ${t.ahead})`));
            // Отпечаток кода берётся заново, а не из снимка: снимок мог отстать от последней правки агента.
            const fp = await codeFp(t.path, true), sn = snapNow() && snapNow().trees.find((x) => x.key === t.key);
            if (sn?.risk && sn.fp === fp) c.push(chk("risk", true, riskLabel(sn.risk)));
            const noProd = !!sn && sn.fp === fp && sn.prodTouched === 0 && !sn.accTouched && !sn.risk?.elevated,
                trainOk = !!(
                    S.train &&
                    S.train.status === "green" &&
                    (S.train.runs.find(r => r.id === S.train.green) || {}).staging === pl.stagingTree &&
                    (S.train.runs.find((r) => r.id === S.train.green) || { fps: {} }).fps[t.key] === fp
                );
            const gids = guardIds();
            if (gids.length) {
                const secOk = guardsGreen(t, fp, { noProd, trainOk }), names = gids.map((g) => TASKS[g].label).join(", ");
                c.push(
                    chk(
                        "sec",
                        secOk,
                        noProd
                            ? "гарды не нужны: продуктовый код не тронут"
                            : trainOk
                              ? "гарды зелёные на дереве поезда с этим кодом"
                              : "гарды (" + names + ") зелёные на этом коде",
                        "код менялся после последнего зелёного прогона гардов (или его не было): запустите гарды в слоте или проверьте поездом",
                    ),
                );
            }
            // У поезда ветка общая для всех вагонов: зелёные проверки не значат, что агент закончил текущий вагон.
            if (sn && sn.train && sn.wagon) {
                const un = wagonUnfinished(sn, waveFinalOf({ ...sn, fp }));
                c.push(
                    chk(
                        "done",
                        !un,
                        "агент доложил «ГОТОВО» по вагону " + sn.wagon,
                        un
                            ? "вагон не закончен: доклада «ГОТОВО» на этом коде нет (диспетчерская спросит агента сама; влить без доклада — «Влить всё равно»)"
                            : "",
                    ),
                );
            }
        }
        {
            const st = snapNow() && snapNow().trees.find((x) => x.key === slotKey), rg = st?.stationResults?.find((x) => x.id === "regress");
            const current = !!(t?.exists && st?.fp && st.fp === await codeFp(t.path, true));
            if (t?.exists) {
                for (const id of PROJECT.stations.beforeBuild) {
                    const station = st?.stationResults?.find(x => x.id === id);
                    c.push(chk(id, current && stageSatisfied(st.stationResults, id), TASKS[id].label,
                        current ? station?.hint || "нужна проверка" : "Код изменился после снимка. Дождитесь обновления проверок"));
                }
                for (const id of ["build", "tests"]) {
                    const station = st?.stationResults?.find(x => x.id === id);
                    c.push(chk(id, current && stageSatisfied(st.stationResults, id), id === "tests" ? "актуальные тесты слота" : "актуальная сборка слота",
                        current ? station?.hint || "обновите проверки" : "Код изменился после снимка. Дождитесь обновления проверок"));
                }
            }
            const rgDone = current && stageSatisfied(st?.stationResults, "regress");
            c.push(chk("regress", rgDone, "регресс по тронутым путям пройден (или снят вручную)", rgDone ? "" : rg?.hint || "нет результата регресса"));
            const rw = st?.stationResults?.find((x) => x.id === "review");
            let rwDone = current && stageSatisfied(st?.stationResults, "review") && !!st && st.reviewDocs != null && st.reviewDocs === await reviewDocs(t.path);
            if (rwDone && rw?.outcome === "overridden")
                rwDone = !!st.manualReviewStamp && st.manualReviewStamp === await manualReviewStamp(t.path);
            const reviewed = st?.review?.jobId && jobList().find(j => j.id === st.review.jobId);
            if (rwDone && reviewed?.audit) {
                const file = st.train ? wagonPlanFile(st,st.wagon) : planFileOf(st);
                const sync = factory("proof") && st.syncedReview?.review===reviewed.id ? st.syncedReview : null;
                rwDone = reviewed.audit.complete && (sync || reviewed.reviewScope === await reviewScope(st,file)) &&
                    !(await auditChanges(t.path,sync?.base || reviewed.audit.base)).some(privateFile) &&
                    (sync?.content || reviewed.audit.content) === await liveId(t.path);
            }
            if (factory("proof")) {
                let proof = "", why = "";
                try {
                    if (st?.reviewProofIssue) throw Error(st.reviewProofIssue);
                    if (!st || !rwDone) throw Error("Нет актуального ревью");
                    const file = st.train ? wagonPlanFile(st,st.wagon) : planFileOf(st);
                    proof = await attest({data:DATA,t:st,file,review:reviewed,jobs:jobList(),read:readLog,scope:await reviewScope(st,file)});
                } catch (e) { why = e.message; }
                logEvent("factory.proof",{tree:slotKey,proof,why});
                c.push(chk("proof",!!proof,"доказательства приёмки "+proof.slice(0,12),why));
            }
            if (enabled("review"))
                c.push(
                    chk(
                        "review",
                        rwDone,
                        factory("proof") ? "независимое ревью 12/12 с вердиктом «ЗА» на текущем коде" : "независимое ревью «ЗА» на нынешнем коде (или принято вручную)",
                        rw && !rw.done
                            ? st.review && st.review.verdict
                                ? "ревьюер: " + st.review.verdict + (st.review.fresh ? "" : ", код с тех пор менялся")
                                : "ревью ещё не было: «▶ Ревью» на линии слота"
                            : !rw
                              ? "нет результата ревью"
                              : "",
                    ),
                );
        }
        if (t && t.exists && t.branch) {
            for (const d of await depsOf(slotKey)) {
                c.push(chk("dep", d.merged, `сначала влита ${d.tag} (${d.branch}): эта волна стоит на её коде`, d.merged ? "" : `ветка ${d.tag} ещё не в staging — вливайте по порядку`));
                if (d.merged && !d.present)
                    c.push(chk("dep",false,"В слоте нет кода зависимости "+d.tag,"Подтяните готовую зависимость из staging и проверьте слот."));
            }
            const currentSlot=snapNow()?.trees.find(x=>x.key===slotKey);
            if (currentSlot?.train && currentSlot.missingWaves?.length)
                c.push(chk("dep",false,"Нужно проверить зависимости вагона · "+currentSlot.missingWaves.join(", ")));
            for (const x of await mergedTreeChecks(t))
                c.push(x);
        }
        // Влив идёт в основной папке: на другой ветке или с правками он смешал бы их с вливом.
        c.push(chk("stg", sf.branch === "staging", `основная папка стоит на staging (сейчас ${sf.branch})`));
        c.push(chk("stgclean", sf.dirtyTracked === 0, "в основной папке нет изменений отслеживаемых файлов", sf.dirtyTracked ? `изменённых: ${sf.dirtyTracked}` : ""));
    }
    else if (action === "deploy-staging") {
        c.push(chk("stg", sf.branch === "staging", `основная папка стоит на staging (сейчас ${sf.branch})`, "скрипт отказывается на main и detached HEAD"));
        c.push(chk("stgclean", sf.dirtyTracked === 0, "в основной папке нет изменений отслеживаемых файлов"));
        const run = PROJECT.release.stand.run;
        c.push(chk("cmd", !!run, run ? "команда выката стенда: " + run : "команда выката стенда не задана", run ? "" : "ключ `release.stand.run` в dispatcher.project.json"));
        const gids = guardIds();
        if (gids.length)
            c.push(
                chk(
                    "sec",
                    gids.every((g) => lastOk("orchestrator-staging", g, pl.stagingTree)) ? true : null,
                    "гарды зелёные на дереве staging",
                    "рекомендуется до выката: «Гарды на staging» на линии staging",
                ),
            );
        if (enabled("machines") && typeof shardApi().summary === "function") {
            const sm = shardApi().summary(), head = (await git(MAIN, ["rev-parse", "staging"])).out, same = sm && sm.sha === head;
            const green = same && sm.passed === true;
            c.push(
                chk(
                    "shard",
                    green ? true : null,
                    green
                        ? "полный прогон по машинам зелёный на этом коммите"
                        : "полный прогон по машинам на этом коммите: " +
                              (!sm
                                  ? "не запускали"
                                  : !same
                                    ? "был на другом коммите"
                                    : sm.status === "done"
                                      ? `красных частей ${sm.fail}`
                                      : "ещё не закончен"),
                ),
            );
        }
        c.push(chk("info", null, "сначала staging пушится в " + UP_STAGING + ", затем идёт команда выката стенда"));
    }
    else if (action === "release") {
        c.push(chk("upmain", !!UP_MAIN, UP_MAIN ? "прод-ветка проекта: " + UP_MAIN : "у проекта нет отдельной прод-ветки (`repo.upstream.main`)"));
        c.push(chk("mf", mf.exists, "папка выката " + fwd(MAIN_WT) + " существует", "её создаёт подготовка выката: git worktree add " + fwd(MAIN_WT) + " main"));
        c.push(chk("mfb", mf.branch === "main", `она стоит на main (сейчас ${mf.branch || "—"})`));
        c.push(chk("mfclean", mf.dirtyTracked === 0, "в ней нет изменений отслеживаемых файлов"));
        // Если main не предок staging, влив staging → main принёс бы в прод не то дерево, что проверяли на стенде.
        c.push(chk("inv", pl.invariantOk, "main — предок staging", "иначе в прод-ветку попало что-то мимо staging: сначала влейте main в staging"));
        c.push(chk("unrel", pl.unreleased > 0, `в staging есть что выкатывать (коммитов впереди main: ${pl.unreleased})`));
        const gids = guardIds();
        if (gids.length)
            c.push(chk("sec", gids.every((g) => lastOk("orchestrator-staging", g, pl.stagingTree)), "гарды зелёные на дереве staging", "запустите «Гарды на staging» на линии staging"));
        c.push(
            chk(
                "fresh",
                pl.mainVsOrigin[0] === 0,
                UP_MAIN + " не ушла вперёд локального main",
                pl.mainVsOrigin[0]
                    ? `${UP_MAIN} впереди на ${pl.mainVsOrigin[0]} — нажмите «git fetch» и разберитесь`
                    : "проверено по последнему fetch; в начале выката fetch повторяется",
            ),
        );
        if (enabled("accept")) {
            const { rejected, accepted, total } = releaseAcceptance();
            c.push(chk("accept", rejected.length ? false : total > 0 && accepted === total ? true : null,
                total ? `приёмка на стенде: принято ${accepted} из ${total} волн` : "волн, ждущих приёмки, нет",
                rejected.length ? "Выкат запрещён: отклонена приёмка " + rejected.join(", ") :
                    accepted < total ? "Нет полной приёмки в панели; требуется ручное подтверждение на стенде." : ""));
        }
        const p = PROJECT.release.prod;
        c.push(
            chk(
                "info",
                null,
                p.pushDeploys
                    ? "пуш main в " +
                          UP_MAIN +
                          " САМ запускает выкат прода (так сказано в конфиге: release.prod.pushDeploys)"
                    : p.run
                      ? "после пуша main в " + UP_MAIN + " — команда выката прода: " + p.run
                      : "после пуша main в " + UP_MAIN + " команды выката нет — только пуш",
            ),
        );
    }
    return { checks: c, ok: c.every((x) => x.ok !== false), trees, pl };
}

export const mergeAbortStep = (cwd) => ({ cmd: "git", args: ["merge", "--abort"], show: "git merge --abort", cwd });
/**
 * Что вливать: проверенный sha, если он есть, иначе имя ветки. Автовлив передаёт sha, на котором станции зелёные:
 * коммит агента, пришедший между проверкой и вливом, в staging без проверок не попадёт.
 */
export const mergeTarget = (branch, sha = "") => (/^[0-9a-f]{40}$/.test(String(sha)) ? String(sha) : branch);

/**
 * Рецепт задачи раннера для действия конвейера → { cwd, label, lane, treeKey, steps } или null (действия нет: модуль
 * release выключен, команда не задана, нет прод-ветки). Влив и выкат — дорожка ops, по одному за раз.
 */
async function cleanHead(cwd, branch, commit) {
    const [head, current, status] = await Promise.all([
        ref(cwd, "HEAD"), git(cwd, ["branch", "--show-current"]), git(cwd, ["status", "--porcelain", "--untracked-files=no"]),
    ]);
    if (!head.ok || head.out !== commit || !current.ok || current.out !== branch || !status.ok || status.out)
        throw Error("Рабочая папка не соответствует проверенному коммиту.");
}

export function recipe(action, { slotKey, branch, sha = "", pin = null }) {
    if (releaseAction(action) && !enabled("release"))
        return null;
    if (action === "merge") {
        const msg = trainMergeNote(slotKey, branch) || `merge: ${branch}`;
        const what = mergeTarget(branch, pin?.source || sha);
        let checked = null;
        return {
            cwd: MAIN,
            label: `Влить ${branch} в staging`,
            lane: "ops",
            treeKey: "orchestrator-staging",
            steps: [
                {
                    cmd: "git",
                    args: ["merge", "--no-ff", what, "-m", msg],
                    requireBase: what,
                    independentBase: async (job,write) => {
                        checked = null;
                        if (!pin || what !== pin.source || pin.branch !== branch) return false;
                        await assertActionPin(action,slotKey,pin);
                        const dir = treeByKey(slotKey).path, jobs = jobList();
                        const preview = await mergeCandidate(dir,jobs,pin);
                        if (!preview) return false;
                        job.slot = slotKey;
                        const result = job.mergeCandidate = { ...preview, status:"checking", checks:[] };
                        write("Пробное слияние в отдельной копии, дерево " + preview.tree + "\n");
                        try {
                            // Для проверенных соседей достаточно точного совпадения обеих правок на пробном дереве.
                            checked = !preview.requiresChecks && factory("proof") ? preview :
                                await withMergeCandidate(dir,jobs,preview,async copy => {
                                    await runCompatibility({copy,dir,slotKey,job,write,checks:trainChecks([slotKey]),spawnStep});
                                    return true;
                                }, {hidden:factory("sandbox")});
                            result.status = "ok";
                            return true;
                        } catch (e) {
                            result.status = job.cancelled && !job.timedOut ? "cancelled" : "failed";
                            result.reason = e.message.slice(0,300);
                            throw e;
                        }
                    },
                    verifyPin: async () => {
                        await assertActionPin(action, slotKey, pin);
                        const slot = treeByKey(slotKey);
                        const direct = await git(slot.path,["merge-base","--is-ancestor",pin.base,pin.source]);
                        if (!direct.ok && (!checked || !await mergeCandidate(slot.path,jobList(),checked)))
                            throw Error("Нет подтверждения совместимости с текущим staging. Повторите проверку влива.");
                        const src = await git(slot.path, ["status", "--porcelain", "--untracked-files=normal"]);
                        if (!src.ok || src.out) throw Error("Рабочая папка слота изменилась после проверки.");
                        await assertActionPin(action, slotKey, pin);
                        await cleanHead(MAIN, "staging", pin.base);
                    },
                    afterSuccess: async (w, job) => {
                        const result = await ref(MAIN, "HEAD");
                        const parents = result.ok && await git(MAIN, ["show", "-s", "--format=%P", result.out]);
                        if (!parents?.ok || parents.out !== pin.base + " " + pin.source)
                            throw Error("Влив вернул неожиданный результат. Проверьте staging вручную; повтор не запущен.");
                        if (checked && (await git(MAIN,["rev-parse","--verify",result.out + "^{tree}"])).out !== checked.tree)
                            throw Error("Дерево после влива отличается от проверенного. Проверьте staging вручную.");
                        await cleanHead(MAIN, "staging", result.out);
                        job.slot = slotKey;
                        job.mergeSha = { ...(job.mergeSha || {}), [branch]: result.out };
                        w("merge-коммит " + branch + ": " + result.out + "\n");
                    },
                    ...(factory("proof") ? {verifyProof:async () => {
                        const t = snapNow()?.trees.find(x => x.key === slotKey);
                        if (!t || t.branch !== branch) throw Error("Сменилась ветка слота");
                        const head = await git(t.path,["rev-parse","HEAD"]);
                        const live = await git(t.path,["branch","--show-current"]);
                        if (!head.ok || live.out !== branch || (what !== head.out)) throw Error("Изменился проверяемый коммит");
                        const file = t.train ? wagonPlanFile(t,t.wagon) : planFileOf(t);
                        const jobs = jobList(), review = jobs.findLast(j => j.tree === slotKey && j.task === "review");
                        if (!review || review.id !== t.review?.jobId) throw Error("Ревью обновилось в очереди");
                        await attest({data:DATA,t,file,review,jobs,read:readLog,scope:await reviewScope(t,file),expected:head.out});
                        return head.out;
                    }} : {}),
                    branch,
                    show: `git merge --no-ff ${what === branch ? branch : branch + "@" + what.slice(0, 10)} -m "${msg}"`,
                    cwd: MAIN,
                    // Трасса времени git — разобрать медленный влив по шагам git, если он случится.
                    env: { GIT_TRACE2_PERF: path.join(DATA, "logs", "git-merge-perf-" + Date.now() + ".txt") },
                    onFail: mergeAbortStep(MAIN),
                },
            ],
        };
    }
    if (action === "deploy-staging") {
        const run = PROJECT.release.stand.run;
        if (!run)
            return null;
        // Сначала пуш staging в интеграционную ветку проекта: команда выката стенда берёт код оттуда.
        return { cwd: MAIN, label: "Выкат staging на стенд", lane: "ops", treeKey: "orchestrator-staging", steps: [
                { cmd: "git", args: ["push", REMOTE, (pin?.source || "staging") + ":" + (pin ? "refs/heads/" : "") + upName(UP_STAGING)],
                    show: "git push " + REMOTE + " staging:" + upName(UP_STAGING), cwd: MAIN, verifyPin: async () => {
                        await assertActionPin(action, slotKey, pin);
                        await cleanHead(MAIN, "staging", pin.source);
                    } },
                { text: run, show: run, cwd: MAIN, env: { DISPATCHER_DEPLOY_SHA: pin?.source || "" },
                    verifyPin: () => cleanHead(MAIN, "staging", pin.source),
                    afterSuccess: async (w, job) => {
                        await cleanHead(MAIN, "staging", pin.source);
                        job.deployedCommit = pin.source;
                        w("Стенд: " + pin.source + "\n");
                    } },
            ] };
    }
    if (action === "release") {
        const mustBe = async (cwd, args, ok, msg) => {
            const r = await git(cwd, args);
            if (!ok(r))
                throw new Error(msg + (r.err ? `\n${r.err}` : ""));
            return r;
        };
        if (!UP_MAIN)
            return null;
        const upMain = upName(UP_MAIN), prod = PROJECT.release.prod, source = pin?.source || "staging";
        const after = [];
        const verifyProd = (job) => cleanHead(MAIN_WT, "main", job.mainSha);
        if (prod.run)
            after.push({ text: prod.run, show: prod.run + "   ← выкат прода", cwd: MAIN_WT, verifyPin: verifyProd,
                env: { DISPATCHER_DEPLOY_SHA: pin?.source || "" } });
        if (prod.verify)
            after.push({ text: prod.verify, show: prod.verify + "   ← проверка после выката", cwd: MAIN_WT, verifyPin: verifyProd });
        // Порядок шагов: fetch → обе проверки предков → влив → сверка деревьев → пуш → команды прода. Любой красный шаг
        // до пуша оставляет прод-ветку нетронутой; сверка деревьев ловит влив, который принёс не то, что было в staging.
        return {
            cwd: MAIN_WT,
            label: "Выкат в прод: staging → main",
            lane: "ops",
            treeKey: "orchestrator-main",
            steps: [
                { cmd: "git", args: ["fetch", REMOTE], show: "git fetch " + REMOTE, cwd: MAIN_WT },
                { show: "сверка подтверждённого выката", cwd: MAIN_WT, js: async () => {
                    await assertActionPin(action, slotKey, pin);
                    await assertReleaseEvidence(pin);
                    await cleanHead(MAIN_WT, "main", pin.base);
                } },
                {
                    show: "проверка: " + UP_MAIN + " — предок staging",
                    cwd: MAIN_WT,
                    js: async (w) => {
                        await mustBe(
                            MAIN_WT,
                            ["merge-base", "--is-ancestor", UP_MAIN, source],
                            (r) => r.ok,
                            UP_MAIN +
                                " ушла вперёд staging (правка мимо staging?). Сначала влейте main в staging и заново проверка.",
                        );
                        w("ok\n");
                    },
                },
                {
                    show: "проверка: main — предок staging",
                    cwd: MAIN_WT,
                    js: async (w) => {
                        await mustBe(
                            MAIN_WT,
                            ["merge-base", "--is-ancestor", pin?.base || "main", source],
                            (r) => r.ok,
                            "main не предок staging.",
                        );
                        w("ok\n");
                    },
                },
                {
                    cmd: "git",
                    args: ["merge", "--no-ff", source, "-m", "release: staging -> main"],
                    show: 'git merge --no-ff staging -m "release: staging -> main"',
                    cwd: MAIN_WT,
                    verifyPin: async () => {
                        await assertActionPin(action, slotKey, pin);
                        await assertReleaseEvidence(pin);
                        await cleanHead(MAIN_WT, "main", pin.base);
                    },
                },
                {
                    show: "проверка: дерево main = дерево staging",
                    cwd: MAIN_WT,
                    js: async (w, job) => {
                        const head = await ref(MAIN_WT, "HEAD");
                        const [a, b, parents] = await Promise.all([
                            git(MAIN_WT, ["rev-parse", head.out + "^{tree}"]),
                            git(MAIN_WT, ["rev-parse", source + "^{tree}"]),
                            git(MAIN_WT, ["show", "-s", "--format=%P", head.out]),
                        ]);
                        if (!head.ok || !oid(head.out) || !parents.ok || parents.out !== pin.base + " " + source ||
                            !a.ok || !b.ok || a.out !== b.out)
                            throw new Error(
                                `деревья РАЗНЫЕ (${a.out.slice(0, 8)} ≠ ${b.out.slice(0, 8)}). Пуш НЕ сделан. Локальный main ` +
                                    `в ${fwd(MAIN_WT)} теперь впереди ${UP_MAIN} — разберитесь руками до следующего выката.`,
                            );
                        job.mainSha = head.out;
                        w(`дерево ${a.out.slice(0, 10)} совпало\n`);
                    },
                },
                {
                    show:
                        "git push " +
                        REMOTE +
                        " main:" +
                        upMain +
                        (prod.pushDeploys ? "   ← ЗАПУСКАЕТ ВЫКАТ ПРОДА" : "") +
                        " (обрыв связи — до " +
                        PUSH_TRIES +
                        " попыток, затем сверка ls-remote)",
                    cwd: MAIN_WT,
                    js: (w, job) =>
                        pushMainRetry(w, {
                            push: async () => {
                                await assertReleaseEvidence(pin);
                                await cleanHead(MAIN_WT, "main", job.mainSha);
                                let out = "";
                                const code = await spawnStep(
                                    job,
                                    { cmd: "git", args: ["push", REMOTE, job.mainSha + ":refs/heads/" + upMain], cwd: MAIN_WT },
                                    (s) => {
                                        out += s;
                                        w(s);
                                    },
                                );
                                return { code, out };
                            },
                            localSha: async () => job.mainSha,
                            remoteSha: async () => {
                                const r = await git(MAIN_WT, ["ls-remote", REMOTE, "refs/heads/" + upMain], 60000);
                                return r.ok ? r.out.split(/\s+/)[0] || "" : null;
                            },
                            cancelled: () => !!job.cancelled,
                        }),
                },
                ...after,
            ],
        };
    }
    return null;
}

// Пуш main: сколько попыток при обрыве связи и пауза между ними. PUSH_DROP_RE — признаки обрыва в выводе git push;
// всё остальное (отказ сервера, rejected) — отказ по существу, повтор не поможет.
export const PUSH_TRIES = 4, PUSH_PAUSE_MS = 15000;
export const PUSH_DROP_RE =
    /Connection (closed|reset|timed out)|port 22|kex_exchange_identification|Broken pipe|early EOF|remote end hung up unexpectedly|Could not resolve hostname|Operation timed out/i;

/**
 * Пуш main с повтором при обрыве и сверкой итога по ls-remote → { ok, sha } или исключение с подсказкой, что делать руками.
 * Итог решает сверка, а не код пуша: пуш мог дойти, а оборваться только ответ — тогда удалённая ветка уже равна
 * локальному main, и выкат зелёный. Локальный sha читается до первой попытки, чтобы сверять с тем, что пушили.
 */
export async function pushMainRetry(w, { push, localSha, remoteSha, cancelled = () => false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = PUSH_TRIES, pauseMs = PUSH_PAUSE_MS }) {
    const local = await localSha();
    if (!local)
        throw new Error("не прочитан локальный main — пуш не делаю");
    let last = null;
    for (let i = 1; i <= tries; i++) {
        if (cancelled())
            throw new Error("выкат отменён до пуша (попытка " + i + ")");
        last = await push();
        if (last.code === 0)
            break;
        if (cancelled())
            throw new Error("выкат отменён во время пуша — дошёл ли он, покажет git ls-remote " + REMOTE);
        if (!PUSH_DROP_RE.test(last.out))
            throw new Error("git push отказал (код " + last.code + ") — это не обрыв связи, повтор не поможет");
        if (i < tries) {
            w(`\n⟳ обрыв связи с ${REMOTE} (попытка ${i} из ${tries}) — повтор через ${Math.round(pauseMs / 1000)} с\n`);
            await sleep(pauseMs);
        }
    }
    // remoteSha → null значит «ls-remote не ответил» (не «ветки нет»): повторяем тем же числом попыток.
    let remote = null;
    for (let i = 1; i <= tries && remote === null; i++) {
        remote = await remoteSha();
        if (remote === null && i < tries) {
            w(`\n⟳ git ls-remote не ответил (попытка ${i} из ${tries}) — повтор через ${Math.round(pauseMs / 1000)} с\n`);
            await sleep(pauseMs);
        }
    }
    if (remote === local) {
        w(`\nсверка: ${UP_MAIN || REMOTE} = локальный main (${local.slice(0, 10)})` + (last && last.code !== 0 ? " — пуш дошёл, оборвался только ответ" : "") + "\n");
        return { ok: true, sha: local };
    }
    throw new Error(
        remote === null
            ? `${REMOTE} не ответил на ls-remote после ${tries} попыток: дошёл ли пуш — неизвестно. Локальный ` +
                  `main ${local.slice(0, 10)}; проверьте git ls-remote ${REMOTE} и повторите пуш main ` +
                  `из ${fwd(MAIN_WT)} руками.`
            : `после ${tries} попыток ${UP_MAIN || REMOTE} = ${remote.slice(0, 10) || "(нет)"}, локальный main ` +
                  `= ${local.slice(0, 10)}: пуш не дошёл. Влив staging → main уже сделан локально — повторите пуш main ` +
                  `из ${fwd(MAIN_WT)}, когда связь вернётся.`,
    );
}

// ───────────────────────────── порядок вливов: подсказки по парам веток ─────────────────────────────

export const ORDER_DISMISS_FILE = path.join(DATA, "order-dismissed.json");

/**
 * Зона файла для подсказок порядка: папка третьего уровня (`apps/api/orders`). Две ветки, правящие одну зону, скорее
 * всего зависят друг от друга, даже если файлы разные. Файл мельче трёх уровней зоны не даёт.
 */
export function zoneOf(f) {
    const parts = String(f || "").split("/").filter((x) => x && !/^\[/.test(x));
    return parts.length >= 4 ? "папка " + parts.slice(0, 3).join("/") : null;
}
/** Общие файлы, совпадение которых о зависимости не говорит: замки пакетов и снимки. */
export const ORDER_NOISE_RE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|go\.sum|Cargo\.lock|poetry\.lock|uv\.lock)$|\.snap$|__snapshots__\//;

/**
 * Подсказки порядка для карточек «Порядок: ПN и ПM»: пары невлитых веток одного эпика с общими файлами или зонами,
 * у которых порядок ещё не записан и не отмечен «не связаны». Карточка появляется, только если разбор пары нашёл
 * конфликт слияния или зависимость по коду. Разбор (pairAnalyze) асинхронный и кешируется по отпечаткам кода обеих
 * веток: первый вызов его только запускает, карточка появится в одном из следующих снимков.
 */
export async function orderHints(trees) {
    if (!openEpics().length)
        return [];
    const live = trees.filter((t) => t.exists && t.kind === "slot" && !t.readOnly && t.touched && (t.ahead > 0 || t.dirtyTracked) && !(t.verdict && t.verdict.merged));
    const out = [];
    for (let i = 0; i < live.length; i++)
        for (let k = i + 1; k < live.length; k++) {
            const a = live[i], b = live[k];
            if (a.epic !== b.epic)
                continue;
            const sa = slotOf(a.key) || {}, sb = slotOf(b.key) || {};
            if ((sa.after || []).includes(b.key) || (sb.after || []).includes(a.key))
                continue;
            const pk = [a.key, b.key].sort().join("|");
            if (S.orderDismissed[pk])
                continue;
            const fb = new Set(b.touched), files = a.touched.filter((f) => fb.has(f) && !ORDER_NOISE_RE.test(f));
            const zb = new Set(b.touched.map(zoneOf).filter(Boolean)), zones = [...new Set(a.touched.map(zoneOf).filter((z) => z && zb.has(z)))];
            if (!files.length && !zones.length)
                continue;
            const ck = a.key + "|" + b.key + "|" + (a.fp || a.tree) + "|" + (b.fp || b.tree);
            if (!pairInfo.has(ck)) {
                // null — «разбор идёт»: следующий снимок не запустит второй такой же; ошибка разбора снимает запись,
                // и разбор повторится.
                pairInfo.set(ck, null);
                pairAnalyze(a, b).then((r) => pairInfo.set(ck, r), () => pairInfo.delete(ck));
            }
            const info = pairInfo.get(ck);
            if (!info)
                continue;
            if (!info.conflict && !info.dep)
                continue;
            out.push({
                a: a.key,
                b: b.key,
                at: a.tag,
                bt: b.tag,
                files: (info.conflictFiles || files).slice(0, 6),
                nfiles: (info.conflictFiles || files).length,
                zones,
                conflict: info.conflict,
                dep: info.dep,
            });
        }
    return out;
}

export const pairInfo = new Map();

/**
 * Разбор пары веток → { conflict, conflictFiles, dep }. conflict — merge-tree двух веток не сливается чисто.
 * dep — одна ветка добавила файл кода, а добавленные строки другой его импортируют: { first, then, file }; обе стороны
 * используют файлы друг друга — { both: true }. Тесты в расчёт не идут: тест, импортирующий чужой файл, порядка не задаёт.
 */
export async function pairAnalyze(a, b) {
    const res = { conflict: false, conflictFiles: null, dep: null };
    if (a.branch && b.branch) {
        const r = await git(MAIN, ["merge-tree", "--write-tree", "--name-only", a.branch, b.branch], 60000);
        if (!r.ok) {
            res.conflict = true;
            res.conflictFiles = r.out.split("\n").slice(1).filter((l) => l && !/^(Auto-merging|CONFLICT)/.test(l));
        }
    }
    // Файлы с общими именами (index, utils, …) есть в каждой папке: по одному имени импорт не узнать — ищем «папка/имя».
    const GENERIC = /^(index|types?|utils?|route|helpers?|constants?|config)$/;
    const side = async (t) => {
        const mb = (await git(t.path, ["merge-base", "staging", "HEAD"])).out;
        if (!mb)
            return { added: [], plus: "" };
        const [ad, df] = await Promise.all([git(t.path, ["diff", "--name-only", "--diff-filter=A", mb], 60000), git(t.path, ["diff", "-U0", mb], 90000, true)]);
        const added = ad.out.split("\n").filter((f) => /\.(ts|tsx|js|mjs|cjs|vue)$/.test(f) && !/(__tests__|\.spec\.|\.test\.)/.test(f));
        const plus = df.out.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
        return { added, plus };
    };
    const [sa, sb] = await Promise.all([side(a), side(b)]);
    const uses = (added, text) => added.find((f) => {
        const parts = f.replace(/\.(ts|tsx|js|mjs|cjs|vue)$/, "").split("/"), base = parts[parts.length - 1];
        if (GENERIC.test(base)) {
            const tail = parts.slice(-2).join("/");
            return text.includes("/" + tail + "'") || text.includes("/" + tail + '"');
        }
        return new RegExp("[/'\"]" + base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\.(ts|js|vue))?['\"]").test(text);
    });
    const ba = uses(sa.added, sb.plus), ab = uses(sb.added, sa.plus);
    if (ba && !ab)
        res.dep = { first: a.key, then: b.key, file: ba };
    else if (ab && !ba)
        res.dep = { first: b.key, then: a.key, file: ab };
    else if (ab && ba)
        res.dep = { both: true, file: ba };
    return res;
}

/**
 * Записать порядок пары: op "none" — пара не связана (карточка больше не показывается); иначе a вливается после b
 * (a.after += b) в реестре эпиков и в живом слоте. Обратный порядок уже записан — отказ: получился бы цикл.
 */
export function setOrder(a, b, op) {
    const pk = [a, b].sort().join("|");
    if (op === "none") {
        S.orderDismissed[pk] = Date.now();
        saveJson(ORDER_DISMISS_FILE, S.orderDismissed);
        return;
    }
    const eid = epicOfKey(a), reg = loadEpics(), e = reg.epics.find((x) => x.id === eid);
    if (!e)
        throw new Error("нет эпика слота " + a);
    const s = e.slots.find((z) => z.slot === a);
    if (!s || !e.slots.find((z) => z.slot === b))
        throw new Error("нет такого слота");
    const o = e.slots.find((z) => z.slot === b);
    if ((o.after || []).includes(a))
        throw new Error("обратный порядок уже записан: получится цикл");
    s.after = [...new Set([...(s.after || []), b])];
    saveEpics(reg);
    const live = slotOf(a);
    if (live)
        live.after = s.after;
}

// ───────────────────────────── проверочный поезд влива ─────────────────────────────
//
// Поезд проверяет несколько готовых веток вместе: сливает их в отдельной папке поверх нынешнего staging и гоняет гарды
// и регресс тронутых спек. Красный состав делится пополам (с зависимостями), пока не найдутся виновники; зелёный
// состав без виновников разрешает влив (preflight: «гарды зелёные на дереве поезда»), пока не сдвинулись staging и код.
// S.train: { id, keys, status: run|green|fail|stopped, culprits, runs: [{ id, keys, why, fps, staging, status }], green }.

export const TRAIN_FILE = path.join(DATA, "train.json");
export const saveTrain = () => saveJson(TRAIN_FILE, S.train, 1);
export const trainNow = () => S.train;

export const markTrain = (patch) => {
    Object.assign(S.train, patch);
};

export const clearTrain = () => {
    S.train = null;
};

export function loadTrain() {
    S.train = readJson(TRAIN_FILE, null);
}

export function loadOrderDismissed() {
    S.orderDismissed = readJson(ORDER_DISMISS_FILE, {}) || {};
}

export const REG_TRAIN_DIR = path.join(WT, "regress-train"), REG_TRAIN_BRANCH = "dev/regress-train";

/** Цена ветки в составе: конфликт со staging дороже всего, конфликт с другими ветками состава — меньше. */
export function conflictCost(k, keys) {
    const t = snapNow() && snapNow().trees.find((x) => x.key === k);
    let c = t && t.conflict && t.conflict.length ? 100 + t.conflict.length : 0;
    for (const h of (snapNow() && snapNow().orderHints) || [])
        if (h.conflict && (h.a === k || h.b === k) && keys.includes(h.a === k ? h.b : h.a))
            c += 10 + (h.nfiles || 0);
    return c;
}

/**
 * Порядок слияния в поезде: сначала дешёвые по конфликтам, при равенстве — по номеру метки; зависимость (slot.after)
 * всегда раньше зависящей. Цикл зависимостей не вешает: берётся первая оставшаяся.
 */
export function trainOrder(keys) {
    const num = (k) => Number((/\d+/.exec((treeByKey(k) || {}).tag || "") || [99])[0]), left = [...keys].sort((a, b) => conflictCost(a, keys) - conflictCost(b, keys) || num(a) - num(b)), out = [];
    while (left.length) {
        const i = left.findIndex((k) => ((slotOf(k) || {}).after || []).every((d) => !left.includes(d)));
        out.push(...left.splice(i < 0 ? 0 : i, 1));
    }
    return out;
}

/**
 * Ветки, готовые в поезд: есть что вливать, чисто, без конфликта со staging, станции сборки, тестов, гардов, регресса
 * и ревью пройдены. Ветка с невлитой зависимостью вне состава выбывает — и так до неподвижной точки (выбывание одной
 * может лишить зависимости другую).
 */
export function trainCandidates(epic) {
    if (!snapNow())
        return [];
    const ok = (t) =>
        inEpic(t, epic) &&
        t.exists &&
        t.kind === "slot" &&
        !t.readOnly &&
        t.ahead > 0 &&
        !t.dirtyTracked &&
        !(t.verdict && t.verdict.merged) &&
        !(Array.isArray(t.conflict) && t.conflict.length) &&
        (t.stages || [])
            .filter((s) => ["build", "tests", "guards", "regress", "review"].includes(s.id))
            .every((s) => s.done);
    let c = snapNow().trees.filter(ok).map((t) => t.key);
    for (let changed = true; changed;) {
        changed = false;
        for (const k of [...c]) {
            const t = snapNow().trees.find((x) => x.key === k);
            if ((t.deps || []).some((d) => !d.merged && !c.includes(d.key))) {
                c = c.filter((x) => x !== k);
                changed = true;
            }
        }
    }
    return trainOrder(c);
}

/**
 * Регресс состава: задачи регресса всех веток, наборы одной задачи объединены. Разделитель набора зависит от раннера:
 * у jest — «|» (шаблон пути), у остальных — запятая.
 */
export function trainTasks(keys) {
    const acc = new Map();
    for (const k of keys)
        for (const it of ((snapNow() && snapNow().trees.find((x) => x.key === k)) || {}).regress || []) {
            const sep = TASKS[it.task] && TASKS[it.task].parser === "jest" ? "|" : ",";
            const cur = acc.get(it.task);
            acc.set(it.task, cur == null ? it.input || "" : [...new Set([...cur.split(sep), ...(it.input || "").split(sep)])].filter(Boolean).join(sep));
        }
    return [...acc.entries()].map(([task, input]) => ({ task, input }));
}

/** Проверки состава поезда: гарды проекта, затем регресс тронутых спек. */
export const trainChecks = (keys) => [...guardIds().map((task) => ({ task, input: "" })), ...trainTasks(keys).filter((x) => TASKS[x.task])];

/** Команда проверок состава для удалённой машины: все проверки подряд, итог — красный, если упала хоть одна. */
export function trainRemoteCmd(keys) {
    const L = ["rc=0"];
    for (const x of trainChecks(keys))
        L.push("( " + remoteCmdFor(x.task, x.input) + " ) || rc=1");
    L.push("exit $rc");
    return L.join("\n");
}

/**
 * Прогон состава keys: задача раннера, которая готовит папку поезда (нынешний staging + ветки состава по порядку) и
 * гоняет проверки. Отпечатки кода веток и дерево staging запоминаются: по ним trainValid решает, годен ли зелёный итог.
 */
export async function startTrainRun(keys, why) {
    const t0 = keys.map((k) => treeByKey(k)), fps = {}, pins = {};
    const base = await ref(MAIN, "refs/heads/staging");
    const baseTree = base.ok && await git(MAIN, ["rev-parse", base.out + "^{tree}"]);
    if (!base.ok || !oid(base.out) || !baseTree?.ok) throw Error("Не удалось закрепить staging для поезда.");
    for (const t of t0) {
        if (!t) throw Error("Слота состава больше нет.");
        const pin = await actionPin("merge", t.key);
        if (!pin || pin.base !== base.out || t.branch !== pin.branch) throw Error(t.tag + ": состав изменился.");
        fps[t.key] = await codeFp(t.path, true);
        await cleanHead(t.path, pin.branch, pin.source);
        pins[t.key] = pin;
    }
    const steps = [];
    if (!fs.existsSync(path.join(REG_TRAIN_DIR, ".git")))
        steps.push({ cmd: "git", args: ["worktree", "add", "--detach", REG_TRAIN_DIR, base.out], show: "git worktree add regress-train (папка поезда)", cwd: MAIN });
    steps.push({ cmd: "git", args: [...SAFE_GIT, "merge", "--abort"], show: "git merge --abort (если прошлая проба оборвалась посреди слияния)", cwd: REG_TRAIN_DIR, ignore: true });
    steps.push({ cmd: "git", args: [...SAFE_GIT, "checkout", "-q", "--detach", "-f", base.out], show: "git checkout --detach staging (папка поезда = нынешний staging)", cwd: REG_TRAIN_DIR });
    steps.push({ cmd: "git", args: [...SAFE_GIT, "clean", "-fdq"], show: "git clean -fdq (следы прошлого состава)", cwd: REG_TRAIN_DIR, ignore: true });
    // Слияние веток агентов — с выключенными хуками и rerere (SAFE_GIT) и --end-of-options: имя ветки не станет флагом.
    for (const t of t0)
        steps.push({
            cmd: "git",
            args: [
                ...SAFE_GIT,
                "merge",
                "--no-ff",
                "--no-edit",
                "-m",
                trainMergeNote(t.key, t.branch) || "merge: " + t.branch,
                "--end-of-options",
                pins[t.key].source,
            ],
            show: "git merge --no-ff " + t.branch + " (" + t.tag + "; хуки и rerere выключены)",
            cwd: REG_TRAIN_DIR,
            afterSuccess: async (w, job) => {
                const merge = await ref(REG_TRAIN_DIR, "HEAD");
                if (!merge.ok || !oid(merge.out)) throw Error("Не удалось закрепить merge-коммит состава.");
                (job.trainMerges ||= {})[t.branch] = merge.out;
                job.trainHead = merge.out;
            },
        });
    const checks = trainChecks(keys), what = checks.map((x) => x.task + (x.input ? " " + x.input.slice(0, 40) : "")).join("; ") || "проверок нет";
    // Есть удалённые машины — поезд встаёт в дорожку своей первой проверки и берёт место той же очередью, что задачи
    // проекта (runner.pumpRemote): ждёт место, бронирует, снимает бронь в любом исходе. Какое место дали, видно только
    // при запуске, поэтому проверки состава описаны на оба случая: шаг `on: "remote"` идёт на удалённой машине, шаги
    // `on: "here"` — на этой (runner.stepsFor). Без удалённых машин — дорожка ops и только здешние шаги, как раньше.
    const placed = remoteOn() && checks.length > 0;
    if (placed)
        steps.push({ on: "remote", show: "на удалённой машине: гарды и регресс состава (" + what + ")", cwd: REG_TRAIN_DIR,
            js: async (write, job) => {
                const code = await shardApi().slotRun(
                    {
                        jobId: job.id,
                        key: "regress-train",
                        cwd: REG_TRAIN_DIR,
                        cmd: trainRemoteCmd(keys),
                        lane: job.lane,
                        heavy: true,
                    },
                    write,
                    (c) => procs.set(job.id, c),
                    job.runOn,
                );
                procs.delete(job.id);
                if (code)
                    throw new Error("на дереве поезда красное (код " + code + "): падения выше");
            } });
    // здесь: папке поезда нужна та же подготовка, что слоту (зависимости), затем проверки состава; службы этой машины
    // раннер поднимает сам (`services: true`) — только когда прогон идёт здесь
    for (const s of PROJECT.slotPrepare.filter((x) => x.when === "always"))
        steps.push({ on: "here", text: s.run, show: s.run + " (подготовка папки поезда)", cwd: REG_TRAIN_DIR });
    if (checks.length && PROJECT.slotPrepare.some(s=>s.when==="build"))
        steps.push({on:"here",show:"Проверка сборки пакетов поезда",cwd:REG_TRAIN_DIR,js:async (write,job)=>{
            await ensurePackages({dir:REG_TRAIN_DIR,cancelled:()=>!!job.cancelled,run:async step=>{
                write("$ "+step.show+"\n");
                const code=await spawnStep(job,step,write);
                if (code) throw Error("Сборка пакетов поезда не прошла (код "+code+")");
                return code;
            }});
        }});
    for (const x of checks) {
        const st = stepOfTask(TASKS[x.task], REG_TRAIN_DIR, x.input);
        steps.push({ ...st, on: "here", show: st.show + " (" + TASKS[x.task].label + ")" });
    }
    steps.push({ show: "проверки не меняли подготовленный состав", cwd: REG_TRAIN_DIR, js: async (w, job) => {
        const head = await ref(REG_TRAIN_DIR, "HEAD"), st = await git(REG_TRAIN_DIR, ["status", "--porcelain", "--untracked-files=no"]);
        if (!head.ok || head.out !== job.trainHead || !st.ok || st.out) throw Error("Проверки изменили подготовленный состав.");
        job.trainChecked = true;
    } });
    const job = await enqueue({
        treeKey: "orchestrator-staging",
        cwd: MAIN,
        label: "Поезд: " + t0.map((t) => t.tag).join(" + ") + " на staging",
        taskId: "train",
        input: keys.join(","),
        lane: placed ? TASKS[checks[0].task].lane : "ops",
        steps,
        extra: { train: true, affectedPlans: trainTasks(keys), auto: true, by: "поезд влива", services: true },
    });
    S.train.runs.push({ id: job.id, keys, why, fps, pins, base: base.out, staging: baseTree.out, at: Date.now() });
    S.train.status = "run";
    saveTrain();
    logEvent("train.run", { id: job.id, keys, why });
    return job;
}

/** Собрать поезд из готовых веток эпика и запустить прогон всего состава. */
export async function trainStart(epic) {
    const keys = trainCandidates(epic);
    if (keys.length < 1)
        throw new Error("нет готовых веток: поезд собирается из тех, у кого пройдены сборка, тесты, гарды и регресс");
    S.train = { id: "t" + Date.now().toString(36), keys, status: "run", culprits: {}, runs: [], at: Date.now(), epic: epic || null };
    return startTrainRun(keys, "весь состав");
}

/**
 * Итог прогона поезда (раннер зовёт по окончании задачи). Красный состав из одной ветки — виновник; из нескольких —
 * делится пополам, каждая половина с нужными ей зависимостями. Когда все прогоны кончились: зелёный прогон ровно на
 * выживших — поезд зелёный; выжившие уже были красными вместе — ломают друг друга; иначе прогон состава без виновников.
 */
export function trainFinished(job) {
    if (!S.train)
        return;
    const run = S.train.runs.find((r) => r.id === job.id);
    if (!run)
        return;
    // Падение только известных незатронутых спек staging — не вина состава. Красный без упавших спек — состав
    // не слился или не собрался.
    const fails = failingSpecs(job.id).filter((f) => !inheritedRed(job, f)), mergeFail = job.status === "fail" && !failingSpecs(job.id).length;
    run.status = job.status === "ok" || (job.status === "fail" && !mergeFail && !fails.length) ? "ok" : job.cancelled ? "cancelled" : "fail";
    run.fails = fails;
    if (run.status === "cancelled") {
        S.train.status = "stopped";
        return saveTrain();
    }
    const pending = S.train.runs.filter((r) => !r.status);
    if (run.status === "fail") {
        if (run.keys.length === 1)
            S.train.culprits[run.keys[0]] = fails.length ? "красное вместе со staging: " + fails.slice(0, 4).join(", ") : "не вливается или не собирается на staging (см. лог " + job.id + ")";
        else {
            const ord = trainOrder(run.keys), h = Math.ceil(ord.length / 2), A = ord.slice(0, h), B = ord.slice(h);
            const withDeps = (part) => trainOrder([...new Set([...part.flatMap((k) => ((slotOf(k) || {}).after || []).filter((d) => run.keys.includes(d))), ...part])]);
            const hA = withDeps(A), hB = withDeps(B);
            // Половина с зависимостями равна всему составу — деление не сужает поиск и зациклилось бы.
            if (hA.length === run.keys.length || hB.length === run.keys.length) {
                S.train.status = "fail";
                S.train.note = "состав не делится: вагоны связаны зависимостями (" + run.keys.map((k) => treeByKey(k).tag).join(" + ") + "); смотрите лог " + job.id;
                return saveTrain();
            }
            startTrainRun(withDeps(A), "половина " + A.map((k) => treeByKey(k).tag).join("+")).catch(() => { });
            startTrainRun(withDeps(B), "половина " + B.map((k) => treeByKey(k).tag).join("+")).catch(() => { });
            return saveTrain();
        }
    }
    if (pending.length)
        return saveTrain();
    const survivors = S.train.keys.filter((k) => !S.train.culprits[k]);
    const greenFull = S.train.runs.find((r) => r.status === "ok" && survivors.length && r.keys.length === survivors.length && survivors.every((k) => r.keys.includes(k)));
    if (greenFull) {
        S.train.status = "green";
        S.train.green = greenFull.id;
    }
    else if (!survivors.length)
        S.train.status = "fail";
    else if (S.train.runs.some((r) => r.status === "fail" && r.keys.length === survivors.length && survivors.every((k) => r.keys.includes(k)))) {
        S.train.status = "fail";
        S.train.note = "порознь зелёные, вместе красные: " + survivors.map((k) => treeByKey(k).tag).join(" + ") + " — ветки ломают друг друга; нужен порядок (одна после другой) и правка в младшей";
    }
    else {
        startTrainRun(trainOrder(survivors), "состав без виновников").catch(() => { });
        return saveTrain();
    }
    saveTrain();
}

/** Зелёный поезд ещё годен для влива: staging не сдвинулся, код веток состава не менялся с проверки. */
export async function trainValid() {
    if (!S.train || S.train.status !== "green")
        return { ok: false, why: "поезд не зелёный" };
    // Записи прогона может не быть (файл поезда обрезан или правлен руками), слот состава могли удалить: это «не годен»
    // с причиной, а не TypeError посреди влива по кнопке.
    const r = (S.train.runs || []).find((x) => x.id === S.train.green);
    if (!r)
        return { ok: false, why: "прогона зелёного поезда нет в его записи — проверьте поезд заново" };
    if (r.staging !== stagingTreeSha())
        return { ok: false, why: "staging сдвинулся после проверки поезда — проверьте заново" };
    for (const k of r.keys || []) {
        const t = treeByKey(k);
        if (!t)
            return { ok: false, why: k + ": слота состава больше нет — проверьте поезд заново" };
        if (await codeFp(t.path, true) !== (r.fps || {})[k])
            return { ok: false, why: t.tag + ": код менялся после проверки поезда" };
    }
    const job = (jobList() || []).find((j) => j.id === r.id);
    if (!oid(r.base) || !job?.trainChecked || !oid(job.trainHead) || !job.trainMerges ||
        !(await ref(MAIN, "refs/heads/staging")).ok)
        return { ok: false, why: "Нет подтверждённых SHA состава — проверьте поезд заново." };
    for (const k of r.keys || []) {
        const p = r.pins?.[k];
        if (!p || !sameActionPin(p, await actionPin("merge", k)) || !oid(job.trainMerges[p.branch]))
            return { ok: false, why: k + ": состав изменился после проверки поезда." };
    }
    return { ok: true, keys: r.keys, runId: r.id, base: r.base, head: job.trainHead, mergeSha: job.trainMerges };
}

export function trainLandingSteps(v) {
    const verifyPin = async () => {
        await cleanHead(MAIN, "staging", v.base);
        const live = await trainValidForLanding(v.runId);
        if (!live || live.head !== v.head || live.base !== v.base) throw Error("Проверенный состав поезда изменился.");
        await cleanHead(MAIN, "staging", v.base);
    };
    return [{
        cmd: "git", args: ["merge", "--ff-only", v.head], cwd: MAIN, verifyPin, show: "git merge --ff-only " + v.head,
        branches: Object.keys(v.mergeSha),
        afterSuccess: async (w, job) => {
            await cleanHead(MAIN, "staging", v.head);
            job.mergeSha = { ...v.mergeSha };
            for (const [branch, sha] of Object.entries(v.mergeSha)) w("merge-коммит " + branch + ": " + sha + "\n");
        },
    }];
}

async function trainValidForLanding(runId) {
    // Пока merge в очереди, состояние поезда «merging». Сам прогон должен остаться тем же.
    const run = S.train?.runs?.find((r) => r.id === runId), job = (jobList() || []).find((j) => j.id === runId);
    if (S.train?.green !== runId || !run || !job?.trainChecked || !oid(job.trainHead)) return null;
    for (const key of run.keys) {
        const p = run.pins?.[key], t = treeByKey(key);
        if (!p || !t || !sameActionPin(p, await actionPin("merge", key)) || await codeFp(t.path, true) !== run.fps[key]) return null;
    }
    return { base: run.base, head: job.trainHead };
}


export function trainPublic(epic) {
    const cand = trainCandidates(epic);
    return { candidates: cand.map((k) => ({ key: k, tag: (treeByKey(k) || {}).tag })), cur: S.train && { ...S.train, runs: S.train.runs.map((r) => {
                const j = jobList().find((x) => x.id === r.id);
                return { ...r, jobStatus: j && j.status, tags: r.keys.map((k) => (treeByKey(k) || {}).tag) };
            }), culpritTags: Object.fromEntries(Object.entries(S.train.culprits || {}).map(([k, v]) => [(treeByKey(k) || {}).tag || k, v])) } };
}
