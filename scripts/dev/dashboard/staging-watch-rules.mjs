// staging-watch-rules.mjs — сверка известных вливов волн с тем, что сейчас в staging. Откат или force-push уносит
// merge-коммиты, а станции и приёмка продолжают считать волну влитой. Тревога — в течение 15 минут (BL-0215).
// Лист без импортов — его проверяет node --test staging-watch-rules.test.mjs.

/**
 * known — [{sha, key}], present — Set sha, которые сейчас в staging. → потерянные записи без повторов.
 * Пустой present значит «историю ещё не прочитали», а не «всё исчезло»: не тревожим.
 */
export function lostStagingMerges(known = [], present = new Set()) {
    if (!present || !present.size)
        return [];
    const seen = new Set(), out = [];
    for (const x of known || []) {
        const sha = String((x && x.sha) || "");
        if (!sha || seen.has(sha) || present.has(sha))
            continue;
        seen.add(sha);
        out.push({ ...x, sha });
    }
    return out;
}
