// agent-state.mjs — состояние агента для панели: работает / ждёт разрешения / простаивает / остановлен.
// Идея Herdr: не искать зависшего — он сам подсвечен. Чистые правила, без S и процессов.
export const AGENT_STATES = ["working", "blocked", "idle", "stopped"];

/** Состояние агента по живым полям. pending — вопросы/разрешения, ждущие ответа. */
export function agentState({ running = false, busy = false, pending = 0, dead = false } = {}) {
    if (!running || dead)
        return "stopped";
    if (Number(pending) > 0)
        return "blocked";
    return busy ? "working" : "idle";
}

/** Подпись для страницы. */
export const agentStateText = (s) => ({ working: "работает", blocked: "ждёт разрешения", idle: "простаивает", stopped: "остановлен" }[s] || s);
