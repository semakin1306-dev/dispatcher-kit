// agent-state.mjs — состояние агента для панели: работает / ждёт разрешения / простаивает / остановлен.
// Идея Herdr: не искать зависшего — он сам подсвечен. Чистые правила, без S и процессов.
export const AGENT_STATES = ["working", "blocked", "idle", "stopped"];

/**
 * Состояние агента по живым полям: asks — вопросы владельцу, ждущие ответа (блокируют агента),
 * pending — очередь сообщений (агент работает, а не ждёт).
 */
export function agentState({ running = false, busy = false, asks = 0, dead = false } = {}) {
    if (!running || dead)
        return "stopped";
    if (Number(asks) > 0)
        return "blocked";
    return busy ? "working" : "idle";
}

/** Подпись для страницы. */
export const agentStateText = (s) => ({ working: "работает", blocked: "ждёт разрешения", idle: "простаивает", stopped: "остановлен" }[s] || s);
