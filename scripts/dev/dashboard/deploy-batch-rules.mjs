// deploy-batch-rules.mjs — правила батча выката стенда: не выкатывать на каждый влив и не крутить петлю
// «выкат → приёмка → красный → ещё выкат». Чистые функции, без S, git, файлов и сети.
//
// Зачем. Автовыкат стенда (release.stand.autoDeploy) и автоприёмка (accept.autoRun) сняли ручной труд, но
// 08.12 дали 43 выката и 128 нарезок приёмки за сутки: каждый влив или правка спеки поднимали стенд заново,
// а приёмка бежала на каждом новом выкате. Здесь — когда выкат полезен, а когда это трение.

/** Окно накопления: после удачного выката новый не раньше, чем через 5 минут. */
export const STAND_BATCH_MS = 5 * 60e3;
/** Пауза между попытками выката, в том числе после упавшей попытки. */
export const STAND_COOLDOWN_MS = 10 * 60e3;
/** Пауза после красной приёмки: сначала правка спеки/данных, потом новый выкат. */
export const STAND_RED_RETRY_MS = 15 * 60e3;

/**
 * Решение о выкате стенда.
 * due — standDeployDue(...): все слоты с работой дошли до staging;
 * deploying/accepting — идут ли выкат/приёмка;
 * lastOkAt/lastAttemptAt/lastAcceptAt — времена последних событий (мс);
 * lastAcceptRed — последняя приёмка закончилась красным;
 * pending — сколько волн ждут станции «На стенде».
 * → { ok, why, waitMs } — waitMs — сколько ещё ждать, если причина временная.
 */
export function standBatchDecision({
    due = false,
    deploying = false,
    accepting = false,
    seeding = false,
    lastOkAt = 0,
    lastAttemptAt = 0,
    lastAcceptAt = 0,
    lastAcceptRed = false,
    pending = 0,
    now = Date.now(),
    batchMs = STAND_BATCH_MS,
    cooldownMs = STAND_COOLDOWN_MS,
    redRetryMs = STAND_RED_RETRY_MS,
    minWaves = 1,
} = {}) {
    if (!due)
        return { ok: false, why: "нет готовых волн", waitMs: 0 };
    if (deploying)
        return { ok: false, why: "выкат уже идёт", waitMs: 0 };
    if (accepting)
        return { ok: false, why: "идёт приёмка — выкат подождёт её итога", waitMs: 0 };
    if (seeding)
        return { ok: false, why: "идёт сид/подготовка стенда — выкат подождёт", waitMs: 0 };
    if (pending < minWaves)
        return { ok: false, why: "ждут стенда " + pending + " из " + minWaves + " волн", waitMs: 0 };
    const sinceAttempt = now - Number(lastAttemptAt || 0);
    const sinceOk = now - Number(lastOkAt || 0);
    if (lastAcceptRed && now - Number(lastAcceptAt || 0) < redRetryMs)
        return { ok: false, why: "приёмка красная — сначала правка, потом выкат", waitMs: redRetryMs - (now - Number(lastAcceptAt || 0)) };
    if (sinceOk < batchMs)
        return { ok: false, why: "окно накопления после прошлого выката", waitMs: batchMs - sinceOk };
    if (sinceAttempt < cooldownMs)
        return { ok: false, why: "пауза между попытками выката", waitMs: cooldownMs - sinceAttempt };
    return { ok: true, why: "пора: " + pending + " волн ждут стенда", waitMs: 0 };
}

/** Ближайшее из времён; 0 — если ни одного. Для lastOkAt/lastAttemptAt/lastAcceptAt из списка прогонов. */
export const latest = (list = []) => Math.max(0, ...list.map((x) => Number((x && (x.endedAt || x.startedAt || x.queuedAt)) || 0)));
