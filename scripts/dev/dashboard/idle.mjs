// idle.mjs — чистые правила простоя: какие слоты перематывать на staging, кого толкать автопоездом, какие ветки влил
// прогон.
import { readyDependency } from "./sync-rules.mjs";
export const SYNC_RETRY_MS = 30 * 60000;

export function syncTargets({ trees, epic, staging, done, busy = new Set(), now = Date.now() }) {
    // epic — id эпика или список id: перемотка идёт по всем открытым эпикам, а не только по открытому на странице.
    const eps = new Set([].concat(epic || []).filter(Boolean));
    if (!eps.size || !staging)
        return [];
    return (trees || []).filter((t) => {
        if (t.kind !== "slot" || !t.exists || !eps.has(t.epic))
            return false;
        if (!(t.behind > 0) || t.ahead !== 0 || t.dirtyTracked || t.dirtyUntracked || t.archived ||
            t.readOnly || t.verdict?.merged || busy.has(t.key) || !readyDependency(t))
            return false;
        const d = done && done.get(t.key);
        return !d || d.sha !== staging || (d.result === "fail" && now - d.at > SYNC_RETRY_MS);
    });
}

export const syncMemo = (r) => (r.skip && /работает|прогоны/.test(r.skip) ? null : r.ok ? "ok" : r.skip ? "skip" : r.conflict ? "conflict" : "fail");

// Сбой без вердикта не закрывает станцию. Новый id сбоя отделяет повтор от первой попытки на том же коде.
export const reviewStep = t => (t.review?.disputed ? "review-dispute-"+t.review.jobId : t.review?.jobId && !t.review.verdict ? "review-retry-" + t.review.jobId : "review") +
    (t.reviewDocs ? "|docs|" + t.reviewDocs : "") + (t.reviewScope ? "|scope|" + t.reviewScope : "");
export const reviewAnswered = t => !!(t.review?.fresh && t.review.verdict && !t.review.disputed);

// Постановка и сторож используют один ключ. Прогресс и подписи не меняют состав проверок.
export function presetSig(t, stage) {
    // При возврате A → B → A после ревью B даём станции один новый проход.
    // Общие ворота повторов на том же коде остаются в runGate.
    if (stage === "typecheck" && t?.review?.afterFix) return "|review|" + t.review.afterFix;
    if (stage === "tests") return "|" + JSON.stringify(t?.presets || []);
    if (stage === "regress") return "|" + JSON.stringify((t?.regress || []).map(x => [x.task, x.input || ""]).sort());
    return "";
}

export const guardNeedsFix = t => Boolean(t.fp && t.verdict?.guards === "fail" && t.verdict.guardFailedAt === t.fp);

// Если гард уже выдал ошибку на этом коде, открытые за ним тесты и ревью
// не дают поезду следующего действия. После правки или нового итога гарда
// условие исчезает само. Проверки перед сборкой остаются доступными.
export function waitsForGuardFix(t, need, beforeBuild = []) {
    return guardNeedsFix(t) && need.includes("guards") &&
        !need.some(id => id === "build" || beforeBuild.includes(id));
}

export function untriedSteps(t, need, ran, { presets = 0, commitTried = false } = {}) {
    const was = (id) => {
        const key = t.key + "|chain|" + t.fp + "|" + id;
        if (id==="typecheck") return ran.has(key + presetSig(t,id));
        return ran.has(key) || ran.has(key + presetSig(t, id));
    };
    return need.filter((id) => {
        if (id === "guards" && guardNeedsFix(t)) return false;
        if (id === "review")
            return !t.review?.preflightBlock && !was(reviewStep(t)) && !was("review-cap") && !reviewAnswered(t);
        if (id === "tests" && !presets)
            return false;
        if (id === "regress" && !(t.regress || []).length)
            return false;
        if (id === "commit" && commitTried)
            return false;
        return !was(id);
    });
}

/**
 * Станции, о тупике которых уже сказали: шаг на этом коде пробовали, прогона в полёте нет. По ним автопоезд
 * больше не пишет пинок каждые 3 минуты (178 из 244 пинков не дали ни одного шага — журнал шумел, работа стояла).
 */
export const stuckMark = (key, fp, step, tree) => key + "|stuck|" + fp + "|" + step + (step==="typecheck" ? presetSig(tree,step) : "");
export function stuckSteps(need, { key = "", fp = "", stuck, tree } = {}) {
    return (need || [])
        .map((s) => (typeof s === "string" ? s : s && s.id))
        .filter((id) => id && stuck && stuck.has(stuckMark(key, fp, id, tree)));
}

export const mergedBranches = (job) => ((job && job.steps) || [])
    .filter((s) => s && s.cmd === "git" && Array.isArray(s.args) && s.args[0] === "merge")
    .flatMap((s) => s.args[1] === "--no-ff" ? [s.branch || s.args[2]] : s.args[1] === "--ff-only" && Array.isArray(s.branches) ? s.branches : [])
    .filter((b) => b && !/^[0-9a-f]{40}$/.test(b) && !["staging", "main", "origin/staging"].includes(b));

// ───────────────────────────── «агент ждёт, а ждать нечего» ─────────────────────────────
// Агент слота закончил ход словом ЖДУ/ПЕРЕПРОГОН («жду итога прогона»), а по его ветке ничего не идёт и не стоит в очереди:
// ночью 27.11 такие тупики стояли часами (Т3 01:05, Т1 03:05, Т5 03:25). Сначала диспетчерская сама ставит недостающие
// станции на нынешнем коде, не вышло — будит оркестратора с причиной. Каждый шаг — один раз на коде ветки.
export const WAIT_STUCK_MS = 5 * 60000;
export const WAIT_WORDS = new Set(["ЖДУ", "ПЕРЕПРОГОН"]);
/** «ЖДУ» человека (владельца, приёмку, вердикт, стенд, решение) — не тупик диспетчерской: ждать есть чего. */
export const WAIT_HUMAN_RE = /владел|при[её]мк|руками|вердикт|стенд|решени|ответ оркестр/i;

/**
 * → { act: "chain" | "orch" | "", why }. dec — последнее решение агента (slot-done.mjs), live — у ветки есть задачи в
 * очереди или в работе (и влив), lastJobEnd — когда кончилась последняя задача ветки, tried — что уже пробовали
 * («<fp>|chain», «<fp>|orch»).
 */
export function waitStuckAct({ t, dec, busy = false, live = false, ownerQ = false, lastJobEnd = 0,
    tried = "", notifiedAt = 0, orchBusy = false, now = Date.now(), quietMs = WAIT_STUCK_MS, silentOk = false }) {
    if (!t || t.kind !== "slot" || !t.exists || t.readOnly || !t.hasCode || (t.verdict && t.verdict.merged))
        return { act: "", why: "не ветка волны с невлитым кодом" };
    const declared = !!(dec && WAIT_WORDS.has(dec.word) && t.fp && dec.fp === t.fp);
    // Объявленного «ЖДУ» может и не быть: агент замолчал (обрыв хода, потерянный отчёт) — тупик тот же, если по ветке
    // ничего не идёт. Раньше такой слот выпадал из всех проверок, и молчание никто не замечал (Т6, 02.12.2026).
    if (!declared && !silentOk)
        return { act: "", why: "агент не ждёт на нынешнем коде" };
    const waitsForReview = /ревью|вердикт.*провер|вердикт.*реценз/i.test(dec?.detail || "")
        && !/владел|руками|ответ оркестр|решени/i.test(dec?.detail || "");
    if (declared && dec.word === "ЖДУ" && !waitsForReview && WAIT_HUMAN_RE.test(dec.detail || ""))
        return { act: "", why: "агент ждёт человека: " + dec.detail };
    if (ownerQ)
        return { act: "", why: "вопрос владельцу открыт" };
    if (busy)
        return { act: "", why: "агент занят ходом" };
    if (live)
        return { act: "", why: "по ветке идут или стоят в очереди задачи — ждать есть чего" };
    const quiet = now - Math.max((dec && dec.at) || 0, lastJobEnd || 0);
    if (quiet < quietMs)
        return { act: "", why: "тихо меньше " + Math.round(quietMs / 60000) + " мин" };
    // Одна контрольная проверка после неудачной передачи. Не повторяем запросы прав и команды автоматически.
    if (tried === t.fp + "|followup")
        return { act: "", why: "контрольный запрос уже отправлен" };
    if (tried === t.fp + "|orch" && notifiedAt && !orchBusy && now - Math.max(notifiedAt, lastJobEnd, dec?.at || 0) >= 20 * 60e3)
        return { act: "followup", why: "20 минут без продвижения после обращения. Проверь передачу и окружение. При нехватке прав задай вопрос владельцу, не повторяй запрос прав" };
    if (tried === t.fp + "|orch")
        return { act: "", why: "оркестратор уже разбужен по этому коду" };
    if (tried === t.fp + "|chain" && notifiedAt && now - notifiedAt < quietMs)
        return { act: "", why: "даём автопоезду время поставить станцию" };
    if (orchBusy && (tried === t.fp + "|chain" || waitsForReview))
        return { act: "", why: "оркестратор занят или ждёт владельца" };
    const said = dec && (dec.detail || dec.word) ? "ждёт «" + (dec.detail || dec.word) + "»" : "молчит";
    const why = "агент " + said + ", а задач по ветке нет " + Math.round(quiet / 60000) + " мин";
    if (declared && waitsForReview && reviewAnswered(t) && t.review.verdict !== "ЗА") {
        return { act: "orch", why: why + ". На текущем коде уже есть " + t.review.jobId + " с замечаниями. Сверь их с ответом автора и передай конкретную правку слоту" };
    }
    return tried === t.fp + "|chain" ? { act: "orch", why } : { act: "chain", why };
}

/** Письмо оркестратору: агент ждёт, а диспетчерской поставить нечего — что не пройдено и почему. */
export function waitStuckText({ tag, key, why, open = [], conflict = [] }) {
    return "[Диспетчерская] Тупик ожидания: " + tag + " (" + key + ") — " + why + ". Сама поставить проверки не смогла: " +
        (open.length ? "не пройдены " + open.map((s) => "«" + (s.label || s.id) + "»" + (s.hint ? " (" + String(s.hint).slice(0, 160) + ")" : "")).join(", ") : "станции проверок пройдены") +
        (conflict.length ? "; ветка конфликтует со staging: " + conflict.slice(0, 5).join(", ") : "") +
        ". Реши: строка «ПРОГНАТЬ " + tag + ": …», «ВЛИТЬ " + tag + "», ответ агенту, чего ждать, — или вопрос владельцу.";
}

// Таймер умеет повторно вызвать диспетчерскую. Для разговора нужен содержательный конфликт.
export function idleRoute(input, {blocked = false, dependency = false} = {}) {
    if (blocked || dependency) return {act:"",why:"ожидается изменение условий"};
    const retryAt=input.t?.review?.preflightRetryAt;
    const d = waitStuckAct(retryAt ? {...input,quietMs:60000} : input);
    if (retryAt && (input.now ?? Date.now())<retryAt) return {act:"",why:"ждём повтора подготовки ревью"};
    if (!d.act || d.act === "chain") return d;
    if (d.act === "orch" && input.t.conflict?.length) return d;
    return {act:"",why:"повторный вызов модели по таймеру не нужен"};
}
