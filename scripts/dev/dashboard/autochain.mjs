import { completionDecision, dependencyCycle, suiteRecovered } from "./completion.mjs";
import { acquireEngineer, engineerBusy, exceptionFor, exceptionHold, exceptionMode } from "./orch-exception.mjs";
import { repair } from "./orch-repair.mjs";
import { suiteBatches } from "./case-retry.mjs";
import { technicalState } from "./recovery-rules.mjs";
import { pendingTypeError } from "./check-replay.mjs";
import { proofState } from "./evidence.mjs";
import { dependencyPreviews } from "./dependency-preview.mjs";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { guardedPath } from "./audit-tree.mjs";
import { manualOrch, conflictOnly, verifiedConflict } from "./settings.mjs";
import { budget as tokenBudget } from "./service-usage.mjs";
import { stagingSlot } from "./settings.mjs";
import { conflictPairs, dependencyRoute, followingSlots, dependencyWait } from "./sync-rules.mjs";
import { planReady, checksReady } from "./review-scope.mjs";
import {buildDecision,recentFailure} from "./efficiency.mjs";
import {buildStampOf} from "./fingerprint.mjs";
import { packageCheck, packageReadiness } from "./build-packages.mjs";
import { factory, mask } from "../factory.mjs";
// autochain.mjs — автопоезд: после прогона ставит следующую станцию слота, толкает застрявших, замораживает слот после
// коммита, сужает набор спек до упавших.
//
// Кто зовёт: runner.mjs по окончании задачи (autoTrain), таймер boot.mjs (kickStalled), relay.mjs и http.mjs — постановка
// задачи словом агента, оркестратора или кнопкой (runTask), relay.mjs — подсказка следующей станции слоту (nextHint).
//
// Порядок станций слота (autoChain): сборка → гарды → тесты волны → регресс по тронутым путям → ревью → коммит силами
// агента → автовлив в staging. Гарды раньше
// тестов: они дешевле. Поезд без своего кода (вагон ещё не выдан) — шаг «выдать следующий вагон» (trainStep).
//
// Состояние только в памяти: autoRan — какие станции уже ставились на каком отпечатке кода (ключ «слот|chain|fp|станция»):
// одну станцию на одном коде автопоезд ставит один раз и ждёт её итога, а не гоняет по кругу; chainQuiet — о пропуске
// уже сообщено. runInflight, gateRefused, gateCovered — защита от двойной постановки и память ворот прогона на этом коде.
// Перезапуск сервера всё это сбрасывает — тогда kickStalled снова подталкивает застрявшие слоты.
//
// Ворота перед прогоном (runTaskNow): красные спеки прошлых прогонов дописываются к набору, затем «волна закоммичена —
// дальше проверяет поезд влива», затем runGate из loops.mjs (то же уже прошло или упало на этом коде).
import { guardNeedsFix, waitsForGuardFix, presetSig, reviewStep, reviewAnswered, mergedBranches, stuckMark, stuckSteps, untriedSteps, idleRoute, waitStuckText } from "./idle.mjs";
import { NO_GATE, canonInput, carryRedSpecs, runGate, twoRedGateAct } from "./loops.mjs";
import { drainState } from "./epics.mjs";
import { epicPaused } from "./epic-pause.mjs";
import { jobList } from "./jobs.mjs";
import { returnProof } from "./review-return.mjs";
import { epicAgentOf, modelFor, runtimeNameFor, agents, agentSession, operationHold, push, sendWhenFree, ensureAgent, deliver, rotateSlotIfDue } from "./agents.mjs";
import { issueWagon } from "./trains.mjs";
import { issuedWait, trainNext } from "./train-rules.mjs";
import { DATA, DRY, FINAL, logEvent, readLog, settings } from "./config.mjs";
import { trainWaveOf, PRESETS, TREES, epicSlots, openEpics, orchOfKey, treeByKey } from "./trees.mjs";
import { DIST_TASKS, codeFp, jobFresh } from "./fingerprint.mjs";
import { exists, git, conflictingText } from "./git.mjs";
import { late } from "./late.mjs";
import { REGRESS_CHUNK, SUITE_FAM, curSnapOf, jobCovers, narrowRedRun, onlyStagingRed, realFail, redCarryOf, regexCovers, specsPlan, suiteRunArgs } from "./regress.mjs";
import { PROJECT } from "../slots.mjs";
import { specInput } from "./parsers.mjs";
import { markSyncing, unmarkSyncing, isSyncing, rebuildOne, snapNow } from "./snapshot.mjs";
import { PROJECT_HOOKS, TASKS, stepOfTask } from "./tasks.mjs";
import { slotDecisionOf, waveFinalOf } from "./slot-done.mjs";
import { selfCommitOn } from "./commit-rules.mjs";
import { autoMerge, autoMergeReady, syncBeforeRun, syncDependency } from "./auto-merge.mjs";
import { prompt } from "../prompts.mjs";
import { addOwnerQuestion, ibId, saveInbox, waitsForOwner, inboxCards, ownerAnswers } from "./inbox.mjs";

const { agentCommit, gateFeedback, gateHint, deadlockClear, gateScope, testReqsOf, reqItemStatus, retryDeferredResults } = late("relay.mjs", [
    "agentCommit",
    "gateFeedback",
    "gateHint",
    "deadlockClear",
    "gateScope",
    "testReqsOf",
    "reqItemStatus",
    "retryDeferredResults",
]);
const { reviewCapped, reviewEscalate, reviewStop, startReview } = late("review.mjs", ["reviewCapped", "reviewEscalate", "reviewStop", "startReview"]);
const { enqueue } = late("runner.mjs", ["enqueue"]);
export const runInflight = new Set();

/** Гарды и тесты станций — из конфига проекта. */
const GUARDS = PROJECT.stations.guards, TESTS = PROJECT.stations.tests;

/**
 * Как дописать красные спеки к вводу задачи и что ввод уже покрывает: { join, covered } или ничего.
 * У jest ввод — регулярка путей: спека может быть покрыта шаблоном, не названа по имени.
 */
export function carryJoin(taskId, input) {
    const si = specInput(taskId);
    if (!si)
        return {};
    const t = PROJECT.tasks[taskId];
    return { join: si.add, covered: t && t.parser === "jest" ? (spec) => regexCovers(input, spec) : null };
}

/**
 * Поставить задачу в слот (с воротами) → задача раннера, прошлая задача, которую ворота сочли достаточной, или null.
 * Пока одна и та же постановка (слот, задача, приведённый ввод) идёт — повторная возвращает null: проверки ворот
 * асинхронные (отпечаток кода), и два быстрых вызова иначе поставили бы два одинаковых прогона.
 */
export async function runTask(key, taskId, input, by = "решение слота", more = {}) {
    const ik = key + "|" + JSON.stringify([taskId, canonInput(taskId, input || ""), more.targetMachine]);
    if (runInflight.has(ik))
        return null;
    runInflight.add(ik);
    try {
        return await runTaskNow(key, taskId, input, by, more);
    }
    finally {
        runInflight.delete(ik);
    }
}

// Слот → отпечаток кода, на котором ворота последний раз отказали: автопоезд по нему отличает «отказано воротами»
// от «не поставилось по сбою» (во втором случае отметки станций снимаются, чтобы попробовать снова).
const previews = dependencyPreviews();
const gateRefused = new Map();
export const refusedOnCode = (key, fp) => !!fp && gateRefused.get(key) === fp;
// «слот|задача|ввод» → отпечаток кода, на котором ворота не пустили прогон, потому что тот же уже зелёный.
const gateCovered = new Map();
export const coveredOnCode = (key, task, input, fp) => !!fp && gateCovered.get(key + "|" + task + "|" + (input || "")) === fp;

/**
 * Постановка задачи без защиты от двойного вызова (её даёт runTask). Такая же задача уже в очереди или идёт — вернуть её.
 * Повтор после сбоя окружения (more.envRetryOf) идёт мимо ворот: прогон не состоялся, повторять его — не дублировать.
 */
export async function runTaskNow(key, taskId, input, by, more) {
    if (taskId === "review")
        return startReview(key);
    const tree = treeByKey(key), task = TASKS[taskId];
    if (!tree || !task)
        throw new Error("неизвестный слот или задача");
    if (tree.after?.length && GUARDS.includes(taskId)) {
        const wait = dependencyWait({...tree,deps:snapNow()?.trees.find(x => x.key === key)?.deps});
        if (wait) throw Error(wait);
    }
    let needsDist = false;
    const local = !more.targetMachine || more.targetMachine === "local";
    if (TASKS.build && DIST_TASKS.has(taskId) && taskId!=="build" && !more.force && tree.kind==="slot" && local) {
        const snap=snapNow()?.trees.find(x=>x.key===key);
        if (snap?.buildNeeded || snap?.proofChecks?.some(p => p.task === "build") || jobList().some(j => j.tree === key && j.task === "build" && ["queued","waiting","running"].includes(j.status))) {
            const fp=await codeFp(tree.path,true);
            const decision=buildDecision(snap || tree,fp,buildStampOf(key,tree.path),jobList());
            if (decision!=="ready") {
                logEvent("efficiency.dist",{tree:key,task:taskId,decision});
                if (by === "автопоезд") {
                    if (decision==="build") await runTask(key,"build","",by);
                    return null;
                }
                needsDist = true;
            }
        }
    }
    const dup = jobList().find((j) => j.tree === key && j.task === taskId && j.targetMachine === more.targetMachine &&
        (j.input || "") === (task.input ? input || "" : "") && ["queued", "waiting", "running"].includes(j.status));
    if (dup)
        return dup;
    const missingPackages = needsDist || tree.kind === "slot" && !tree.readOnly && !tree.archived && local &&
        packageCheck(taskId) && !(await packageReadiness({dir:tree.path})).ready;
    // Явная строка «ПРОГНАТЬ» собирает фильтр только из себя: чужие имена прошлого падения не подмешиваем (BL-0213).
    const exact = by === "автопоезд" && more.proofCheck && factory("proof");
    const ownFilterOnly = exact || by === "просьба оркестратора" && !!(task.input && String(input || "").trim());
    if (ownFilterOnly && !exact && !more.envRetryOf && !more.retryOf && !more.force && !more.targetMachine && !NO_GATE.has(taskId)) {
        const fp = await codeFp(tree.path, true);
        const current = snapNow()?.trees.find(x => x.key === key && x.fp === fp);
        const prev = jobList().findLast(j => j.tree === key && j.task === taskId && j.input === input &&
            ["ok", "fail", "interrupted", "cancelled"].includes(j.status));
        if (!missingPackages && fp && (taskId !== "build" || buildStampOf(key,tree.path)?.fp === fp) && prev?.status === "ok" && prev.fpStart === prev.fpEnd &&
            (current ? jobFresh(prev, current) === "ok" : prev.fpEnd === fp && !DIST_TASKS.has(taskId))) {
            logEvent("run.covered", { tree: key, task: taskId, by, id: prev.id, why: "проверено на актуальном коде" });
            return prev;
        }
    }
    if (!more.envRetryOf && !ownFilterOnly) {
        let inp = task.input ? input || "" : "";
        const fp = await codeFp(tree.path, true);
        // Набор расширяется красными спеками прошлого прогона до ворот: ворота видят уже расширенный набор, и прогон
        // одной поправленной спеки не объявит зелёным то, что ещё красно.
        {
            const c = carryRedSpecs({ task: taskId, input: inp, fails: redCarryOf(key, fp), ...carryJoin(taskId, inp) });
            if (c.added.length) {
                inp = c.input;
                input = c.input;
                logEvent("run.carry", { tree: key, task: taskId, by, added: c.added.slice(0, 20).join(",") });
                const a = agents.get(key);
                if (a)
                    push(a, {
                        id: "carry-" + a.rev + Math.random().toString(36).slice(2, 4),
                        t: "status",
                        text:
                            "К «" +
                            task.label +
                            "» (" +
                            by +
                            ") добавлены спеки, красные в прошлом прогоне и ещё не прошедшие: " +
                            c.added.join(", ") +
                            ".",
                    });
            }
        }
        {
            const frozen = !missingPackages && !NO_GATE.has(taskId) && frozenAfterCommit(key, fp, taskId, inp);
            if (frozen) {
                // Повторную постановку того же прогона на том же коде не озвучиваем заново: иначе один отказ идёт
                // десятками (Т1: 16 отказов по сборке за 40 минут) и топит журнал и ленту.
                const gk = key + "|" + fp + "|" + taskId + "|" + inp, seen = (gateBlockedSeen.get(gk) || 0) + 1;
                gateBlockedSeen.set(gk, seen);
                if (seen === 1) {
                    logEvent("gate.blocked", { tree: key, task: taskId, input: inp, by, why: frozen });
                    gateFeedback({ tree: key, task: taskId, input: inp, by, why: frozen, fp });
                }
                else if (seen === 3) {
                    logEvent("gate.repeat", { tree: key, task: taskId, input: inp, by, n: seen, why: String(frozen).slice(0, 200) });
                    const a3 = agents.get(key);
                    if (a3)
                        push(a3, {
                            id: "frz3-" + a3.rev,
                            t: "status",
                            text: "«" + task.label + "» на этом коде ворота отклоняют " + seen + "-й раз: " + frozen + ". Больше не ставлю до смены кода.",
                        });
                }
                gateRefused.set(key, fp);
                const a = agents.get(key);
                if (a && seen === 1)
                    push(a, { id: "frz-" + a.rev, t: "status", text: "Не ставлю «" + task.label + "» (" + by + "): " + frozen + "." });
                return null;
            }
        }
        if(factory("economy") && by==="автопоезд" && !more.force && !more.retryOf){
            const incident=recentFailure(jobList(),key,taskId,inp,fp);
            if(incident){
                logEvent("efficiency.grouped",{tree:key,task:taskId,source:incident.id});
                return null;
            }
        }
        const gate = (x) =>
            runGate({
                jobs: jobList(),
                tree: key,
                task: taskId,
                input: x,
                fp,
                dist: DIST_TASKS.has(taskId),
                missingBuild: missingPackages || taskId === "build" && buildStampOf(key,tree.path)?.fp !== fp,
                covers: (j) => jobCovers(j, { task: taskId, input: x }),
                realFail,
                inherited: (j) => onlyStagingRed(j.id),
                freshOk: (k) => {
                    if (PROJECT.stations.beforeBuild.includes(taskId) || (factory("economy") && taskId==="build" && buildStampOf(key,tree.path)?.fp!==fp)) return false;
                    const tt = snapNow() && snapNow().trees.find((x) => x.key === key);
                    return !!tt && tt.fp === fp && jobFresh(k, tt) === "ok";
                },
            });
        const g = gate(inp);
        if (!g.run) {
            const gk = key + "|" + fp + "|" + taskId + "|" + inp, seen = (gateBlockedSeen.get(gk) || 0) + 1;
            gateBlockedSeen.set(gk, seen);
            const a = agents.get(key);
            if (seen === 1) {
                if (a)
                    push(a, {
                        id: "gate-" + a.rev + Math.random().toString(36).slice(2, 4),
                        t: "status",
                        text: "Не ставлю «" + task.label + (inp ? " " + inp : "") + "» (" + by + "): " + g.why + ".",
                    });
                console.log("ворота прогона:", key, taskId, inp, "—", g.why);
                logEvent("gate.blocked", { tree: key, task: taskId, input: inp, by, why: String(g.why || "").slice(0, 200), job: g.job ? g.job.id : null });
                gateFeedback({ tree: key, task: taskId, input: inp, by, why: String(g.why || ""), fp });
                // Блок «дважды красный» не должен быть тихим: мёртвого агента поднимаем, живому доставляем причину (BL-0208).
                const tr = twoRedGateAct({ why: g.why, agentAlive: !!a && !a.dead });
                if (tr.act === "restart" || (tr.act === "send" && by !== "просьба агента")) {
                    sendWhenFree(key, "[Диспетчерская] Ворота не пустили прогон: " + g.why + ". " + gateHint(String(g.why), key) + " Продолжай правкой кода.");
                    logEvent("gate.agent", { tree: key, task: taskId, act: tr.act, why: tr.why });
                }
            }
            else if (seen === 3) {
                // Тот же отказ на том же коде третий раз: говорим один раз и в журнал, и в ленту — дальше молчим.
                console.log("ворота прогона (повтор " + seen + "):", key, taskId, inp, "—", g.why);
                logEvent("gate.repeat", { tree: key, task: taskId, input: inp, by, n: seen, why: String(g.why || "").slice(0, 200) });
                if (a)
                    push(a, {
                        id: "gate3-" + a.rev,
                        t: "status",
                        text: "«" + task.label + (inp ? " " + inp : "") + "» на этом коде ворота отклоняют " + seen + "-й раз: " + g.why + ". Больше не ставлю до смены кода.",
                    });
            }
            gateRefused.set(key, fp);
            if (g.job && g.job.status === "ok")
                gateCovered.set(key + "|" + taskId + "|" + (inp || ""), fp);
            return g.job;
        }
    }
    let steps;
    if (task.dynamic) {
        steps = await task.dynamic(tree.path);
        if (!steps)
            return null;
    }
    else
        steps = [stepOfTask(task, tree.path, input)];
    // Прогон ставится — серия одинаковых отказов ворот по этой задаче кончилась (детектор тупиков считает подряд).
    try {
        deadlockClear(gateScope(key, taskId, task.input ? input || "" : ""));
    }
    catch { }
    return enqueue({ treeKey: key, cwd: tree.path, label: task.label, taskId, input: task.input ? input : "", lane: task.lane, profile: "auto", steps, extra: { by, auto: true, ...more } });
}

/** Задача, по которой станция считается проверенной на коде («*» — любая задача). */
export const STAGE_TASK = { build: "build", guards: GUARDS[0] || "*", tests: TESTS[0] || "*", regress: "*", review: "review", commit: "commit" };

/** Станции, без которых поезд влива ветку не берёт. */
export const TRAIN_NEEDS = [...PROJECT.stations.beforeBuild, "build", "tests", "guards", "regress", "review"];

/** Станции, которые проверяет задача task (с вводом input; null — любой) у дерева t. */
export function stagesOfTask(t, task, input = null) {
    const same = (x) => x.task === task && (input === null || (x.input || "") === (input || ""));
    const out = [];
    if (task === "build")
        out.push("build");
    if (task === "review")
        out.push("review");
    if (GUARDS.includes(task))
        out.push("guards");
    if ((t.presets || PRESETS[t.key] || []).some(same) || (testReqsOf(t.key) || []).some(same))
        out.push("tests");
    if ((t.regress || []).some(same) || (task === "*" && (t.regress || []).length))
        out.push("regress");
    return out;
}

/**
 * Заморозка после коммита → причина отказа или "". Волна закоммичена (станция «Коммит» пройдена, агент доложил ГОТОВО),
 * папка чистая, код с коммита не менялся, ветка не влита — дальше её проверяет поезд влива, а не новые прогоны в слоте.
 * С задачей держит только повтор уже проверенного на этом коде (прогон начинался на этом отпечатке); новую проверку
 * заморозка не запрещает.
 */
export function frozenAfterCommit(treeKey, fp, task = null, input = null, stage = null) {
    const t = snapNow() && snapNow().trees.find((x) => x.key === treeKey);
    if (!t || !fp || t.fp !== fp || t.dirtyTracked || t.dirtyUntracked || !(t.ahead > 0) || (t.verdict && t.verdict.merged))
        return "";
    if (!((t.stages || []).find((x) => x.id === "commit") || {}).done)
        return "";
    if (!waveFinalOf(t))
        return "";
    // Поезд влива берёт только ветку, у которой станции проверок пройдены (pipeline.trainCandidates), и сам ни ревью, ни
    // тесты волны не ставит. Станция задачи не пройдена — «проверит поезд влива» неправда: задачу надо ставить, иначе
    // ветка стоит без ревью и регресса на нынешнем коде (П3 18:45, Т2 05:45).
    if (task || stage) {
        const open = new Set((t.stages || []).filter((x) => TRAIN_NEEDS.includes(x.id) && !x.done).map((x) => x.id));
        if ((stage ? [stage] : stagesOfTask(t, task, input)).some((x) => open.has(x)))
            return "";
    }
    if (task) {
        const checked = jobList().some(
            (j) =>
                j.tree === treeKey &&
                (task === "*" || j.task === task) &&
                (input === null || (j.input || "") === (input || "")) &&
                ["ok", "fail"].includes(j.status) &&
                // падение из-за окружения (не собрано, нет каталога приложения…) кода не проверило: повтор разрешён,
                // иначе ожидание влива ждёт зелёного, а ворота не дают его получить
                !(j.status === "fail" && !realFail(j)) &&
                j.fpStart === fp,
        );
        if (!checked)
            return "";
    }
    return "волна закоммичена, код с коммита не менялся — проверять дальше будет поезд влива";
}

/**
 * Сузить прогон набора до спек, которые на этом коде красные, устарели или не прогонялись → { runs, n, total },
 * { skip, why } (все спеки уже зелёные) или null (сужать нельзя: снимок отстал, список спек неполный, нужно всё).
 */
export function narrowBySuites(treeKey, task, input, fpNow) {
    const t = snapNow() && snapNow().trees.find((x) => x.key === treeKey);
    if (!t || !t.fp || t.fp !== fpNow)
        return null;
    const e = (t.suites || []).find((x) => x.task === task && (x.input || "") === (input || ""));
    if (!e || !Array.isArray(e.list) || !e.list.length || e.list.length !== e.total)
        return null;
    const need = e.list.filter((x) => ["fail", "stale", "unknown"].includes(x.st));
    if (!need.length)
        return e.state === "ok" ? { skip: true, why: "все " + e.total + " спек набора уже зелёные на этом коде (красное — только известное staging)" } : null;
    if (need.length === e.list.length || !specInput(e.fam))
        return null;
    const names = [...new Set(need.map((x) => x.spec))].sort(), runs = chunkRuns(e.fam, names);
    return runs.length ? { runs, n: names.length, total: e.total } : null;
}

/** Прогоны «только эти спеки» задачи частями по REGRESS_CHUNK; задача без ввода из спек — целиком или ничего. */
function chunkRuns(fam, names) {
    if (!specInput(fam)) return [suiteRunArgs(fam,names)].filter(Boolean);
    return suiteBatches(fam,names,REGRESS_CHUNK,PROJECT_HOOKS.separateSpec)
        .map(batch=>suiteRunArgs(fam,batch)).filter(Boolean);
}

/** Только красные, устаревшие и непрогнанные спеки сьютов вида kind ("tests" | "regress") → { runs, n } или null. */
export function suitesToRun(t, kind) {
    const groups = new Map();
    let n = 0, known = false;
    for (const e of (t.suites || []).filter((x) => x.kind === kind)) {
        known = true;
        for (const x of e.list)
            if (["fail", "stale", "unknown"].includes(x.st)) {
                const g = groups.get(e.fam) || new Set();
                g.add(x.spec);
                groups.set(e.fam, g);
            }
    }
    if (!known || !groups.size)
        return null;
    const runs = [];
    for (const [fam, set] of groups.entries()) {
        n += set.size;
        runs.push(...chunkRuns(fam, [...set].sort()));
    }
    return runs.length ? { runs, n } : null;
}

/**
 * Ставить ли тесты волны. Нет пресетов или быстрый путь — нет; вердикт green — нет; notneeded при всех пресетах
 * зелёных на этом коде — нет (станция пройдена, цепочка идёт дальше); прочие вердикты — да, независимо от прошлых прогонов.
 */
export function testsDue(verdictTests, presetsFresh, fast = false) {
    if (!presetsFresh.length || fast)
        return false;
    if (verdictTests === "green")
        return false;
    if (verdictTests === "notneeded" && presetsFresh.every(Boolean))
        return false;
    return true;
}

/** Автопоезд выключен для одного слота (переключатель на его линии). */
export const autoTrainOffFor = (key) => !!(settings.autoTrainOff && settings.autoTrainOff[key]);

/** Слоты с разовым ручным запуском автопоезда (POST /api/autochain): работает при выключенном settings.autoTrain. */
export const manualChain = new Set();

/** Автопоезд разрешён для слота: глобально включён или запущен вручную для этой волны (если на слоте не выключен). */
export const autoTrainActive = (key) => (!!settings.autoTrain || stagingSlot(settings,key) || manualChain.has(key)) && !autoTrainOffFor(key);

/** Разовый запуск автопоезда по кнопке владельца для одного слота без изменения глобальной settings.autoTrain. */
export function startManualChain(key, why = "кнопка владельца") {
    manualChain.add(key);
    return autoChain(key, why);
}

// Кнопка, таймер и ответ агента могут одновременно выбрать одну станцию.
// Только один вызов должен решать, снимать ли метку ручной цепочки.
const choosingStep = new Map();
/**
 * Один шаг автопоезда по слоту: поставить следующую непройденную станцию (см. шапку модуля). Ставит не больше одной
 * станции; дальше его позовёт итог поставленного прогона. why — причина толчка, попадает в журнал и ленту агента.
 */
export function autoChain(key, why, tries = 0) {
    if (choosingStep.has(key)) return choosingStep.get(key);
    const step = runChainStep(key, why, tries).finally(() => choosingStep.delete(key));
    choosingStep.set(key, step);
    return step;
}

async function runChainStep(key, why, tries) {
    // Метка manualChain живёт ровно пока цепочка активна (поставлен прогон/ревью/коммит или отложен повтор).
    // На любом выходе без нового шага (тупик, нет кода, все станции пройдены, лимит повторов, ошибка) finally её снимает.
    let kept = false;
    try {
        return await autoChainStep(key, why, tries, () => { kept = true; });
    }
    finally {
        if (!kept)
            manualChain.delete(key);
    }
}

async function autoChainStep(key, why, tries, keep) {
    // Перед перезапуском диспетчерской (drainState) новых прогонов не ставим: их пришлось бы снимать.
    if (!autoTrainActive(key) || drainState() || epicPaused(treeByKey(key)?.epic))
        return;
    const tr = treeByKey(key);
    if (!tr || tr.readOnly || /^orchestrator/.test(key) || !exists(tr.path))
        return;
    const ag = agents.get(key), busy = (ag && !ag.dead && ag.busy && !ag.pinging) || jobList().some((j) => j.tree === key && ["running", "queued", "waiting"].includes(j.status));
    // Агент пишет код или идёт прогон — вердикт сейчас про чужой код: ждём (раз в 5 с, до получаса). Пинг агента
    // (pinging) занятостью не считается.
    if (busy || isSyncing(key)) {
        if (tries < 360) {
            keep();
            setTimeout(() => autoChain(key, why, tries + 1).catch((e) => console.error("автопоезд:", e.message)), 5000).unref();
        }
        return;
    }
    // Свежий снимок одного слота: решение о станции — по нынешнему коду, а не по снимку до прогона.
    const t = await rebuildOne(key);
    if (!t || !t.verdict)
        return;
    // Снимок строится асинхронно. За это время могли прийти пауза,
    // ход автора или повтор из очереди восстановления.
    if (!autoTrainActive(key) || drainState() || epicPaused(t.epic) || agents.get(key)?.busy ||
        agentSession(key)?.pausedTurn || operationHold(key) || jobList().some(j=>j.tree===key && LIVE_ST.includes(j.status))) return;
    if (!manualChain.has(key) && technicalState(t,jobList())) return;
    if (issuedWait(t) || engineerHold(t)) return;
    if (epicAgentOf(key).decomposed && !t.verdict.merged && !t.stages?.some(s=>s.id==="review" && s.done) &&
        tokenBudget?.status(t.epic,t.wagon || t.wave).review?.targets?.exhausted) return;
    // Предшественник мог доехать до первого задания зависимого слота.
    if (["ff","merge"].includes(dependencyRoute(t,tr))) return syncDependency(t);
    if (t.train && !t.hasCode)
        return trainStep(t, (st) => chainOnce(key, t, st, why), (x, step) => chainNote(key, t, x, step, why));
    if (t.train && dependencyWait(t)) return;
    if (!t.hasCode)
        return;
    if (dependencyWait(t) && stagingSlot(settings,key)) {
        const route = dependencyRoute(t,tr);
        if (route === "preview" && PROJECT_HOOKS.previewDependencies && !DRY) {
            const deps = t.after.map(k => snapNow()?.trees.find(x => x.key === k));
            if (deps.every(d => d?.fp && d.epic === t.epic && !agents.get(d.key)?.busy && !epicPaused(d.epic) && !autoTrainOffFor(d.key))) {
                await previews.run(t,deps,PROJECT_HOOKS.previewDependencies,
                    event=>{
                        logEvent("dependency.preview",{tree:key,epic:t.epic,fp:t.fp,...event});
                        if (event.retryAt) setTimeout(()=>autoChain(key,"повтор проверки связки")
                            .catch(e=>console.error("автопоезд:",e.message)),Math.max(1,event.retryAt-Date.now())).unref();
                    });
            }
        }
        if (route !== "wait") return;
    }
    if (await syncBeforeRun(t)) return;
    const tag = t.tag || key;
    // Тупик вместо тишины: шаг на этом же коде уже ставили, прогона нет, станция не закрылась. Один честный
    // `chain.stuck` на код и станцию — и сторож перестаёт пинкать (04.12: 178 из 244 пинков не давали шага).
    const noteStuck = (step, whyStuck) => {
        const k = stuckMark(key, t.fp, step, t);
        if (stuckTold.has(k))
            return;
        stuckTold.add(k);
        if (stuckTold.size > 4000)
            stuckTold.clear();
        try { logEvent("chain.stuck", { tree: key, step, why: whyStuck, fp: t.fp }); } catch { /* журнал */ }
        console.log("автопоезд", tag, "(" + why + "): тупик станции «" + step + "» — " + whyStuck);
    };
    const v = t.verdict, once = (stage) => {
        const k = key + "|chain|" + t.fp + "|" + stage + presetSig(t, stage);
        if (autoRan.has(k)) {
            if (!chainQuiet.has(k)) {
                chainQuiet.add(k);
                console.log("автопоезд", tag, "(" + why + "): станцию «" + stage + "» на этом коде уже ставил — жду её итога");
                logEvent("chain.skip", { tree: key, why, step: stage });
                noteStuck(stage, "шаг уже пробовали на этом коде, итога нет");
            }
            return false;
        }
        autoRan.add(k);
        return true;
    };
    const note = (x, step) => {
        console.log("автопоезд", tag, "(" + why + "):", x);
        logEvent("chain.step", { tree: key, why, step, detail: String(x).slice(0, 200) });
        const a = agents.get(key);
        if (a)
            push(a, { id: "ch-" + a.rev + Math.random().toString(36).slice(2, 4), t: "status", text: "Автопоезд (" + why + "): " + x });
    };
    const run = async (task, input, more = {}) => {
        const j = await runTask(key, task, input || "", "автопоезд", more).catch((e) => {
            console.error("автопоезд:", e.message);
            return null;
        });
        if (j)
            keep();
        // Не поставилось и ворота не отказывали (сбой, дубль в полёте) — снять отметки этого кода, иначе станция
        // считалась бы поставленной и автопоезд ждал бы итога, которого не будет.
        if (!j && !refusedOnCode(key, t.fp)) {
            for (const k of [...autoRan])
                if (k.startsWith(key + "|chain|" + t.fp + "|")) {
                    autoRan.delete(k);
                    chainQuiet.delete(k);
                }
        }
        return j;
    };
    /**
     * Прогон ввода по спекам, а не по строке ввода: что уже зелёное на нынешнем коде или уже в работе — не ставим,
     * из набора берём только недостающее. Иначе один и тот же набор уезжал дважды: сужённый список от одной станции
     * и фильтр-пресет от другой (02.12.2026).
     */
    const runPlanned = async (task, input) => {
        const plan = SUITE_FAM[task] ? specsPlan(t, task, input, { cur: await curSnapOf(t).catch(() => null) }) : null;
        if (plan && !plan.todo.length) {
            noteStuck(task, "все спеки этого набора уже зелёные на этом коде");
            return null;
        }
        if (plan && plan.todo.length < plan.all.length) {
            const r = suiteRunArgs(SUITE_FAM[task], plan.todo);
            if (r)
                return run(r.task, r.input);
        }
        return run(task, input);
    };
    if (t.planError) return noteStuck("tests", t.planError);
    let checksOnly = false;
    if (stagingSlot(settings,key) || exceptionMode()) {
        const d = routeDecision(t);
        checksOnly = d.action==="checks";
        if (!checksOnly && d.reason && d.action!=="wait") {
            if (once("hold-"+d.action)) note(d.reason,d.action==="hold" ? "budget-stop" : d.action);
            return;
        }
    }
    for (const task of PROJECT.stations.beforeBuild) {
        if (t.stages?.some(s => s.id === task && s.done)) continue;
        if (task==="typecheck" && !manualChain.has(key) && factory("proof") && !PROJECT.machines.local?.procs) {
            const previous=await pendingTypeError({t,jobs:jobList(),task,steps:[stepOfTask(TASKS[task],tr.path,"")],
                read:readLog,proof:proofState,
                pending:j=>j.resultPending || inboxCards().some(c=>c.kind==="result" && c.tree===key && c.jobs?.includes(j.id))});
            // Сверка полного снимка могла совпасть с началом хода или паузой.
            if (!autoTrainActive(key) || drainState() || epicPaused(t.epic) || agents.get(key)?.busy ||
                agentSession(key)?.pausedTurn || operationHold(key) || jobList().some(j=>j.tree===key && LIVE_ST.includes(j.status))) return;
            if (previous && !manualChain.has(key)) {
                note("Передаю ошибку проверки типов из "+previous.id,"typecheck-return");
                await retryDeferredResults(key);
                return;
            }
        }
        if (!once(task)) return;
        note(TASKS[task].label, task);
        return run(task);
    }
    const rv = (t.stages || []).find((x) => x.id === "review");
    const runReview = async () => {
        // Свежее ревью на этом коде уже есть (вопросы ушли агенту) — новое не ставим, ждём правок.
        if (reviewAnswered(t) || t.review?.pendingFeedback || t.review?.preflightBlock || t.review?.preflightRetryAt>Date.now())
            return;
        // Исчерпание квоты оставляет карточку без платного вызова.
        if (reviewCapped(key, undefined, t)) {
            if (!once("review-cap"))
                return;
            note("исчерпан лимит вызовов ревью", "review-cap");
            reviewEscalate(t);
            return;
        }
        const step = reviewStep(t);
        if (!once(step))
            return;
        note("ревью после проверок", "review");
        const onIncomplete = async (subject,gaps,unchanged) => {
            const active = () => !DRY && !drainState() && !epicPaused(subject.epic) && autoTrainActive(key) &&
                !jobList().some(j=>j.tree===key && !FINAL.includes(j.status)) && !agents.get(key)?.busy;
            const reason = await returnProof(DATA,subject,gaps,{
                prepare: async () => {
                    if (!active()) throw Error("Возврат автору отложен до освобождения слота");
                    const live = agents.get(key);
                    const limits=tokenBudget?.config(subject.epic);
                    const cap = limits?.flash?.turn ?? limits?.turn;
                    if (!live || live.dead) return ensureAgent(key,"",false,true);
                    if (cap && live.ctxTok > cap && !live.pending?.size) return rotateSlotIfDue(live,true);
                    return live;
                },
                current:async () => await unchanged() && active(),
                send:(agent,reason,operationId) => {
                    const wave = subject.wagon || subject.wave;
                    const reply = subject.replyJob ? {findingIds:subject.replyIds,resultJobs:[subject.replyJob],
                        focus:{review:true,requiredIds:subject.replyIds,cards:subject.replyCards}} : {};
                    deliver(agent,prompt("proof-return",{wave,reason}),"results",{operationId,reason:"missing-proof",...reply});
                    logEvent("proof.return",{tree:key,wave,missing:gaps.length,operationId});
                }
            });
            note("До ревью передано автору: "+reason.slice(0,200),"proof-return");
        };
        const r = await startReview(key,false,{onIncomplete}).catch((e) => {
            // Отказ до создания задания не расходует попытку. Сторож повторит после паузы маршрута.
            autoRan.delete(key + "|chain|" + t.fp + "|" + step);
            note("ревью отложено: " + e.message, "review-wait");
            return null;
        });
        if (r)
            keep();
        return r;
    };
    if (factory("proof") && rv && !rv.done && (reviewAnswered(t) || t.review?.pendingFeedback)) return;
    // Отдельное доказательство сборки нужно и при устаревшем dist с зелёной старой сборкой.
    // Дожидаемся его до любых тестов, включая просьбы оркестратора.
    const buildProof = t.proofChecks?.find(p => p.task === "build" && !p.input);
    if (buildProof?.state === "fail") return noteStuck("build","сборка по плану не прошла, нужен разбор ошибки");
    const buildState = TASKS.build ? buildDecision(t,t.fp,buildStampOf(key,tr.path),jobList()) : "ready";
    if (buildState==="failed") return noteStuck("build","сборка на этом коде не прошла, сначала нужен разбор ошибки");
    if (buildState==="pending") return;
    if (buildProof?.state === "none" && v.tests !== "notneeded") {
        const last = jobList().findLast(j => j.tree === key && j.fpEnd === t.fp && (j.factoryEnd || j.audit?.content));
        if (!once("proof-build-" + (last?.factoryEnd || last?.audit?.content || t.fp))) return;
        note("точная сборка по плану перед тестами", "build");
        return run("build", "", {proofCheck:true});
    }
    if (buildState==="build" || (t.buildNeeded && v.build !== "ok")) {
        // После удаления результатов нужна новая попытка даже при неизменном коде.
        const previous = jobList().findLast(j => j.tree === key && j.task === "build" && j.status === "ok");
        if (!once(buildState === "build" && previous ? "build-after-" + previous.id : "build"))
            return;
        if (buildState==="build" && v.build==="ok") logEvent("efficiency.dist",{tree:key,decision:"build"});
        note("сборка", "build");
        return run("build");
    }
    const waiting = dependencyWait(t);
    if (waiting) {
        if (once("after-" + waiting)) note(waiting,"after");
        return;
    }
    if (!["green", "notneeded"].includes(v.guards)) {
        if (guardNeedsFix(t)) return;
        if (!once("guards"))
            return;
        // Гард нужен, только если тронут продуктовый код или спеки приёмки, и только если на этом коде его ещё не было.
        const need = GUARDS.filter((task) => {
            if (!t.prodTouched && !t.accTouched)
                return false;
            const j = [...jobList()].reverse().find((k) => k.tree === key && k.task === task && ["ok", "fail"].includes(k.status));
            return !j || jobFresh(j, t) !== "ok";
        });
        note("гарды: " + (need.length ? need.join(", ") : "уже прогнаны на этом коде или не нужны"), "guards");
        for (const x of need)
            await run(x);
        return;
    }
    const presets = t.presets?.length ? t.presets : t.defaultChecks || PRESETS[key] || [];
    const presetFresh = (pr) => {
        const j = [...jobList()].reverse().find((k) => k.tree === key && k.task === pr.task && (k.input || "") === (pr.input || "") && ["ok", "fail"].includes(k.status));
        return !!j && j.status === "ok" && jobFresh(j, t) === "ok";
    };
    // Просьбы перепрогнать (агент или оркестратор строкой ПРОГНАТЬ): каждую — один раз на этом коде. Гарды и сборка
    // идут своими станциями выше.
    if (v.tests === "requested") {
        const due = (testReqsOf(key) || []).filter((r) => r.task !== "build" && !GUARDS.includes(r.task) && reqItemStatus(key, r, t).status === "todo")
            .filter((r) => {
            const k = key + "|req|" + t.fp + "|" + r.id;
            if (autoRan.has(k))
                return false;
            autoRan.add(k);
            return true;
        });
        if (due.length) {
            note("просьбы перепрогнать: " + due.map((r) => r.task + (r.input ? " " + r.input : "")).join(", "), "tests");
            for (const r of due) {
                if (r.targetMachine)
                    await runTask(key, r.task, r.input || "", "просьба оркестратора", { targetMachine: r.targetMachine });
                else
                    await runPlanned(r.task, r.input);
            }
            return;
        }
    }
    const proofs = (t.proofChecks || []).filter(p => p.state === "none");
    if (proofs.length && v.tests !== "notneeded" && !t.planError) {
        if (!once("proof-" + JSON.stringify(proofs))) return;
        for (const p of proofs) {
            note("точный прогон по плану — " + p.task + (p.input ? "=" + p.input : ""), "tests");
            await run(p.task, p.input, {proofCheck:true});
        }
        return;
    }
    if (t.proofChecks?.some(p => p.state === "fail")) return;
    if (testsDue(v.tests, presets.map(presetFresh), !!t.specOnly && v.tests === "notneeded")) {
        if (!once("tests"))
            return;
        // Пресеты задач без учёта спек (не семейство сьютов) сузить нельзя — они идут целиком, если не зелёные на этом коде.
        const loose = presets.filter(p => !presetFresh(p) && (!SUITE_FAM[p.task] ||
            (TASKS[p.task]?.input && !specInput(p.task)) || !(t.suites || []).some(e =>
                e.kind === "tests" && e.task === p.task && (e.input || "") === (p.input || ""))));
        const part = suitesToRun(t, "tests");
        if (part) {
            note("тесты волны, только красные и задетые правкой сьюты: " + part.n + (loose.length ? " + " + loose.map((p) => p.task + (p.input ? "=" + p.input : "")).join(", ") : ""), "tests");
            for (const x of part.runs)
                await runPlanned(x.task, x.input);
            for (const p of loose)
                await runPlanned(p.task, p.input);
            return;
        }
        note("тесты волны", "tests");
        for (const p of presets)
            if (SUITE_FAM[p.task] || !presetFresh(p)) await runPlanned(p.task, p.input);
        return;
    }
    // Тесты не ставятся, а станция «Тесты» не закрыта — это тупик, а не повод молчать: назвать причину один раз.
    const tst = (t.stages || []).find((x) => x.id === "tests");
    if (tst && !tst.done)
        noteStuck("tests", v.tests === "green" ? "тесты на этом коде зелёные, но станция не отметилась" : "ставить нечего: пресетов нет или просьба без пунктов");
    if (checksOnly) return;
    // Сначала регресс. Его исправления меняют снимок и обесценивают платное ревью.
    if (factory("proof") && rv && !rv.done && !planReady(t)) return;
    if (!["green", "notneeded"].includes(v.regress) && (t.regress || []).length) {
        if (!once("regress"))
            return;
        // План станции уже учитывает широкие изменения, в том числе до коммита.
        logEvent("regress.auto", { tree:key, wave:t.wagon || t.wave, fp:t.fp, tasks:t.regress.length });
        const part = suitesToRun(t, "regress");
        if (part) {
            note("регресс, только красные и задетые правкой сьюты: " + part.n, "regress");
            for (const x of part.runs)
                await run(x.task, x.input);
            // задачи регресса без учёта спек (их нет среди сьютов) — целиком
            for (const y of t.regress.filter(
                (r) =>
                    !["ok", "inherited", "run"].includes(r.status) &&
                    ((TASKS[r.task]?.input && !specInput(r.task)) || !(t.suites || []).some(
                        (e) => e.kind === "regress" && e.task === r.task && (e.input || "") === (r.input || ""),
                    )),
            ))
                await run(y.task, y.input || "");
            return;
        }
        note("регресс", "regress");
        for (const x of t.regress.filter((y) => !["ok", "inherited", "run"].includes(y.status))) {
            const nr = x.status === "fail" ? narrowRedRun(t.key, x.task, { input: x.input || "" }) : null;
            if (nr) {
                note("регресс: только упавшие спеки (" + nr.specs.length + ") красного прогона " + nr.from, "regress");
                await run(nr.task, nr.input);
                continue;
            }
            await run(x.task, x.input);
        }
        return;
    }
    if (rv && !rv.done) {
        if (factory("proof") && !strictReviewDue(v,rv,true,t.proofChecks)) return;
        return runReview();
    }
    // Коммит силами агента — один раз на этом коде: если после него в папке всё ещё есть правки, повтор не поможет.
    const commitTried = jobList().some((j) => j.tree === key && j.task === "commit" && FINAL.includes(j.status) && j.fpStart && j.fpStart === t.fp);
    if (
        rv &&
        rv.done &&
        !t.stages.some(s => TRAIN_NEEDS.includes(s.id) && !s.done) &&
        (settings.autoCommit !== false || stagingSlot(settings,t.key)) &&
        !commitTried &&
        (t.dirtyTracked || t.dirtyUntracked) &&
        !(t.verdict && t.verdict.merged) &&
        !jobList().some((j) => j.tree === key && j.task === "commit" && !FINAL.includes(j.status))
    ) {
        if (!once("commit")) return;
        note("коммит: гарды, тесты, ревью «ЗА» и регресс зелёные, запускаю коммит", "commit");
        const r = await agentCommit(key, { fp: t.fp, wagon: t.wagon }).catch((e) => {
            console.error("автопоезд, коммит:", e.message);
            return null;
        });
        if (r && r.code === 200 && r.body && r.body.job)
            keep();
        return r;
    }
    // Все станции пройдены и папка чистая — автовлив сам проверит свои условия (auto-merge.mjs).
    const am = await autoMerge(key, why).catch((e) => ({ ok: false, why: e.message }));
    if (am.ok)
        note("автовлив в staging: " + am.why, "merge");
}

export { presetSig };

const chainOnce = (key, t, stage, why) => {
    const k = key + "|chain|" + t.fp + "|" + stage + presetSig(t, stage);
    if (autoRan.has(k)) {
        if (!chainQuiet.has(k)) {
            chainQuiet.add(k);
            logEvent("chain.skip", { tree: key, why, step: stage });
        }
        return false;
    }
    autoRan.add(k);
    return true;
};

const chainNote = (key, t, x, step, why) => {
    console.log("автопоезд", t.tag || key, "(" + why + "):", x);
    logEvent("chain.step", { tree: key, why, step, detail: String(x).slice(0, 200) });
    const a = agents.get(key);
    if (a)
        push(a, { id: "ch-" + a.rev + Math.random().toString(36).slice(2, 4), t: "status", text: "Автопоезд (" + why + "): " + x });
};

/**
 * Шаг поезда без своего кода: выдать агенту следующий вагон, если правило поезда (trainNext) велит. Выдача не удалась —
 * отметка снимается, чтобы следующий толчок попробовал снова.
 */
async function trainStep(t, once, note) {
    const nx = trainNext(t);
    if (!nx.act)
        return;
    if (!once("wagon-" + t.current))
        return;
    const r = await issueWagon(t, t.current, { by: "автопоезд" });
    note(r.why, "wagon");
    if (!r.ok)
        for (const k of [...autoRan])
            if (k.endsWith("|wagon-" + t.current) && k.startsWith(t.key + "|chain|"))
                autoRan.delete(k);
}

export const autoRan = new Set()
/** «дерево|stuck|отпечаток|станция»: о тупике уже сказали один раз — пинки каждые 3 мин не повторяем. */
export const stuckTold = new Set()
/** «дерево|отпечаток|задача|ввод» → сколько раз ворота отклоняли этот прогон: повторный отказ не шумит событиями. */
const gateBlockedSeen = new Map();
const LIVE_ST = ["queued", "waiting", "running"];
export const chainQuiet = new Set();

/**
 * Задачи для состояния страницы: последние 40, все незаконченные и последние значимые для станций каждого дерева
 * (сборка, гарды, ревью, пресеты, регресс) и гарды staging — даже если они старше хвоста списка.
 */
export function jobsForState() {
    const out = new Set(jobList().slice(-40));
    for (const j of jobList())
        if (!FINAL.includes(j.status))
            out.add(j);
    const lastOf = (tree, task, input) => {
        for (let i = jobList().length - 1; i >= 0; i--) {
            const j = jobList()[i];
            if (j.tree === tree && j.task === task && (input == null || (j.input || "") === input) && ["ok", "fail", "skipped"].includes(j.status))
                return j;
        }
        return null;
    };
    for (const t of (snapNow() ? snapNow().trees : TREES)) {
        const pairs = [["build", null], ...GUARDS.map((g) => [g, null]), ["review", null], ...(t.presets || PRESETS[t.key] || []).map((p) => [p.task, p.input || ""])];
        for (const [task, input] of pairs) {
            const j = lastOf(t.key, task, input);
            if (j)
                out.add(j);
        }
        for (const r of t.regress || []) {
            const j = r.jobId && jobList().find((x) => x.id === r.jobId);
            if (j)
                out.add(j);
        }
        if (t.review && t.review.jobId) {
            const j = jobList().find((x) => x.id === t.review.jobId);
            if (j)
                out.add(j);
        }
    }
    {
        for (const g of GUARDS) {
            const j = lastOf("orchestrator-staging", g, null);
            if (j)
                out.add(j);
        }
    }
    return jobList().filter((j) => out.has(j));
}

// Причина толчка для журнала и автопоезда. Название станции бывает не у всех (станция без label в снимке): тогда — её id,
// иначе в причину попадало «undefined».
export const kickWhy = (why, stage) => why + ": поезд стоял на «" + (stage.label || stage.id) + "»";

/**
 * Толчок застрявшим (таймер и события): слоты с непройденными станциями, где ничего не идёт, агент свободен и есть
 * шаг, который автопоезд на этом коде ещё не пробовал. Толчки разнесены по 20 с, чтобы не поднять все прогоны разом.
 */
export function kickStalled(why, epic = "") {
    if (DRY || drainState() || (!settings.autoTrain && !settings.stagingSlots?.length) || !snapNow() || !openEpics().length)
        return;
    autoMergeReady(why, epic).catch((e) => console.error("автовлив:", e.message));
    let i = 0;
    for (const x of epicSlots().filter((z) => !z.archived && (!epic || z.__epic === epic))) {
        // 04.12: эпик на паузе — автопоезд его слотов не толкает вовсе (иначе каждые 3 мин в очередь падают
        // прогоны, которые сторож паузы тут же снимает: шум в журнале и пустые карточки)
        if (epicPaused(x.__epic) || !autoTrainActive(x.slot))
            continue;
        const t = snapNow().trees.find((z) => z.key === x.slot);
        // Синхронизация не зависит от того, успел ли агент сделать первую правку.
        if (t && ["ff","merge"].includes(dependencyRoute(t,treeByKey(x.slot)))) {
            if (!agents.get(x.slot)?.busy && !jobList().some(j=>j.tree===x.slot && LIVE_ST.includes(j.status)))
                autoChain(x.slot,"готов предшественник").catch(e=>console.error("синхронизация зависимости:",e.message));
            continue;
        }
        if (t && t.exists && t.train && !t.hasCode) {
            const nx = trainNext(t);
            if (nx.act && !autoRan.has(x.slot + "|chain|" + t.fp + "|wagon-" + t.current) && !jobList().some((j) => j.tree === x.slot && ["running", "queued", "waiting"].includes(j.status))) {
                logEvent("chain.kick", { tree: x.slot, why: why + ": поезд — " + nx.why });
                setTimeout(() => autoChain(x.slot, why + ": " + nx.why).catch((e) => console.error("толчок поезда:", e.message)), (i++) * 20000);
            }
            continue;
        }
        if (!t || !t.exists || t.readOnly || !t.hasCode || (t.verdict && t.verdict.merged) ||
            agentSession(x.slot)?.pausedTurn || technicalState(t,jobList()))
            continue;
        const need = pendingStations(t);
        if (!need.length) continue;
        if (jobList().some((j) => j.tree === x.slot && ['running', 'queued', 'waiting'].includes(j.status)))
            continue;
        if (agents.get(x.slot)?.busy || choosingStep.has(x.slot) || isSyncing(x.slot))
            continue;
        if (waitsForGuardFix(t,need.map(s=>s.id),PROJECT.stations.beforeBuild) || issuedWait(t) ||
            t.train && dependencyWait(t) || operationHold(x.slot) || engineerHold(t)) continue;
        // О тупике уже сказали (`chain.stuck`): пинок каждые 3 минуты ничего не меняет, только шумит.
        if (stuckSteps(need, { key: x.slot, fp: t.fp, stuck: stuckTold, tree:t }).length)
            continue;
        const commitTried = jobList().some((j) => j.tree === x.slot && j.task === 'commit' && FINAL.includes(j.status) && j.fpStart && j.fpStart === t.fp);
        if (!untriedSteps({ ...t, key: x.slot }, need.map((s) => s.id), autoRan, { presets: (t.presets || PRESETS[x.slot] || []).length, commitTried }).length)
            continue;
        // Те же ограничения, что в autoChain. Синхронизация уже проверена выше.
        if (stagingSlot(settings,x.slot) && automaticHold(t)) continue;
        const w = kickWhy(why, need[0]);
        logEvent("chain.kick", { tree: x.slot, why: w });
        setTimeout(() => autoChain(x.slot, w).catch((e) => console.error('толчок поезда:', e.message)), (i++) * 20000);
    }
}

// Слот → что уже пробовали по тупику ожидания («<fp>|chain», «<fp>|orch»): один шаг на один код ветки.
// Замороженную после коммита станцию забирает поезд влива. Готовая ветка может ждать разрешения сколько угодно.
function pendingStations(t) {
    const need = (t.stages || []).filter(s => TRAIN_NEEDS.includes(s.id) && !s.done);
    if (!need.length && (settings.autoCommit !== false || stagingSlot(settings,t.key)) && (t.dirtyTracked || t.dirtyUntracked) && t.stages?.some(s => s.id === "review" && s.done))
        need.push({ id: "commit", label: "Коммит" });
    return need.filter(s => !frozenAfterCommit(t.key, t.fp, STAGE_TASK[s.id] || s.id, null, s.id));
}

const waitTried = new Map();

/**
 * Тупик «агент ждёт, а ждать нечего» (idle.mjs waitStuckAct): свободный агент слота сказал ЖДУ/ПЕРЕПРОГОН, а по ветке ничего
 * не идёт. Первый шаг — снять отметки автопоезда «станция на этом коде уже ставилась» (её задачи давно кончились) и толкнуть
 * автопоезд: он поставит недостающие станции. Второй, если и после него тихо, — письмо оркестратору с причиной.
 */
export { verifyEditedSlot } from "./completion.mjs";

// Без явной квоты в журнале бюджета остаётся общий предел числа ревью из истории волны.
function automaticBalance(t) {
    const b=tokenBudget?.status(t.epic,t.wagon || t.wave);
    if (exceptionMode() && b?.review && !b.review.capped && reviewCapped(t.key,jobList(),t,undefined,b)) b.review.capped=true;
    return b;
}

// Один ответ для пульта, таймера и автопоезда. Синхронизация и предварительная
// проверка связки выполняются до ожидания зависимости.
export function routeDecision(t,balance=automaticBalance(t)) {
    const question=inboxCards().find(c=>waitsForOwner(c,t.key) && (!c.wave || c.tree!==t.key || c.wave===(t.wagon || t.wave)?.toUpperCase()));
    const cycle=dependencyCycle(t,snapNow()?.trees,question?.proofNeeds);
    const stop=reviewStop(t,balance);
    return completionDecision({t,balance,stop,question,cycle,engineer:engineerHold(t),wait:issuedWait(t) || dependencyWait(t)});
}

export function automaticHold(t) {
    if (!t) return "";
    const hold=operationHold(t.key);
    if (hold) return hold;
    if (t.review?.preflightBlock) return t.review.preflightBlock;
    if (t.review?.preflightRetryAt>Date.now()) return "Ожидается повтор подготовки ревью";
    try {
        const d=routeDecision(t);
        return d.action==="checks" ? "" : d.reason;
    } catch (e) {
        return "Не удалось сверить допуск к ревью: "+e.message;
    }
}

export function waitWatch(now = Date.now()) {
    if (DRY || !snapNow() || drainState() || settings.idleWatch===false)
        return [];
    const out = [];
    for (const x of epicSlots().filter((z) => !z.archived)) {
        // 04.12: на паузе молчание агента — не тупик, а норма: работа остановлена намеренно. Иначе сторож каждые
        // несколько минут пишет «тупик ожидания» и зовёт оркестратора (тот тоже на паузе и не отвечает).
        if (epicPaused(x.__epic) || !autoTrainActive(x.slot))
            continue;
        const t = snapNow().trees.find((z) => z.key === x.slot), a = agents.get(x.slot);
        const mine = jobList().filter((j) => j.tree === x.slot || (j.task === "merge" && j.slot === x.slot));
        if (!t?.fp || !t.hasCode || agentSession(x.slot)?.pausedTurn || technicalState(t,jobList())) continue;
        const open = pendingStations(t);
        if (waitsForGuardFix(t,open.map(s=>s.id),PROJECT.stations.beforeBuild) && !t.conflict?.length) {
            waitTried.delete(x.slot);
            continue;
        }
        if (!open.length && !t.conflict?.length) {
            waitTried.delete(x.slot);
            continue;
        }
        const scope = JSON.stringify([t.wagon || t.wave, t.fp, t.reviewScope, t.reviewDocs, t.review?.jobId, open.map(s => s.id), t.conflict]);
        const prev = waitTried.get(x.slot);
        const attempt = prev?.scope === scope ? prev : null;
        const d = idleRoute({
            t, dec: slotDecisionOf(x.slot), now,
            busy: isSyncing(x.slot) || choosingStep.has(x.slot) || !!(a && !a.dead && (a.busy || a.operation || a.switching || a.pending?.size)),
            live: mine.some((j) => LIVE_ST.includes(j.status)) || runInflight.size > 0 && [...runInflight].some((k) => k.startsWith(x.slot + "|")),
            ownerQ: inboxCards().some((c) => waitsForOwner(c, x.slot)),
            lastJobEnd: Math.max(a?.lastTurn?.at || 0, ...mine.map((j) => j.endedAt || 0)),
            tried: attempt?.mark || "",
            notifiedAt: attempt?.at,
            orchBusy: !!agents.get(orchOfKey(x.slot))?.busy || inboxCards().some(c => waitsForOwner(c, orchOfKey(x.slot))),
            // Молчащего агента (без объявленного «ЖДУ») тоже считаем тупиком: иначе обрыв хода никто не заметит.
            silentOk: true,
        }, {blocked:!!automaticHold(t)});
        if (!d.act)
            continue;
        waitTried.set(x.slot, { scope, mark: t.fp + "|" + d.act, at: now });
        logEvent("wait.stuck", { tree: x.slot, act: d.act, why: d.why.slice(0, 200) });
        if (d.act === "chain") {
            for (const k of [...autoRan])
                if (t.review?.preflightRetryAt ? k===x.slot+"|chain|"+t.fp+"|"+reviewStep(t) :
                    k.startsWith(x.slot + "|chain|" + t.fp + "|") && !/\|(review-cap|commit)$/.test(k)) {
                    autoRan.delete(k);
                    chainQuiet.delete(k);
                }
            autoChain(x.slot, "тупик ожидания: " + d.why).catch((e) => console.error("тупик ожидания:", e.message));
        }
        else {
            const orch = orchOfKey(x.slot);
            if (orch && !manualOrch())
                sendWhenFree(orch, waitStuckText({ tag: t.tag || x.tag, key: x.slot, why: d.why, open, conflict: Array.isArray(t.conflict) ? t.conflict : [] }));
        }
        out.push({ key: x.slot, act: d.act });
    }
    return out;
}

/**
 * Итог задачи раннера → следующий шаг автопоезда. Красный прогон цепочку не двигает (его разбирает агент), кроме
 * красного только по известному красному staging — это не вина слота.
 */
export async function autoTrain(done) {
    try {
        const okStatus = done.status === "ok" || (done.status === "fail" && onlyStagingRed(done.id));
        if (!okStatus) {
            if (done.tree)
                manualChain.delete(done.tree);
            return;
        }
        // Влив в staging: у остальных слотов сдвинулась база (регресс, конфликты). Пауза 10 с — дать снимку увидеть новый
        // staging, затем толкнуть влитые ветки (поезд — следующий вагон) и проверить готовых к автовливу.
        if (done.task === "merge" && done.status === "ok") {
            const branches = new Set(mergedBranches(done));
            const keys = ((snapNow() && snapNow().trees) || []).filter((t) => branches.has(t.branch)).map((t) => t.key);
            for (const k of keys)
                manualChain.delete(k);
            if (!settings.autoTrain && !settings.stagingSlots?.length)
                return;
            const following = followingSlots(snapNow()?.trees || [], branches);
            setTimeout(() => {
                for (const k of following)
                    autoChain(k, "после влива " + done.id).catch((e) => console.error("автопоезд после влива:", e.message));
                autoMergeReady("после влива " + done.id).catch(() => { });
            }, 10000);
            return;
        }
        const tr = treeByKey(done.tree);
        if (!tr || /^orchestrator/.test(tr.key) || tr.readOnly || !autoTrainActive(tr.key)) {
            if (done.tree)
                manualChain.delete(done.tree);
            return;
        }
        // Быстрый прогон мог завершиться ещё до возврата из постановки.
        // Его итог требует нового снимка даже при совпадении по времени.
        if (choosingStep.has(tr.key)) await choosingStep.get(tr.key);
        await autoChain(tr.key, "после " + done.id);
    }
    catch (e) {
        if (done && done.tree)
            manualChain.delete(done.tree);
        console.error("автопоезд:", e.message);
    }
}

/**
 * Подсказка слоту «следующая станция» в конце итогов прогонов (prompt.mjs resultsMessage). Красная станция — пусто:
 * сначала её разбор агентом. Тексты станции «Коммит» — scripts/dev/prompts/station-commit*.md.
 */
export function strictReviewDue(v, rv, strict, proofs) {
    return !!(strict && rv && !rv.done && checksReady({verdict:v,proofChecks:proofs}));
}

export function nextHint(t) {
    const v = t && t.verdict;
    if (!v)
        return "";
    if (t.planError && !v.merged) return t.planError;
    if (dependencyWait(t)) return dependencyWait(t);
    const auto = t && t.key ? autoTrainActive(t.key) : !!settings.autoTrain;
    const self = auto ? ": дашборд запустит сам и пришлёт результат, ты не запускай." : ": запустит владелец.";
    const okB = v.build === "ok" || v.build === "notneeded", okG = v.guards === "green" || v.guards === "notneeded";
    const okR = v.regress === "green" || v.regress === "notneeded", rv = (t.stages || []).find((x) => x.id === "review"), okRv = !rv || rv.done;
    if (strictReviewDue(v, rv, factory("proof"), t.proofChecks) && PROJECT.stations.beforeBuild.every(id => t.stages?.find(s => s.id === id)?.done !== false))
        return reviewAnswered(t) ? "На ревью есть замечания. Ждём правок." : "Следующая станция: независимое ревью после проверок" + self;
    if (!okB)
        return "";
    if (!okG)
        return v.guards === "fail"
            ? ""
            : "Сборка зелёная. Следующая станция: гарды" +
                  (GUARDS.length
                      ? " (" + GUARDS.map((g) => (PROJECT.tasks[g] || {}).label || g).join(", ") + ")"
                      : "") +
                  " — раньше тестов, они дешевле" +
                  self;
    if (!["green","notneeded"].includes(v.tests))
        return v.tests === "fail" ? "" : "Гарды зелёные. Следующая станция: тесты волны" + self;
    if (!okR)
        return (
            "Гарды и тесты волны пройдены. Следующая станция: регресс — соседи по тронутым путям (" +
            (t.regress || []).map((x) => x.label + (x.input ? " " + x.input : "")).join("; ") +
            ")" +
            self +
            (v.regress === "fail" ? " Регресс КРАСНЫЙ: разберись, твоя ли это поломка." : "")
        );
    if (!okRv) return "Проверки пройдены. Следующая станция — независимое ревью" + self;
    if (factory("sandbox")) return prompt("factory-commit");
    if (selfCommitOn(settings))
        return prompt("station-commit-self", { wave: t.wagon || (t.wave ? String(t.wave).toUpperCase() : "WV-NNNN") });
    return prompt("station-commit", { auto: auto && (settings.autoCommit !== false || stagingSlot(settings,t.key)) ? " — автопоезд поставит его сам" : "" });
}

// Автоматический запрос оркестратору допускается только по воспроизводимому конфликту.
// Отпечаток спорного содержимого переживает рестарт и не зависит от посторонних правок.
const collisionDigest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function fileVersion(dir,file) {
    // В macOS временный каталог может быть ссылкой. Сравниваем пути внутри реального корня.
    const root=await fs.promises.realpath(dir).catch(()=>null);
    if (!root || /[\\:]/.test(file)) return;
    const name=path.resolve(root,file);
    if (path.relative(root,name).split(path.sep).join("/")!==file) return;
    try {
        if (await fs.promises.realpath(name)!==name) return;
        const st=await fs.promises.stat(name);
        if (st.isFile() && st.size<=512000) return await fs.promises.readFile(name,"utf8");
    } catch (e) { if (e.code==="ENOENT") return null; }
}
export async function inspectCollision(a,b,files) {
    const other=b?.branch || "staging";
    const base=await git(a.path,["merge-base","HEAD",other]);
    if (!base.ok || !/^[a-f0-9]{40,64}$/.test(base.out)) return [];
    const result=[];
    for (const file of [...new Set(files)].sort()) {
        if (!file || guardedPath(file) || /[\0-\x1f]|^\/|(^|\/)\.\.(\/|$)/.test(file)) continue;
        const original=await git(a.path,["show",base.out+":"+file],15000,true);
        if (!original.ok) {
            const exists=await git(a.path,["--literal-pathspecs","ls-tree",base.out,"--",file]);
            if (!exists.ok || exists.out) continue;
        }
        const before=original.ok ? original.out : null;
        const left=await fileVersion(a.path,file);
        const remote=b ? null : await git(a.path,["show","staging:"+file],15000,true);
        if (remote && !remote.ok) {
            const exists=await git(a.path,["--literal-pathspecs","ls-tree","staging","--",file]);
            if (!exists.ok || exists.out) continue;
        }
        const right=b ? await fileVersion(b.path,file) : remote.ok ? remote.out : null;
        if ([left,right].includes(undefined) || left===right || left===before || right===before) continue;
        if ([before,left,right].some(v=>v && (v.includes("\0") || v.includes("\ufffd") || v.length>512000))) continue;
        if (left!==null && right!==null && before!==null && !await conflictingText(before,left,right)) continue;
        const lines=String(before || "").split("\n");
        const excerpt = text => {
            if (text===null) return "(удалён)";
            const next=text.split("\n"), i=Math.max(0,next.findIndex((line,n)=>lines[n]!==line));
            return next.slice(Math.max(0,i-1),i+4).join("\n").slice(0,480);
        };
        result.push({file,digest:collisionDigest([file,before,left,right]),left:excerpt(left),right:excerpt(right)});
    }
    return result;
}

const checkTasks=new Set([...PROJECT.stations.beforeBuild,...GUARDS,...TESTS,"build"]);
const {save:saveRepair}=late("runner.mjs",["save"]);
function pendingException(t) {
    if (!exceptionMode() || !t || DRY || epicAgentOf(t.key).decomposed) return;
    const issue=exceptionFor(t,jobList(),checkTasks);
    if (issue?.kind==="regression") {
        issue.jobs=issue.jobs.filter(j=>!onlyStagingRed(j.id) && !suiteRecovered(t,j,jobList()));
        if (!issue.jobs.length) return;
    }
    return issue;
}

function engineerHold(t) {
    if (!exceptionMode()) return "";
    if (engineerBusy(t.key)) return "Оркестратор исправляет слот";
    if (inboxCards().some(c=>c.exceptionFp===t.fp && c.tree===t.key && waitsForOwner(c,t.key))) return "Исключение ждёт решения владельца";
    return pendingException(t) ? "Замечания ждут разбора оркестратором" : "";
}

function freeForRepair(t,key) {
    const free=k=>{
        const a=agents.get(k);
        return !a?.busy && !a?.pending?.size && !a?.switching && !a?.protecting && !a?.operation && !a?.tokenHold && !agentSession(k)?.pausedTurn;
    };
    return key && !drainState() && !epicPaused(t.epic) && (settings.autoTrain || stagingSlot(settings,t.key)) && !autoTrainOffFor(t.key) &&
        t.fp && (t.wagon || t.wave) && t.hasCode && !t.readOnly && t.exists && !t.archived && !t.verdict?.merged && !t.planError &&
        t.branch && t.branch===t.plannedBranch && !issuedWait(t) && !dependencyWait(t) && free(t.key) && free(key) &&
        !inboxCards().some(c=>waitsForOwner(c,t.key) || waitsForOwner(c,key)) &&
        !jobList().some(j=>(j.tree===t.key || j.slot===t.key) && !FINAL.includes(j.status));
}

async function handleException(t,issue,verifyConflict) {
    const key=orchOfKey(t.key), wave=t.wagon || t.wave;
    if (!freeForRepair(t,key) || isSyncing(t.key) || choosingStep.has(t.key) || engineerBusy(key)) return;
    const release=acquireEngineer(t.key,key,issue.cards);
    markSyncing(t.key);
    const current=()=>{
        const live=snapNow()?.trees.find(x=>x.key===t.key);
        const rec=treeByKey(t.key);
        return exceptionMode() && live?.fp===t.fp && live.epic===t.epic && rec?.plannedBranch===t.branch && rec.path===t.path && !rec.readOnly &&
            (!t.train || trainWaveOf(t.key)===wave) && freeForRepair(live,key) &&
            issue.jobs.every(j=>!j.cancelled && jobList().includes(j) && (issue.proof ? j.reported && j.reviewReply===issue.reply : !j.reported)) &&
            (!issue.proof || (jobList().includes(issue.proof) && !issue.proof.cancelled && issue.proof.status==="ok" &&
                live.reviewScope===issue.jobs[0].reviewScope));
    };
    let patch;
    try {
        if (!current()) return;
        if (!tokenBudget || runtimeNameFor(key)!=="codex") throw Error("Разбор требует бюджета и оркестратора Codex");
        const checks=[...t.proofChecks || [],...t.presets || [],...t.defaultChecks || []]
            .filter(p=>checkTasks.has(p.task) && TASKS[p.task]).map(p=>({task:p.task,input:p.input || ""}));
        logEvent("orch.exception",{key,tree:t.key,wave,kind:issue.kind,jobs:issue.jobs.map(j=>j.id),findings:issue.cards.map(f=>f.id),proof:issue.proof?.id});
        patch=await repair({data:DATA,t,key,model:modelFor(key),issue,checks,trees:snapNow().trees,jobs:jobList(),budget:tokenBudget,answers:ownerAnswers(),
            current:deep=>deep && verifyConflict ? verifyConflict().then(ok=>ok && current()) : current()});
        saveRepair();
        logEvent("orch.repaired",{key,tree:t.key,wave,files:patch.files,detail:patch.reply});
    } catch (e) {
        const hold=exceptionHold(t,mask(e.message).slice(0,1200),epicPaused(t.epic));
        const text=hold.why;
        logEvent("orch.held",{key,...hold});
        if (!inboxCards().some(c=>c.exceptionFp===t.fp && waitsForOwner(c,t.key))) {
            const proofNeeds=e.proofNeeds?.filter(id=>snapNow().trees.some(x=>x.epic===t.epic && x.wagons?.some(w=>w.wave===id)));
            const reviewJob=issue.jobs.find(j=>j.task==="review" && j.reported)?.id;
            addOwnerQuestion({id:ibId(),kind:"ownerq",tree:t.key,epic:t.epic,wave,text,at:Date.now(),exceptionFp:t.fp,proofNeeds,reviewJob});
            saveInbox();
        }
    } finally {
        unmarkSyncing(t.key);
        release();
    }
    if (!patch) return;
    const next=await rebuildOne(t.key);
    if (!next || next.fp===t.fp || (next.wagon || next.wave)!==wave || !freeForRepair(next,key)) return;
    if (patch.check) {
        try { await runTask(t.key,patch.check.task,patch.check.input,"автопоезд",{proofCheck:true}); }
        catch (e) { logEvent("orch.check.held",{tree:t.key,wave,why:mask(e.message)}); }
    }
    await autoChain(t.key,"исправление оркестратора");
}

let checkingConflicts=false;
export async function watchConflicts() {
    if (!(exceptionMode() || conflictOnly() && tokenBudget) || checkingConflicts || DRY || !snapNow() || drainState()) return;
    checkingConflicts=true;
    try {
        if (exceptionMode()) for (const t of snapNow().trees) {
            if (t.kind!=="slot") continue;
            const issue=pendingException(t);
            if (issue) await handleException(t,issue);
        }
        const ready = t => autoTrainActive(t.key) && !epicPaused(t.epic) &&
            !tokenBudget?.status(t.epic,t.wagon || t.wave).review?.targets?.exhausted && !(exceptionMode() ? engineerHold(t) : automaticHold(t)) && !agents.get(t.key)?.busy &&
            !isSyncing(t.key) && !jobList().some(j=>j.tree===t.key && LIVE_ST.includes(j.status));
        const active=snapNow().trees.filter(t=>t.kind==="slot" && t.hasCode && !t.readOnly && t.exists && !t.archived &&
            !t.verdict?.merged && t.branch && t.branch===t.plannedBranch && ready(t));
        const pairs=conflictPairs(active);
        for (const a of active) {
            const files=[...(a.conflict || []).filter(f=>!f.startsWith("(")),...(a.staleRisk || [])];
            if (files.length) pairs.push({a,files});
        }
        for (const {a,b,files} of pairs) {
            const key=orchOfKey(a.key), group=b ? [a,b] : [a];
            const valid=()=>!drainState() && group.every(t=>ready(t) && snapNow()?.trees.find(x=>x.key===t.key)?.fp===t.fp);
            if (!key || !valid() || agents.get(key)?.busy || agents.get(key)?.pending?.size) continue;
            const problems=await inspectCollision(a,b,files);
            if (!problems.length) continue;
            if (exceptionMode()) {
                const conflict={other:b?.key || "staging",files:problems};
                const verify=async()=> (!b || ready(b)) && collisionDigest(problems)===collisionDigest(await inspectCollision(a,b,files));
                await handleException(a,{kind:"conflict",jobs:[],cards:[],conflict},verify);
                continue;
            }
            const identity=[a.epic,a.branch,b?.branch || "staging"];
            const dir=path.join(DATA,"branch-conflicts");
            const fresh=problems.filter(p=>!fs.existsSync(path.join(dir,collisionDigest([...identity,p.digest]))));
            if (!fresh.length) continue;
            const balance=tokenBudget.status(a.epic), config=tokenBudget.config(a.epic);
            if (balance.error || balance.orch.remaining<config.orch || balance.epic.remaining<config.orch || balance.epic.unknown) continue;
            const agent=await ensureAgent(key,"",false,true);
            await agent.rt?.sessionReady?.();
            if (!valid() || agent.busy || agent.dead || agent.pending?.size || agent.stopping || agent.ctxTok>config.orch) continue;
            if (collisionDigest(problems)!==collisionDigest(await inspectCollision(a,b,files))) continue;
            if (!valid() || agent.busy || agent.dead || agent.pending?.size || agent.stopping) continue;
            const details=mask(JSON.stringify({left:[a.tag,a.branch],right:b ? [b.tag,b.branch] : "staging",
                files:fresh.slice(0,5).map(({file,left,right})=>({file,left,right})),other:fresh.slice(5,25).map(x=>x.file)}));
            fs.mkdirSync(dir,{recursive:true,mode:0o700});
            const receipts=[];
            try {
                for (const p of fresh.slice(0,25)) {
                    const file=path.join(dir,collisionDigest([...identity,p.digest]));
                    const fd=fs.openSync(file,"wx",0o600);
                    receipts.push(file);
                    fs.closeSync(fd);
                }
                agent.conflictSlots=group.map(t=>t.key);
                deliver(agent,prompt("branch-conflict",{details}),"conflict",{proof:verifiedConflict,reason:"conflict"});
                logEvent("orch.conflict",{key,epic:a.epic,slots:group.map(t=>t.key),files:receipts.length});
            } catch (e) {
                for (const file of receipts) fs.unlinkSync(file);
                throw e;
            }
        }
    } finally { checkingConflicts=false; }
}
