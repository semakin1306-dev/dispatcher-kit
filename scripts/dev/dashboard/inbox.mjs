// inbox.mjs — файл карточек «Ждут вашего действия» (S.inbox): запись и номер новой карточки.
import { readJson, saveJson, writeJsonSync } from "./store.mjs";
import path from "node:path";
import { singleDecision } from "./auto-owner.mjs";
import { S } from "./state.mjs";
import { DATA } from "./config.mjs";
import { bumpVer } from "./events.mjs";
import { findDuplicateQuestion, subscribeQuestion } from "./inbox-rules.mjs";

export const INBOX_FILE = path.join(DATA, "inbox.json");
/** Память ответов владельца: вопрос → ответ. Переживает сессии и перезапуски (BL: не спрашивать отвеченное). */
export const OWNER_ANSWERS_FILE = path.join(DATA, "owner-answers.json");
const ANSWERS_MAX = 120;

export const saveInbox = (sync = false) => {
    bumpVer("inbox");
    if (sync === true) return writeJsonSync(INBOX_FILE, S.inbox);
    // Это очередь незавершённых действий. Ограничение истории здесь теряло самые старые вопросы.
    return saveJson(INBOX_FILE, S.inbox);
};

export const inboxCards = () => S.inbox;

export const addCard = (card) => {
    S.inbox.push(card);
};

/**
 * Карточка вопроса владельцу с дедупом (BL-0041): тот же вопрос от другого дерева не заводит вторую карточку,
 * а подписывает существующую («спрошено также Т2, П4»). Ответ владельца уходит всем подписчикам.
 */
export const waitsForOwner = (card, tree) => card.kind === "ownerq" && !card.closed && !card.answered &&
    (card.tree === tree || !!card.asked?.includes(tree));

export const addOwnerQuestion = (card) => {
    const dup = findDuplicateQuestion(S.inbox.filter(x => x.text === card.text &&
        (x.tree === card.tree ? x.wave === card.wave : card.epic && x.epic === card.epic && !singleDecision(card.text))), card.text);
    if (dup?.exact && dup.card.text.trim() === card.text.trim()) {
        subscribeQuestion(dup.card, card.tree);
        if (card.sources) dup.card.sources = { ...dup.card.sources, ...card.sources };
        if (card.wave) dup.card.waves = { ...dup.card.waves, [card.tree]: card.wave };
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
    const saved = readJson(INBOX_FILE, []);
    S.inbox = Array.isArray(saved) ? saved : [];
    for (const card of S.inbox) {
        if (card.kind !== "relay" || !card.sending) continue;
        delete card.sending;
        // Прерванную передачу без подтверждения нельзя автоматически исполнить второй раз.
        if (!card.queued) card.note = "Перезапуск во время передачи. Проверьте получение перед повтором.";
    }
    S.ownerAnswers = readJson(OWNER_ANSWERS_FILE, []) || [];
}

/** Запомнить ответ владельца: тот же вопрос (по смыслу) заменяет прежний ответ, список не растёт бесконечно. */
export function rememberOwnerAnswer(question, answer, { by = "", at = Date.now(), epic = "", wave = "", tree = "" } = {}) {
    const q = String(question || "").trim(), a = String(answer || "").trim();
    if (!q || !a)
        return null;
    const list = S.ownerAnswers || (S.ownerAnswers = []);
    const rec = { q, a, at, epic, wave, tree, ...(by ? { by } : {}) };
    const i = list.findIndex((x) => x && x.epic === epic && x.wave === wave && x.tree === tree && x.q === q);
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
