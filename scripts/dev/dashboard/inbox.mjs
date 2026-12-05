// inbox.mjs — файл карточек «Ждут вашего действия» (S.inbox): запись и номер новой карточки.
import { readJson, saveJson } from "./store.mjs";
import path from "node:path";
import { S } from "./state.mjs";
import { DATA } from "./config.mjs";
import { bumpVer } from "./events.mjs";
import { findDuplicateQuestion, sameQuestion, subscribeQuestion } from "./inbox-rules.mjs";

export const INBOX_FILE = path.join(DATA, "inbox.json");
/** Память ответов владельца: вопрос → ответ. Переживает сессии и перезапуски (BL: не спрашивать отвеченное). */
export const OWNER_ANSWERS_FILE = path.join(DATA, "owner-answers.json");
const ANSWERS_MAX = 120;

export const saveInbox = () => {
    bumpVer("inbox");
    saveJson(INBOX_FILE, S.inbox.slice(-60));
};

export const inboxCards = () => S.inbox;

export const addCard = (card) => {
    S.inbox.push(card);
};

/**
 * Карточка вопроса владельцу с дедупом (BL-0041): тот же вопрос от другого дерева не заводит вторую карточку,
 * а подписывает существующую («спрошено также Т2, П4»). Ответ владельца уходит всем подписчикам.
 */
export const addOwnerQuestion = (card) => {
    const dup = findDuplicateQuestion(S.inbox, card.text);
    if (dup) {
        subscribeQuestion(dup.card, card.tree);
        bumpVer("inbox");
        return dup.card;
    }
    addCard(card);
    return card;
};

export const keepCards = (pred) => {
    S.inbox = S.inbox.filter(pred);
};

export function loadInbox() {
    S.inbox = readJson(INBOX_FILE, []) || [];
    S.ownerAnswers = readJson(OWNER_ANSWERS_FILE, []) || [];
}

/** Запомнить ответ владельца: тот же вопрос (по смыслу) заменяет прежний ответ, список не растёт бесконечно. */
export function rememberOwnerAnswer(question, answer, { by = "", at = Date.now() } = {}) {
    const q = String(question || "").trim(), a = String(answer || "").trim();
    if (!q || !a)
        return null;
    const list = S.ownerAnswers || (S.ownerAnswers = []);
    const rec = { q, a, at, ...(by ? { by } : {}) };
    const i = list.findIndex((x) => x && x.q && sameQuestion(x.q, q));
    if (i >= 0)
        list[i] = rec;
    else
        list.push(rec);
    S.ownerAnswers = list.slice(-ANSWERS_MAX);
    saveJson(OWNER_ANSWERS_FILE, S.ownerAnswers);
    return rec;
}

export const ownerAnswers = () => S.ownerAnswers || [];

export const ibId = () => "ib" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
