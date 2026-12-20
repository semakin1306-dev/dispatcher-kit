// auto-owner.mjs — режим «без владельца»: пока он включён, вопросы агента получают ответ вариантом, который агент сам
// отметил рекомендованным. Вопросы о деньгах, правах, персональных данных и проде ждут человека. Чистые функции.
import { ownerQuestions, recommended } from "./owner-options.mjs";

export const AUTO_OWNER_HOURS = 12;
export const AUTO_ON_RE = /ночн[а-яё]*\s+режим|без\s+меня|отвечай\s+за\s+меня|разрешай\s+вопрос/i;
export const AUTO_OFF_RE = /я\s+(тут|здесь|вернулся|проснулся)|стоп\s+автоответ|выключи\s+автоответ/i;
export const HUMAN_ONLY_RE = new RegExp([
    /деньг|денеж|ставк|комисс|выплат|оферт|персональн|согласи|юрид|права\s+доступа|роль|прод(?![а-яё])|продакш|production|main\b|релиз/,
    /выкат|депло|миграци|удал(?:ить|ение)\s+(?:все|данные|базу)|секрет|парол|плат[её]ж|доступ к/,
].map(r => r.source).join("|"), "i");
// Отдельное разрешение текущего ночного режима не становится постоянным разрешением в памяти.
export const singleDecision = q => HUMAN_ONLY_RE.test(q) || /влит|влив|влей|коммит|пушить|разреши|запусти|запуск/i.test(q);

/** Наибольший срок ночного режима одним включением, часов. */
export const AUTO_OWNER_MAX_HOURS = 48;

/** Срок ночного режима на hours часов от now (не больше AUTO_OWNER_MAX_HOURS); 0 и меньше — выключен; не число — 12 ч. */
export function autoOwnerUntil(hours, now = Date.now()) {
    const h = hours === undefined || hours === null || hours === "" ? AUTO_OWNER_HOURS : Number(String(hours).replace(",", "."));
    if (!Number.isFinite(h))
        return now + AUTO_OWNER_HOURS * 3600e3;
    return h <= 0 ? 0 : now + Math.min(h, AUTO_OWNER_MAX_HOURS) * 3600e3;
}

export function autoOwnerToggle(text, now = Date.now()) {
    const s = String(text || "");
    if (AUTO_OFF_RE.test(s))
        return 0;
    if (AUTO_ON_RE.test(s)) {
        // «ночной режим на 6 часов» — свой срок; без срока — 12 ч
        const m = /(?:^|\s)на\s+(\d{1,2}(?:[.,]\d)?)\s*(?:ч(?![а-яё])|час)/i.exec(s);
        return autoOwnerUntil(m ? m[1] : undefined, now);
    }
    return null;
}

export function autoAnswer(q) {
    let items = ownerQuestions("Вопросы владельцу:\n" + String(q || ""));
    if (!items.length && String(q || "").trim())
        items = ownerQuestions("Вопросы владельцу:\n1. " + String(q).trim());
    const answers = [], skipped = [];
    for (const it of items) {
        const all = it.text + " " + it.options.map((o) => o.v).join(" ");
        if (HUMAN_ONLY_RE.test(all)) {
            skipped.push(it.n);
            continue;
        }
        const o = recommended(it);
        if (o) {
            answers.push("Вопрос " + it.n + ": (" + o.k + ") " + o.v);
            continue;
        }
        skipped.push(it.n);
    }
    if (!answers.length)
        return null;
    return {
        text:
            "Автоответ владельца (режим «без владельца», рекомендованные варианты): " +
            answers.join("; ") +
            "." +
            (skipped.length ? " Вопросы " + skipped.join(", ") + " ждут владельца — их не трогаю." : ""),
        skipped,
    };
}
