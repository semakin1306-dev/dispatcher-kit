// Наблюдаем смену замечаний отдельно от возврата незакрытого пункта.
// Используем только итоги этой волны. Тексты и названия файлов в правила не попадают.
import { prompt } from "../prompts.mjs";

export function reviewCycle(reviews) {
    let rounds = 0, replaced = 0, pending = 0;
    for (const r of reviews) {
        if (!r?.verdict) continue;
        if (r.verdict === "ЗА") {
            rounds = replaced = pending = 0;
            continue;
        }
        rounds++;
        if (!r.rechecked?.length) continue;
        if (r.rechecked.every(f => f.confirmed === true)) replaced++;
        else pending++;
    }
    return { rounds, replaced, pending };
}

export function cycleHint(cycle) {
    if (!(cycle?.rounds >= 2)) return "";
    return prompt("review-cycle") + "\nКругов без одобрения — " + cycle.rounds +
        ". Сменился весь набор замечаний — " + cycle.replaced + ". Остались прежние — " + cycle.pending + ".";
}

// Эвристика выбирает пример для проверки, никогда не определяет вердикт.
export function collectionHint(patch) {
    const changed = patch.split("\n").filter(l => /^[+-]/.test(l) && !/^(?:---|\+\+\+) /.test(l)).join("\n");
    return /\.(?:filter|map|find|some|every)\s*\(|for\s*\([^)]*\bof\b/.test(changed) &&
        /\b(?:expect|assert|toMatchObject|objectContaining|arrayContaining)\b/.test(changed) ? prompt("review-collection") : "";
}

// В снимке новый файл хранится без префиксов строк git diff.
// Знаки добавляются только для анализа, передаваемый код не меняется.
export function changedExamples(parts, additions) {
    return [...parts.map(p => p.block), ...additions.map(p => p.block.replace(/^/gm, "+"))].join("\n");
}

export function reviewReturns(jobs) {
    const waves = new Map();
    for (const j of jobs) {
        const r = j.review;
        if (j.cancelled || !r?.verdict || !j.reviewWave || !j.tree) continue;
        const key = JSON.stringify([j.epic,j.tree,j.reviewWave]);
        if (!waves.has(key)) waves.set(key,{tree:j.tree,wave:j.reviewWave,rounds:0,replaced:0,pending:0});
        const item = waves.get(key);
        item.rounds++;
        if (r.verdict === "ЗА" || !r.rechecked?.length) continue;
        if (r.rechecked.every(f => f.confirmed === true)) item.replaced++;
        else item.pending++;
    }
    return [...waves.values()].filter(x => x.replaced || x.pending);
}
