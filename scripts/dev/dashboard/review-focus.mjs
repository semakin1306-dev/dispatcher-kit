// Выбираем примеры по текущим путям. Это дополнение к обязательным проверкам.
// Не вставляем в инструкции текст из файлов, имена веток или старые ответы модели.
import { prompt } from "../prompts.mjs";

const hints = new Map(prompt("review-focus").split(/^## /m).filter(Boolean).map(block => {
    const [key,...lines] = block.split("\n");
    return [key.trim(),lines.join("\n").trim()];
}));

export function focusOf(paths) {
    const names = paths.map(p => String(p).toLowerCase());
    const test = /(?:^|\/)(?:__tests__|tests?|e2e|specs?|fixtures?)(?:\/|$)|[.-](?:spec|test|selftest)\.|playwright|jest\.config|vitest\.config/;
    const doc = /\.(?:mdx?|rst|txt)$/;
    const files = names.filter(f => !doc.test(f));
    if (!files.length) return names.length ? ["docs"] : [];
    const items = [];
    const sample = files.some(f=>/reports?|statistics|pagination|apm-|slo-/.test(f));
    const approval = files.some(f=>/grant|revoke|consent|oauth/.test(f));
    if (files.some(f=>test.test(f))) items.push(files.some(f=>/\.accept\.|playwright|\/e2e\//.test(f)) ? "acceptance" : "tests");
    if (approval) items.push("approval");
    else if (files.some(f=>/auth|permissions?|access|grant|revoke|consent|token|policy|owner|roles?|session|oauth/.test(f))) items.push("access");
    if (files.some(f=>/\.vue$|\.tsx$|composables\/|store\.|hooks\/|connections|polling|cache/.test(f))) items.push("state");
    if (files.some(f=>/\.sh$|\/ops\/|deploy|^scripts\/|\.selftest|check-|runner|guard/.test(f))) items.push("operations");
    if (sample) items.splice(1,0,"sample");
    else if (files.some(f=>/search|filter|query|export|catalog|guides|links/.test(f))) items.push("query");
    if (files.some(f=>/api\/|program|project(?:ion)?|schema|workflows|resolver|terms|cpa|payment|pric|money|rate|payout|import|dto\./.test(f))) {
        items.splice(Math.min(items.length,2),0,"fields");
    }
    return items;
}

// В промпт попадают лишь готовые проверки. Удалённые строки тоже важны при снятии защиты.
function examples(patch) {
    const changed = patch.split("\n").filter(l=>/^[+-]/.test(l) && !/^(?:---|\+\+\+) /.test(l)).join("\n");
    const keys = [];
    if (/toMatchObject|objectContaining|arrayContaining|toHaveProperty/.test(changed)) keys.push("partial");
    if (/\?\?|fallback|override|inherit|default[A-Z_]|priority/.test(changed)) keys.push("priority");
    if (/\b(?:label|title|name)\b/.test(changed) && /\b(?:id|code|key|slug)\b/.test(changed)) keys.push("identity");
    if (/[<>]=|\.(?:min|max|positive|nonnegative)\(/.test(changed)) keys.push("bounds");
    return keys;
}

export function firstReview(paths, sources = "", patch = "") {
    const keys = focusOf(paths);
    const lines = [prompt("review-first")];
    if (sources && sources.length <= 215) lines.push(sources);
    const selected = [];
    const extra = keys.includes("docs") ? [] : examples(patch);
    for (const k of [...keys.slice(0,3),...extra,...keys.slice(3)]) {
        const rule = hints.get(k);
        if (!rule || [...lines, rule].join("\n").length > 1060) continue;
        selected.push(k);
        lines.push(rule);
    }
    return {text:lines.join("\n"),selected};
}
