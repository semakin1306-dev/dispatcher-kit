// inbox-rules.mjs — вопросы владельцу: нормализация текста, склейка повторов, возраст ожидания.
// Два слота, задавшие один вопрос, дают одну карточку с подписчиками; ответ уходит обоим (BL-0041, BL-0079, BL-0093).

/** Нормализация вопроса: регистр, пробелы, нумерация пунктов и пунктуация — чтобы «1) Влить?» и «влить?» склеились. */
export function normQuestion(text) {
    return String(text || "")
        .toLowerCase()
        .replace(/^\s*(?:[а-яa-z][).]|\d+[).])\s+/gim, "")
        .replace(/[«»"'`.,;:!?()\[\]{}]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/** Ключевые сущности вопроса: номер волны, решение РN, имя файла — совпадение по ним тоже склейка. */
export function questionKeys(text) {
    const t = String(text || "");
    const out = new Set();
    for (const m of t.matchAll(/\bWV-\d+/gi)) out.add(m[0].toUpperCase());
    for (const m of t.matchAll(/[\u0420P]\d+/g)) out.add(m[0].toUpperCase());
    for (const m of t.matchAll(/[\w./-]+\.(?:ts|tsx|js|mjs|vue|json|md|sql)\b/gi)) out.add(m[0].toLowerCase());
    return [...out];
}

/** Открытая карточка вопроса, которая совпадает с текстом: точное совпадение или общие ключевые сущности. */
export function findDuplicateQuestion(cards, text, { ignoreTree = null } = {}) {
    const n = normQuestion(text), keys = questionKeys(text);
    for (const c of cards || []) {
        if (!c || c.kind !== "ownerq" || c.closed || c.answered) continue;
        if (ignoreTree && c.tree === ignoreTree) continue;
        if (normQuestion(c.text) === n) return { card: c, exact: true };
        if (keys.length) {
            const ck = questionKeys(c.text);
            if (ck.some((k) => keys.includes(k))) return { card: c, exact: false };
        }
    }
    return null;
}

/** Подписать на карточку ещё одно дерево: «спрошено также Т2, П4», без второй карточки. */
export function subscribeQuestion(card, tree) {
    if (!card || !tree) return card;
    const asked = new Set([...(card.asked || []), card.tree, tree].filter(Boolean));
    card.asked = [...asked];
    return card;
}

/** Доля общих слов: «Влить WV-1223?» и «Влить WV-1223 после фикса?» — тот же вопрос, а «Влить WV-1224?» — нет. */
const words = (text) => new Set(normQuestion(text).split(" ").filter((w) => w.length > 2));
export function sameQuestion(a, b) {
    if (normQuestion(a) === normQuestion(b)) return true;
    const ka = questionKeys(a), kb = questionKeys(b);
    // Общая волна/файл без общих слов — разные вопросы про одну сущность: этого мало для ответа по памяти.
    const wa = words(a), wb = words(b);
    if (!wa.size || !wb.size) return false;
    let same = 0;
    for (const w of wa) if (wb.has(w)) same++;
    const share = same / Math.min(wa.size, wb.size);
    if (ka.some((k) => kb.includes(k))) return share >= 0.6;
    return share >= 0.8;
}

/**
 * Ответ владельца на этот же вопрос, данный не раньше maxAge: {q, a, at} или null. Память переживает сессии
 * оркестратора и перезапуски — иначе один и тот же вопрос задавали заново (28 вопросов на 9 ответов, 29.11–04.12).
 */
export function recallAnswer(answers, text, { now = Date.now(), maxAgeMs = 14 * 86400e3 } = {}) {
    let best = null;
    for (const a of answers || []) {
        if (!a || !a.q || !a.a || now - (Number(a.at) || 0) > maxAgeMs) continue;
        if (sameQuestion(a.q, text)) {
            if (!best || (a.at || 0) > (best.at || 0)) best = a;
        }
    }
    return best;
}

/** Текст агенту, когда на его вопрос уже есть ответ владельца: действуй по нему, новый вопрос — только про другое. */
export function ownerReuseText(prev, ago = "") {
    return (
        "[Диспетчерская] На этот вопрос владелец уже отвечал" + (ago ? " " + ago : "") + ": «" +
        String((prev && prev.a) || "").replace(/\s+/g, " ").slice(0, 600) +
        "». Действуй по этому ответу. Новый вопрос задавай, только если он про другое."
    );
}

/** Строки памяти ответов для вводной новой сессии оркестратора: вопрос → ответ, свежие последними. */
export function answersBrief(answers, { now = Date.now(), n = 6, maxAgeMs = 14 * 86400e3 } = {}) {
    return (answers || [])
        .filter((a) => a && a.q && a.a && now - (Number(a.at) || 0) <= maxAgeMs)
        .slice(-n)
        .map((a) => "— " + String(a.q).replace(/\s+/g, " ").slice(0, 140) + " → " + String(a.a).replace(/\s+/g, " ").slice(0, 180));
}

/** Вопрос с безопасным дефолтом (рекомендация/«по умолчанию») не блокирует волну: метка «ждём, работаем» (BL-0207). */
export const SAFE_DEFAULT_RE = /рекоменд|по умолчанию|безопасн/i;
export const hasSafeDefault = (text) => SAFE_DEFAULT_RE.test(String(text || ""));

/** Возраст ожидания ответа: «14 ч», «2 сут», «35 мин» (BL-0079). */
export function waitAge(at, now = Date.now()) {
    const ms = Math.max(0, now - Number(at || 0));
    const min = Math.floor(ms / 60000);
    if (min < 60) return min + " мин";
    const h = Math.floor(min / 60);
    if (h < 24) return h + " ч";
    return Math.floor(h / 24) + " сут";
}

/** Самый старый открытый вопрос владельцу: {text, age, tree} или null. */
export function oldestQuestion(cards, now = Date.now()) {
    const open = (cards || []).filter((c) => c && c.kind === "ownerq" && !c.closed && !c.answered);
    if (!open.length) return null;
    const c = open.reduce((a, b) => (Number(a.at || 0) <= Number(b.at || 0) ? a : b));
    return { text: c.text, age: waitAge(c.at, now), tree: c.tree, at: c.at };
}
