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
