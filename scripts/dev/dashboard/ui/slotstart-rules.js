// slotstart-rules.js — какие карточки «слот готов» берёт кнопка «Запустить все слоты».
//
// Правила простые: только карточки старта слота, только ещё не отправленные, по одной на слот.
// Модуль не рисует и не ходит в сеть: страница даёт список и отправку, а он считает, что вышло.

/** Карточки старта слотов, которые ещё не запускались и не стоят в очереди. Один слот — одна карточка. */
export function readySlotCards(inbox = [], pending = new Set()) {
    const seen = new Set(), out = [];
    for (const card of inbox) {
        if (!card || card.kind !== "slotstart" || !card.id)
            continue;
        if (card.sending || card.queued || card.waitingStart || pending.has("ib|" + card.id))
            continue;
        if (card.tree) {
            if (seen.has(card.tree))
                continue;
            seen.add(card.tree);
        }
        out.push(card);
    }
    return out;
}

/**
 * Запустить карточки по очереди. Ошибка одного слота не останавливает остальные: владелец должен
 * получить и запущенные слоты, и список тех, кому не хватило места (память, занятый агент и т. п.).
 * Сервер отвечает 202/waiting, когда упёрся предел агентов: такой слот поднимется сам, его считаем отдельно.
 */
export async function startAllSlots(cards, send) {
    const bad = [];
    let ok = 0, queued = 0;
    for (const card of cards) {
        try {
            const r = await send(card);
            if (r && r.waiting)
                queued++;
            else
                ok++;
        }
        catch (err) {
            bad.push({ card, error: err });
        }
    }
    return { ok, queued, total: cards.length, bad };
}

/** Подпись кнопки общего запуска: «Запустить все слоты (5)». */
export function startAllText(n) {
    return "Запустить все слоты" + (n > 0 ? " (" + n + ")" : "");
}
