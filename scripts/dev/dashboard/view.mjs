// view.mjs — вид ветки для страницы: станции с поправкой на пишущего агента, текущая станция, следующий шаг с кодом
// действия, группа («нужен ты / работает / в поезде / ждёт / влито»), готовность к staging, вагоны поезда и Гант эпика.
// Правило одно — здесь, на сервере; страница только рисует кнопки по коду действия.
import { staleRed } from "./loops.mjs";
import { technicalState } from "./recovery-rules.mjs";
import { trainNow } from "./pipeline.mjs";
import { waveFinalOf } from "./slot-done.mjs";
import { wagonUnfinished } from "./auto-merge-rules.mjs";
import { snapNow } from "./snapshot.mjs";
import { jobList } from "./jobs.mjs";
import { agentPublic } from "./agents.mjs";
import { PRESETS, isOrch } from "./trees.mjs";
import { failAdvice } from "./relay.mjs";
import { conflictNext, dependencyWait } from "./sync-rules.mjs";
import { prepNext } from "./slot-rules.mjs";
import { issuedWait, trainNext, wagonStation } from "./train-rules.mjs";
import { mergeWaitView } from "./merge-wait.mjs";
import { ganttLayout } from "./gantt-rules.mjs";
import { ganttEventsOf } from "./gantt.mjs";
import { PROJECT } from "../slots.mjs";

const ACTIVE = ["running", "queued", "waiting"];
const LEAD = new Set(["plan", "red"]);
const CHECKS = [...PROJECT.stations.beforeBuild, "build", "tests", "guards", "regress", "review"];
/** Задачи-гейты проекта (гарды): по ним судят о ветке без своих наборов тестов. */
const gateIds = () => Object.values(PROJECT.tasks || {}).filter((x) => x.gate).map((x) => x.id);
// Набор спек через «|»: прогон надмножества тоже засчитывается.
export const lastJobIn = (tree, task, input) =>
    [...jobList()].reverse().find(
        (j) =>
            j.tree === tree &&
            j.task === task &&
            (input == null ||
                (j.input || "") === input ||
                (!!input &&
                    input.includes("|") &&
                    input.split("|").every((n) =>
                        String(j.input || "")
                            .split("|")
                            .includes(n),
                    ))),
    );

export function stagesView(t, ag) {
    const st = t.stages || [];
    if (!ag || !ag.coding || (t.verdict && t.verdict.merged))
        return st;
    const i = st.findIndex((x) => x.id === "impl");
    if (i < 0)
        return st;
    return st.map((x, k) =>
        k >= i &&
        x.source !== "manual" &&
        ["impl", "build", "tests", "guards", "regress", "review", "commit"].includes(x.id)
            ? { ...x, done: false, hint: k === i ? "агент сейчас пишет код" : x.hint }
            : x,
    );
}

export function farOf(st, t, ag) {
    if (ag && ag.coding && !(t.verdict && t.verdict.merged)) {
        const i = st.findIndex((x) => x.id === "impl");
        if (i > 0)
            return i - 1;
    }
    const k = st.findIndex((x) => !x.done && !LEAD.has(x.id));
    return k < 0 ? st.length - 1 : k - 1;
}

export const reviewOwed = (t) => !!(t.review && t.review.fresh && t.review.verdict && t.review.verdict !== "ЗА" && t.review.reported === false);

const mergeFor = (j,t) => j.task==="merge" && (j.slot===t.key || !j.slot && t.branch && j.actionPin?.branch===t.branch);
const activeMerge = t => t?.key && !t.verdict?.merged && jobList().find(j => mergeFor(j,t) && ACTIVE.includes(j.status));

// В снимке короткие SHA. По ним только показываем подсказку. Влив сравнивает полные SHA.
function failedCompatibility(t) {
    const tip=t.last?.sha, stage=snapNow()?.pl?.staging;
    if (!tip || !stage || !t.behind) return;
    const j=jobList().findLast(j=>mergeFor(j,t) && j.mergeCandidate?.branch===t.branch &&
        j.mergeCandidate?.source?.startsWith(tip) && j.mergeCandidate.base?.startsWith(stage));
    if (j?.mergeCandidate.status==="failed") return j;
}

export function readyStg(t, st) {
    if (activeMerge(t)) return false;
    if (!t || !t.exists || t.kind === "orch" || t.readOnly || !t.ahead || t.dirtyTracked || t.dirtyUntracked)
        return false;
    if (t.behind && (!Array.isArray(t.staleRisk) || t.staleRisk.length || !Array.isArray(t.conflict) || dependencyWait(t) || failedCompatibility(t)))
        return false;
    if ((t.deps || []).some((d) => !d.merged))
        return false;
    if (conflictNext(t))
        return false;
    // У поезда ветка общая для всех вагонов: зелёные станции не значат, что агент закончил вагон. Без доклада
    // «ГОТОВО» на этом коде кнопка «Влить» не горит — иначе она обещает влив, а проверка влива (pipeline, done)
    // отказывает: «агент не доложил ГОТОВО» (02.12.2026, Т5: кнопка горела, влив не шёл).
    if (wagonUnfinished(t, waveFinalOf(t)))
        return false;
    const s = st.find((x) => x.id === "staging");
    return !!s && !s.done && !st.some((x) => CHECKS.includes(x.id) && !x.done);
}

/** Подсказка при «кода нет»: не всегда «агент пишет» — вагон мог быть не выдан, агент остановлен, ход оборваться. */
export function noCodeText(t, ag) {
    if (t && t.train && !t.hasCode) {
        const w = (t.wagonsView || []).find((x) => x.wave === t.wagon) || t.wagons?.find(x => x.wave === t.wagon);
        if (w && w.state === "wait" && (w.waitFor || []).length)
            return "Вагон " + t.wagon + " ещё не выдан: ждёт " + w.waitFor.join(", ") + " в staging";
        if (!t.issued)
            return "Вагон " + t.wagon + " ещё не выдан агенту: голова очереди поезда";
    }
    if (!ag || !ag.running)
        return ag && ag.dead ? "Кода ещё нет, агент остановлен: следующее сообщение поднимет его" : "Кода ещё нет, агент не работает: ждёт сообщения";
    if (ag.last && ag.last.ok === false)
        return "Кода ещё нет: у агента оборвался ход (" + String(ag.last.why || "ошибка рантайма").slice(0, 90) + ") — диспетчерская повторит";
    return ag.busy ? "Агент пишет код — ждём его отчёт" : "Кода ещё нет: агент свободен, ждёт сообщения";
}

export function nextStep(t, st, ag, far) {
    const merge=activeMerge(t);
    if (merge?.mergeCandidate?.status==="checking") return {kind:"info",text:"Проверяем совместимость со staging в отдельной копии · "+merge.id};
    if (merge) return {kind:"info",text:(merge.status==="running" ? "Идёт влив в staging" : "Влив в staging в очереди")+" · "+merge.id};
    if (ag?.pending) return { kind: "warn", text: "Агент ждёт вашего разрешения. Откройте запрос в чате слота." };
    if (ag?.operationHold && !ag.busy && !t.verdict?.merged) return {kind:"warn",text:ag.operationHold};
    const waiting = issuedWait(t);
    if (waiting && !ag?.busy && !jobList().some(j => j.tree===t.key && ACTIVE.includes(j.status)))
        return {kind:"info",text:waiting};
    if (ag?.busy && ag.fixingGuards) return { kind: "info", text: "Автор исправляет замечания гардов" };
    if (ag?.busy && ag.fixingReview) return { kind: "info", text: "Автор разбирает замечания ревью" };
    if (t.readOnly && t.exists) {
        if (ag?.busy) return { kind: "info", text: "Слот изучает код, ждём отчёт" };
        if (ag?.last?.ok === false) return { kind: "warn", text: "Разведка прервана. Подробности в чате слота" };
        if (ag?.last?.ok === true) return { kind: "done", text: "Разведка завершена. Отчёт в чате слота" };
        return { kind: "info", text: ag?.hasLast ? "Есть история разведки. Проверьте чат слота" : "Разведка ждёт запуска" };
    }
    const cur = st[far + 1], presets = t.presets || PRESETS[t.key] || [];
    const tests = presets.length ? presets.map((p) => lastJobIn(t.key, p.task, p.input || "")) : gateIds().map((id) => lastJobIn(t.key, id, null));
    const adv = (j) => {
        try {
            return failAdvice(j);
        }
        catch {
            return undefined;
        }
    };
    const failed = tests.find((j) => {
        if (!j || j.status !== "fail")
            return false;
        // Старое падение широкого фильтра уже закрыто адресными прогонами на текущем коде.
        if (presets.length && t.verdict?.tests === "green" && st.some(x => x.id === "tests" && x.done) && !PROJECT.tasks[j.task]?.gate)
            return false;
        if (t.train && staleRed(j, t.fp))
            return false;
        const a = adv(j);
        return !(a && ["inherited", "obsolete"].includes(a.act));
    });
    const active = jobList().some((j) => j.tree === t.key && ACTIVE.includes(j.status));
    if (!cur)
        return { kind: "done", text: "Путь пройден 🏁" };
    if (t.train && !active && !t.hasCode && t.verdict && t.verdict.merged) {
        const tn = trainNext(t);
        if (tn.act === "issue")
            return { kind: "info", text: "Вагон " + t.wagon + " влит. Следующий вагон " + t.current + " — агенту поезда в ту же сессию (автопоезд сам или кнопкой)", act: "train-wagon" };
    }
    if (ag && ag.coding)
        return { kind: "info", text: "Агент пишет код — сборку и тесты автопоезд запустит сам, когда он допишет" };
    if (active)
        return { kind: "info", text: "Идут или ждут запуски этого слота" };
    if (!t.readOnly && !t.verdict?.merged && dependencyWait(t))
        return { kind:"info",text:dependencyWait(t),...(t.deps?.some(d=>d.merged && !d.present) ? {act:"slotsync"} : {}) };
    const recovery = technicalState(t,jobList());
    if (recovery) {
        const {job,waiting}=recovery;
        const reason=job.restoreError || job.summary || "Окружение не готово";
        const action=waiting ? "Технический повтор после "+new Date(job.retryAt).toLocaleTimeString("ru-RU")+" при свободном слоте." :
            job.factoryError ? "Сверьте рабочую папку и доступ к файлам, затем повторите проверку." :
            "Проверьте окружение и повторите эту проверку.";
        return {kind:waiting ? "info" : "warn",text:job.id+" · "+reason+". "+action,jobId:job.id};
    }
    if (!t.readOnly && !t.ahead && !t.dirtyTracked && !t.dirtyUntracked && !(t.verdict && t.verdict.merged)) {
        return { kind: "info", text: noCodeText(t, ag) };
    }
    if (failed) {
        const a = adv(failed);
        if (a)
            return { kind: ["wait", "busy", "agent"].includes(a.act) ? "info" : "bad", text: `Упал «${failed.label}». ${a.text}`, act: "advice", jobId: failed.id, advice: a, note: failed.note || "" };
        return { kind: "bad", text: `Упал «${failed.label}» — отдайте лог агенту слота`, act: "report", jobId: failed.id };
    }
    const v = t.verdict || {};
    {
        const c = ["build", "tests", "guards", "review", "regress", "staging"].includes(cur.id) && conflictNext(t);
        if (c)
            return c;
    }
    switch (cur.id) {
        case "plan":
            return { kind: "info", text: "Нет плана волны — это работа оркестратора" };
        case "impl":
            return { kind: "info", text: noCodeText(t, ag) };
        case "build":
            return {
                kind: "go",
                text: v.bnote || "Собрать перед тестами" + (t.buildWhat ? ": " + t.buildWhat : ""),
                act: "build",
            };
        case "tests":
            return {
                kind: "go",
                text: v.note || "Прогнать тесты " + (t.train ? "вагона " + (t.wagon || "") : "волны"),
                act: "tests",
            };
        case "guards":
            if (v.guards === "fail" && v.gfail)
                return {
                    kind: "bad",
                    text: v.gfail + ". Перепрогонять нечего — нужна правка кода агентом слота",
                    act: "advice",
                    jobId: v.gfailJob,
                };
            return {
                kind: "go",
                text:
                    v.gnote || "Прогнать гарды — задачи-гейты проекта: " + (gateIds().join(", ") || "в конфиге их нет"),
                act: "guards",
            };
        case "review": {
            const r = t.review;
            if (r?.jobId && ag?.reviewBlock?.jobs.includes(r.jobId))
                return {kind:"warn",text:ag.reviewBlock.reason,jobId:r.jobId};
            if (r?.preflightRetryAt) {
                const at=new Date(r.preflightRetryAt).toLocaleTimeString("ru-RU");
                return {kind:"info",text:"Сбой чтения до вызова модели. Повтор подготовки ревью после "+at+" при включённом автопоезде.",jobId:r.jobId};
            }
            if (r?.preflightBlock) return {kind:"warn",text:r.preflightBlock,act:"advice",jobId:r.jobId};
            if (r?.feedbackBase && !r.fresh && ["ВОПРОСЫ","ПРОТИВ"].includes(r.verdict))
                return {kind:"info",text:"Задание изменилось. Код прежний, автору нужно отработать замечания "+r.jobId+".",jobId:r.jobId};
            if (r && !r.verdict) {
                const job = jobList().find(j => j.id === r.jobId && j.tree === t.key && j.task === "review");
                if (r.previousBaseApproval && !job?.flashReservation && !job?.reviewInvoked && !job?.reviewReservation)
                    return {kind:"warn",text:"После одобрения "+r.previousBaseApproval+" изменилась база staging. Нужна проверка на новой базе.",act:"review",jobId:r.jobId};
                const reason = job?.summary?.match(/^✗ (?:За границами волны: |В правках найдены заглушки или возможные секреты)[^\r\n]*/m)?.[0];
                const hint = reason ? reason.slice(2, 242) : "Проверьте журнал ревью перед повтором.";
                return { kind: "warn", text: "Ревью " + r.jobId + " без вердикта. " + hint, act: "review", jobId: r.jobId };
            }
            const n =
                r && r.fresh && r.verdict && r.verdict !== "ЗА"
                    ? reviewOwed(t)
                        ? {
                              kind: "bad",
                              text:
                                  "Ревьюер: " +
                                  r.verdict +
                                  ". Замечания ещё НЕ отданы агенту волны — повторять ревью незачем, код тот же",
                          }
                        : {
                              kind: "info",
                              text:
                                  "Ревьюер: " +
                                  r.verdict +
                                  ". Замечания у агента — ждём правку; если вопросы снимаются без правок, отметьте станцию «Ревью» кликом",
                          }
                    : {
                          kind: "go",
                          text:
                              r && !r.fresh
                                  ? "Код менялся после ревью — повторить"
                                  : "Независимое ревью: отдельная сессия без контекста автора посмотрит дифф",
                      };
            return { ...n, act: "review" };
        }
        case "regress":
            return {
                kind: "go",
                text:
                    v.rnote ||
                    "Прогнать регресс: соседи по тронутым путям — " +
                        (t.regress || []).map((x) => x.label + (x.input ? " " + x.input : "")).join("; "),
                act: "regress",
            };
        case "secrets":
        case "a11y":
        case "perf":
            return { kind: "info", text: cur.label + " — " + (cur.id === "secrets" ? "нужно проверить отмеченные совпадения" : cur.hint || "нужна проверка перед выпуском") };
        case "commit":
            if (t.dirtyTracked)
                return {
                    kind: "warn",
                    text: `Нужен коммит: в слоте ${t.dirtyTracked} изменённых файлов. Кнопка отправит задачу агенту слота: подпись он напишет сам`,
                    act: "commit",
                };
            return { kind: "info", text: "В ветке нет коммитов: закоммитьте работу слота" };
        case "staging": {
            if (t.dirtyTracked)
                return {
                    kind: "warn",
                    text: `Нужен коммит: в слоте ${t.dirtyTracked} изменённых файлов. Кнопка отправит задачу агенту слота: подпись он напишет сам`,
                    act: "commit",
                };
            if (!t.ahead) return { kind: "info", text: "В ветке нет коммитов — вливать нечего" };
            const w = (t.deps || []).filter((d) => !d.merged);
            if (w.length)
                return {
                    kind: "warn",
                    text:
                        "Вливать после " +
                        w.map((d) => d.tag).join(", ") +
                        ": эта волна стоит на их коде, а они ещё не в staging. Кнопка «Влить» появится, когда " +
                        (w.length > 1 ? "они будут влиты" : w[0].tag + " будет влита"),
                };
            if (t.behind && t.staleRisk?.length)
                return {kind:"warn",text:"Со staging пересекаются файлы · "+t.staleRisk.slice(0,3).join(", ")+". После синхронизации нужны проверки.",act:"slotsync"};
            const gap = st.filter((x) => CHECKS.includes(x.id) && !x.done);
            if (gap.length)
                return {
                    kind: "warn",
                    text:
                        "Вливать рано: не пройдено «" +
                        gap.map((x) => x.label).join("», «") +
                        "» на нынешнем коде. Если проверка правда не нужна — отметьте станцию кликом или «Влить…» → «Влить всё равно»",
                    act: gap[0].id,
                    mergeSoft: !gap.some((x) => x.id === "build" || x.id === "tests"),
                };
            if (wagonUnfinished(t, waveFinalOf(t)))
                return {
                    kind: "info",
                    text:
                        "Станции зелёные, но агент не доложил «ГОТОВО» по вагону " +
                        t.wagon +
                        " — вливать рано: диспетчерская спросит агента сама. Влить без доклада — «Влить…» → «Влить всё равно»",
                };
            const failedMerge=failedCompatibility(t);
            if (failedMerge) {
                const check=failedMerge.mergeCandidate.checks?.find(c=>c.status==="failed");
                const name=check && (PROJECT.tasks[check.task]?.label || check.task);
                return {kind:"bad",text:"Совместимость со staging не подтверждена"+(name ? " · "+name : "")+" · "+failedMerge.id+
                    ". Посмотрите журнал. После исправления можно повторить влив.",act:"merge",jobId:failedMerge.id};
            }
            if (t.behind) return {kind:"go",text:"Перед вливом проверим совместимость со staging в отдельной копии",act:"merge"};
            return { kind: "go", text: "Можно вливать в staging", act: "merge" };
        }
        case "accept":
            return { kind: "go", text: "Принять на стенде: чек-лист в панели «Приёмка»", act: "accept" };
        case "stand":
            return { kind: "go", stand: true, text: "Выкатить staging на стенд и принять", act: "stand" };
        case "prod":
            return { kind: "go", text: "Принять стенд и выкатить в прод", act: "prod" };
        case "site":
            return { kind: "info", text: "Проверьте результат на сайте и отметьте станцию кликом" };
    }
    return { kind: "info", text: cur.label };
}

export const trainHasWagonsLeft = (t) => !!t && !!t.train && (t.wagons || []).some((w) => w.state !== "staging");

export function slotGroup(t, ag, next, ctx) {
    if (activeMerge(t)) return "work";
    if (t.verdict && t.verdict.merged && !trainHasWagonsLeft(t))
        return "merged";
    const active = jobList().some((j) => j.tree === t.key && ACTIVE.includes(j.status));
    if (!t.exists)
        return active ? "work" : "need";
    if (ag && (ag.pending || ag.operationHold))
        return "need";
    // Ответ оркестратору доступен на панели, пока автор или проверки продолжают работу.
    const working = active || ag?.busy;
    if (ctx.inbox.some(x => x.tree === t.key && (["verify", "slotstart", "ownerq"].includes(x.kind) ||
        x.kind === "relay" && !(working && isOrch(x.to)))))
        return "need";
    if (ctx.reqs.some((g) => g.tree === t.key && g.items.some((i) => i.status !== "ok" && i.status !== "run" && i.status !== "skip")))
        return "need";
    if (((snapNow() && snapNow().orderHints) || []).some((h) => h.a === t.key || h.b === t.key))
        return "need";
    if (working)
        return "work";
    if (issuedWait(t)) return "idle";
    // Старый итог прогона остаётся во входящих, но не останавливает работающий поезд.
    if (ctx.inbox.some(x => x.tree === t.key && x.kind === "result")) return "need";
    const tr = trainNow();
    if (tr && ["run", "green", "merging"].includes(tr.status) && (tr.keys || []).includes(t.key))
        return "train";
    return next && ["bad", "go", "warn"].includes(next.kind) ? "need" : "idle";
}

export function wagonsView(t, st, far) {
    if (!t || !t.train || !Array.isArray(t.wagons))
        return null;
    const cur = st[far + 1] || null, committed = t.ahead > 0 && !t.dirtyTracked && !t.dirtyUntracked;
    const ti = t.wagons.findIndex((w) => w.wave === t.wagon), prodDone = ti >= 0 && t.wagons[ti].state === "staging" && !!(st.find((s) => s.id === "prod") || {}).done;
    return t.wagons.map((w, i) => ({ wave: w.wave, title: w.title || "", state: w.state, commits: w.commits || 0, after: w.after || [], waitFor: w.waitFor || [], times: w.times || {},
        ...wagonStation(w, { tree: t.wagon || "", issued: t.issued || "", cur, committed, stages: st, stand: (t.standWaves || []).includes(w.wave), prod: prodDone && i < ti }) }));
}

// При перезапуске процесса остаются журнал и идентификатор сессии, но нет живого lastTurn.
export function reconStatus(t, ag, last) {
    if (!t.readOnly || ag.last || ag.running || !ag.hasLast || !last?.wave || last.at < ag.lastAt ||
        last.wave.toLowerCase() !== t.wave?.toLowerCase()) return ag;
    return { ...ag, last };
}

export function treeView(t, ctx) {
    if (t.kind !== "slot")
        return { cur: null, next: null, group: null, readyStg: false };
    const ag = reconStatus(t, agentPublic(t.key), ctx.usage?.[t.key]?.lastTurn);
    if (!t.exists)
        return { cur: null, next: { kind: "info", text: "папка слота готовится" }, group: slotGroup(t, ag, null, ctx), readyStg: false };
    const st = stagesView(t, ag), far = farOf(st, t, ag);
    const mw = !(t.verdict && t.verdict.merged) ? mergeWaitView(t.key) : null;
    const next =
        (!(t.verdict && t.verdict.merged) &&
            prepNext({ jobs: jobList().filter((j) => j.tree === t.key && j.task === "slot-up") })) ||
        (mw ? { kind: mw.state === "red" ? "warn" : "info", text: mw.text, act: "mergewait" } : null) ||
        nextStep(t, st, ag, far);
    return {
        stages: st,
        cur: far + 1,
        next,
        readyStg: readyStg(t, st),
        group: slotGroup(t, ag, next, ctx),
        ...(mw ? { mergeWait: mw } : {}),
        ...(t.train ? { wagonsView: wagonsView(t, st, far) } : {}),
    };
}

export function ganttView(views, epic, ctx = {}, now = Date.now()) {
    const slots = (views || []).filter((t) => t.kind === "slot" && !t.archived);
    if (!slots.length)
        return null;
    const openAsk = (ctx.inbox || []).filter((c) => c.kind === "ownerq").map((c) => c.tree);
    try {
        return ganttLayout({ trees: slots, events: ganttEventsOf(epic, slots, { now }), now, openAsk });
    }
    catch (e) {
        return { error: String(e && e.message || e) };
    }
}
