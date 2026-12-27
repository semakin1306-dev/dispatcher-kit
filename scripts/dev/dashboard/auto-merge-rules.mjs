import { stagingSlot } from "./settings.mjs";
import { readyDependency } from "./sync-rules.mjs";
// auto-merge-rules.mjs — чистые правила автовлива: когда ветку можно влить в staging без слова человека (станции зелёные
// на нынешнем коде, ревью «ЗА», конфликта нет, агент свободен и не держит влив «ЖДУ <причина>»; у вагона поезда — ещё
// «ГОТОВО» вагона) и когда подтянуть staging в ветку при конфликте.
export const MERGE_STATIONS = ["build", "tests", "guards", "review", "regress"];

export function mergeEnabled(settings, key) {
    return stagingSlot(settings,key) || settings.autoMerge === true && !(key && settings.autoTrainOff?.[key]);
}

export function mergePin({ head = "", snapSha = "" } = {}) {
    const h = String(head || "").trim(), s = String(snapSha || "").trim();
    if (!/^[0-9a-f]{40}$/.test(h))
        return { ok: false, sha: "", why: "не удалось прочитать коммит ветки — влив отложен" };
    if (!s)
        return { ok: false, sha: "", why: "в снимке нет коммита ветки — влив отложен до следующего снимка" };
    if (!h.startsWith(s))
        return { ok: false, sha: "", why: "ветка ушла вперёд после снимка (" + s + " → " + h.slice(0, 10) + "): новый код ещё не проверен — решу на следующем снимке" };
    return { ok: true, sha: h, why: "" };
}

// Отказ проверки совместного дерева нельзя лечить очередным автовливом тех же коммитов.
// Явный повтор владельца проходит отдельно, успешная проверка снимает ожидание.
export function pendingCandidates(jobs) {
    const pending = new Map();
    for (const j of jobs) {
        if (j.task!=="merge" || !j.slot) continue;
        const proof = j.mergeCandidate;
        if (j.status==="ok" || proof?.status==="ok") pending.delete(j.slot);
        else if (proof?.status==="failed" && proof.source && proof.base && proof.branch) pending.set(j.slot,j);
    }
    return pending;
}

export function failedCandidate(jobs, key, pin) {
    if (!pin?.source || !pin.base || !pin.branch) return;
    const job = pendingCandidates(jobs).get(key), proof = job?.mergeCandidate;
    if (proof?.source===pin.source && proof.base===pin.base && proof.branch===pin.branch) return job.id;
}

export const NOT_DONE_WHY = "агент ещё не доложил «ГОТОВО»";

/**
 * Причина держать влив из последнего решения агента на этом коде: «ЖДУ <причина про код>» держит, «ЖДУ» без причины и
 * «ЖДУ» ради ручной приёмки/вердикта владельца/стенда — нет (приёмка идёт после влива). → строка причины или "".
 */
export const ACCEPT_WAIT_RE = /при[её]мк|руками|вердикт|стенд/i;
export function holdReason(dec, fp) {
    if (!dec || String(dec.word || "").toUpperCase() !== "ЖДУ" || !fp || dec.fp !== fp)
        return "";
    const why = String(dec.detail || "").trim();
    return why && !ACCEPT_WAIT_RE.test(why) ? why : "";
}

export function autoMergeAct({ on = true, drain = false, t, final = false, mergeLive = false, busy = false, hold = "" } = {}) {
    if (!on)
        return { act: "", why: "автовлив выключен" };
    if (drain)
        return { act: "", why: "диспетчерская готовится к перезапуску" };
    if (!t || t.kind !== "slot" || !t.exists || t.readOnly)
        return { act: "", why: "не ветка волны" };
    if (t.verdict && t.verdict.merged)
        return { act: "", why: "уже в staging" };
    if (!(t.ahead > 0))
        return { act: "", why: "вливать нечего" };
    if (t.dirtyTracked || t.dirtyUntracked)
        return { act: "", why: "в папке незакоммиченные правки" };
    if (t.conflict == null)
        return { act: "", why: "конфликт со staging ещё считается" };
    if (Array.isArray(t.conflict) && t.conflict.length)
        return { act: "", why: "конфликт со staging: " + t.conflict.slice(0, 3).join(", ") };
    const open = (t.stages || []).filter((s) => MERGE_STATIONS.includes(s.id) && !s.done);
    if (open.length)
        return { act: "", why: "не пройдены: " + open.map((s) => s.label || s.id).join(", ") };
    const dep = (t.deps || []).find((d) => !d.merged);
    if (dep)
        return { act: "", why: "сначала влить " + (dep.tag || dep.key) };
    // Правило владельца (27.11): каждая ветка вливается в staging сама, когда проверки влива зелёные, — «ГОТОВО» агента
    // больше не обязательно (агенты отвечают «ПРИНЯЛ»/«ПЕРЕПРОГОН»/«ЖДУ», и ветка стояла при зелёных станциях). Держат
    // влив: агент занят ходом, или он явно сказал «ЖДУ <причина про код>». У вагона поезда ветка общая для очереди —
    // там «ГОТОВО» вагона по-прежнему нужен.
    if (!final && !wagonDone(t)) {
        if (t.train && t.wagon)
            return { act: "", why: NOT_DONE_WHY };
        if (busy)
            return { act: "", why: "агент слота занят ходом — решу после" };
        if (hold)
            return { act: "", why: "агент ждёт: " + hold };
    }
    if (mergeLive)
        return { act: "", why: "идёт другой влив — после него" };
    return {
        act: "merge",
        why:
            final || wagonDone(t)
                ? "станции зелёные, ревью «ЗА», агент доложил «ГОТОВО» — вливаю в staging"
                : "станции зелёные, ревью «ЗА», агент свободен — вливаю в staging (доклад «ГОТОВО» не нужен)",
    };
}

export function wagonDone(t) {
    if (!t || !t.train || !t.wagon)
        return false;
    const w = (t.wagons || []).find((x) => x.wave === t.wagon);
    return !!(w && w.times && w.times.doneAt);
}

export function askDoneAct({ d, t, busy = false, asked = "" } = {}) {
    if (!d || d.act === "merge" || d.why !== NOT_DONE_WHY)
        return { act: "", why: "" };
    if (!t || !t.fp)
        return { act: "", why: "нет отпечатка кода ветки" };
    if (busy)
        return { act: "", why: "агент или прогоны слота заняты — спрошу после" };
    if (asked === t.fp)
        return { act: "", why: "на этом коде агента уже спрашивали" };
    return { act: "ask", why: "станции зелёные, «ГОТОВО» нет — спрашиваю агента" };
}

/** Сколько ждём ответа на просьбу о «ГОТОВО», прежде чем отдать решение человеку (не молчаливая пауза на 16 мин). */
export const ASK_DONE_WAIT_MS = 8 * 60e3;

/**
 * Пора звать человека: агента уже спросили на этом коде, он не ответил ни «ГОТОВО», ни «ЖДУ», станции по-прежнему
 * зелёные и единственное, чего не хватает, — доклад. Правило чистое — отдельно от побочных эффектов.
 */
export function silentDoneDue({ asked, fp, why, busy = false, now = Date.now(), waitMs = ASK_DONE_WAIT_MS } = {}) {
    if (!asked || !fp || asked.fp !== fp || !asked.at)
        return false;
    if (busy)
        return false;
    if (why !== NOT_DONE_WHY)
        return false;
    return now - asked.at >= waitMs;
}

export function askDoneText(t) {
    const w = (t && (t.wagon || t.wave)) || "волна", key = (t && t.key) || "";
    return "[Диспетчерская] Станции " + (t && t.train ? "вагона " : "") + w + " зелёные на нынешнем коде (сборка, гарды, тесты, ревью, регресс), " +
        "конфликта со staging нет, но доклада «ГОТОВО» по нему нет — поэтому автовлив стоит.\n" +
        "Если работа по плану закончена целиком — ответь докладом «" + w + " (слот " + key + "): ГОТОВО» и коротко, что сделано. " +
        "Ручная приёмка (пункты «руками») и вердикт владельца идут ПОСЛЕ влива, на стенде — ждать их до влива не нужно, это не причина для «ЖДУ». " +
        "Если нет — продолжай со следующего шага плана; зелёные прогоны тогда не повод вливать.";
}

export function wagonUnfinished(t, final = false) {
    return !!(t && t.train && t.wagon && !final && !wagonDone(t));
}

export function autoSyncAct({ on = true, t, busy = false, tried = false } = {}) {
    if (!on)
        return { act: "", why: "автоподтягивание выключено" };
    if (!t || t.kind !== "slot" || !t.exists || t.readOnly || t.archived)
        return { act: "", why: "не ветка волны" };
    if (t.verdict && t.verdict.merged)
        return { act: "", why: "уже в staging" };
    if (!(t.ahead > 0) || !(t.behind > 0))
        return { act: "", why: "своих коммитов нет или staging не ушёл вперёд" };
    const conflict = Array.isArray(t.conflict) && t.conflict.length > 0;
    if (!conflict)
        return { act: "", why: t.conflict == null ? "конфликт со staging ещё считается" : "конфликта нет" };
    if (t.dirtyTracked || t.dirtyUntracked)
        return { act: "", why: "в папке незакоммиченные правки (агент разбирает?)" };
    if (busy)
        return { act: "", why: "агент или прогоны заняты" };
    if (tried)
        return { act: "", why: "на этом staging уже подтягивали — конфликт у агента" };
    return { act: "sync", why: "конфликт со staging: " + t.conflict.slice(0, 3).join(", ") + " — подтягиваю staging, конфликт агенту" };
}

/**
 * Сказать агенту о конфликте ветки со staging, когда автоподтягивание выключено → { act: "tell" | "", why }. Иначе ветка
 * стоит (влив не идёт из-за конфликта), а агент ждёт «итога» — ему никто не сказал (Т1 03:05). Один раз на staging и код.
 */
export function conflictTellAct({ on = false, t, busy = false, told = false } = {}) {
    if (on)
        return { act: "", why: "автоподтягивание включено — подтянет само" };
    if (!t || t.kind !== "slot" || !t.exists || t.readOnly || (t.verdict && t.verdict.merged) || !(t.ahead > 0))
        return { act: "", why: "не ветка волны с невлитым кодом" };
    if (!(Array.isArray(t.conflict) && t.conflict.length))
        return { act: "", why: "конфликта нет" };
    if (busy)
        return { act: "", why: "агент или прогоны заняты" };
    if (told)
        return { act: "", why: "на этом staging и коде агенту уже сказано" };
    return { act: "tell", why: "конфликт со staging: " + t.conflict.slice(0, 3).join(", ") };
}

export function conflictTellText(t) {
    const files = (t.conflict || []).slice(0, 12);
    return "[Диспетчерская] Ветка " + (t.branch || t.key) + " конфликтует со staging — влив стоит, пока конфликт не снят. Файлы:\n" +
        files.map((f) => "- " + f).join("\n") +
        "\nВлей staging в свою ветку (git merge staging), разреши конфликты по смыслу обеих сторон и закоммить слияние; " +
        "проверки на новом коде диспетчерская поставит сама. Ждать нечего — без этого шага ветка не вольётся.";
}

// Синхронизация до проверок допустима лишь для чистой ветки с разрешённым автовливом.
export function canUpdateBase(t, slot) {
    return !!(slot?.plannedBranch && t?.kind === "slot" && t.exists && !t.readOnly && !t.archived &&
        t.branch === slot.plannedBranch && t.ahead > 0 && t.behind > 0 && !t.dirtyTracked && !t.dirtyUntracked &&
        Array.isArray(t.conflict) && !t.conflict.length && !t.verdict?.merged && !(t.deps || []).some(d => !d.merged));
}

export function syncBeforeChecks(t, slot, relation = "unknown") {
    return canUpdateBase(t,slot) && (readyDependency(t) || relation === "overlap");
}
