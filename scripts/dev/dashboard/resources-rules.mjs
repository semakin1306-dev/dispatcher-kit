// resources-rules.mjs — ресурсы машины до прогона (Д3): место на диске, сужение воркеров после сбоя, потолок OOM.
// Правила чистые: их зовёт preflight/shard, тесты держат пороги.

/** Минимумы по умолчанию: свободное место и inode-ы, ниже которых прогон не начинаем. */
export const DISK_MIN_GB = 5;
export const INODES_MIN_PCT = 10;

/**
 * Хватает ли места до прогона. Замеры — с машины (`df -B1 --output=avail,iavail`), старые замеры не считаем свежими.
 * @returns {{ok:boolean, why:string}}
 */
export function diskGate({ freeGB = null, freeInodesPct = null, minGB = DISK_MIN_GB, minInodesPct = INODES_MIN_PCT, measuredAt = 0, now = Date.now(), maxAgeMs = 10 * 60e3 } = {}) {
    if (freeGB == null) return { ok: false, why: "нет свежих замеров диска" };
    if (measuredAt && now - measuredAt > maxAgeMs) return { ok: false, why: "замеры диска устарели (" + Math.round((now - measuredAt) / 60000) + " мин)" };
    if (freeGB < minGB) return { ok: false, why: "нужна очистка: свободно " + freeGB.toFixed(1) + " ГБ, порог " + minGB + " ГБ" };
    if (freeInodesPct != null && freeInodesPct < minInodesPct) return { ok: false, why: "мало inode: свободно " + freeInodesPct.toFixed(1) + " %, порог " + minInodesPct + " %" };
    return { ok: true, why: "" };
}

/** Воркеры после инфраструктурного сбоя: половина до двух зелёных подряд (BL-0009). */
export function narrowWorkers(workers, { lastEnvFail = "", greenStreak = 0 } = {}) {
    const base = Math.max(1, Number(workers) || 1);
    if (!lastEnvFail || greenStreak >= 2) return { workers: base, narrowed: false, why: "" };
    return { workers: Math.max(1, Math.floor(base / 2)), narrowed: true, why: "воркеры сужены после " + lastEnvFail + ": " + base + " → " + Math.max(1, Math.floor(base / 2)) };
}

/** Второй OOM подряд — не повторять, а менять конфигурацию (BL-0067). */
export function oomAfter(count, { workers = 0, memLimitMB = 0 } = {}) {
    if (count < 2) return { act: "retry", why: "первый OOM: меньшие воркеры" };
    return {
        act: "config",
        why: "второй OOM подряд: нужно менять конфигурацию запуска (воркеры " + workers + ", память " + memLimitMB + " МБ, машина)",
    };
}

/** Готова ли папка к первому регрессу: node_modules есть, dist не старше lock-файла (BL-0181). */
export function envPrepareNeeded({ hasNodeModules = true, distMtime = 0, lockMtime = 0 } = {}) {
    if (!hasNodeModules) return { needed: true, why: "нет node_modules" };
    if (distMtime && lockMtime && distMtime < lockMtime) return { needed: true, why: "dist старше lock-файла" };
    return { needed: false, why: "" };
}
