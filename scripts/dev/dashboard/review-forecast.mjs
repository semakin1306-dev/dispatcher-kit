// Резерв продолжения включает повторное чтение прошлого контекста без скидки за кэш.
// Суммарный вход всех шагов завышает размер контекста, его здесь не используем.
import { coldStart } from "./token-budget.mjs";

export function reviewForecast({context,deltaChars,cleanChars,balance,replan,overrun,requestedClean}) {
    const known = Number.isSafeInteger(context) && context > 0;
    const full = balance?.fullNeed ?? 0;
    const available = balance?.available ?? null;
    const clean = Math.max(full,coldStart(0,cleanChars));
    const resume = known ? Math.max(replan ? full : balance?.need ?? 0,coldStart(context,deltaChars)) : null;
    const reason = requestedClean ? "requested" : overrun ? "overrun" : !known ? "unknown" :
        available !== null && resume > available ? "budget" :
        full && resume > clean ? "cold" : "resume";
    return {reason,context:known ? context : null,resume,clean,available,isolated:reason !== "resume"};
}
