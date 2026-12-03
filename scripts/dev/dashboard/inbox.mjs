// inbox.mjs — файл карточек «Ждут вашего действия» (S.inbox): запись и номер новой карточки.
import { readJson, saveJson } from "./store.mjs";
import path from "node:path";
import { S } from "./state.mjs";
import { DATA } from "./config.mjs";
import { bumpVer } from "./events.mjs";
import { findDuplicateQuestion, subscribeQuestion } from "./inbox-rules.mjs";

export const INBOX_FILE = path.join(DATA, "inbox.json");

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
}

export const ibId = () => "ib" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
