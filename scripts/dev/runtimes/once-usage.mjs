// Ответы разовых CLI. Отсутствие телеметрии не означает бесплатный вызов.
export function onceUsage(runtime, raw) {
    let found = false;
    const counts = { in: 0, out: 0, cr: 0, cw: 0 };
    const n = x => Number.isSafeInteger(x) && x > 0 ? x : 0;
    for (const line of raw.split("\n")) {
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (!m) continue;
        if (runtime === "opencode" && m.type === "step_finish" && m.part?.tokens) {
            const t = m.part.tokens;
            counts.in += n(t.input);
            counts.out += n(t.output) + n(t.reasoning);
            counts.cr += n(t.cache?.read);
            counts.cw += n(t.cache?.write);
        } else if ((runtime === "codex" && m.type === "turn.completed" || runtime === "claude" && m.type === "result") && m.usage) {
            const u = m.usage;
            counts.in += n(u.input_tokens);
            counts.out += n(u.output_tokens);
            counts.cr += n(u.cached_input_tokens ?? u.cache_read_input_tokens);
            counts.cw += n(u.cache_creation_input_tokens ?? u.cache_write_input_tokens);
        } else continue;
        found = true;
    }
    return found ? counts : null;
}
