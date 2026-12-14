// Codex включает чтение кеша во вход. В отчёте вход и кеш хранятся раздельно.
export function tokenParts(e) {
    const n = x => Number.isFinite(+x) ? Math.max(0, +x) : 0;
    const limit = e.runtime === "codex" ? n(e.in) : Infinity;
    const cr = Math.min(limit, n(e.cr)), cw = Math.min(limit - cr, n(e.cw)), out = n(e.out);
    const input = Math.max(0, n(e.in) - (e.runtime === "codex" ? cr + cw : 0));
    return { in: input, out, cr, cw, tokens: input + out + cr + cw };
}

// token-stats.mjs — расход токенов по слоту и волне из журнала ходов (`agent.turn`): сумма и контекст. Выводится
// в карточке слота и в «Ходе эпика»: видно, сколько волна стоила и не перечитывает ли агент контекст.
//
// Считаем за окно (по умолчанию 7 дней): журнал хранит недели, а волна живёт днями. Контекст на ход (ctx) — то, что
// перечитывается каждый раунд; сумма — вход, ответ и кеш.

export const TOKEN_WINDOW_DAYS = 7;

/** Сводка по ходам журнала: { byKey: {key: {turns, in, out, cr, cw, tokens, ctxMax, ctxAvg}}, total }. */
export function tokenStatsOf(events, now = Date.now(), days = TOKEN_WINDOW_DAYS) {
    const since = now - Math.max(1, days) * 86400e3, byKey = {};
    const services = {}, runtime = new Map();
    let total = { turns: 0, in: 0, out: 0, cr: 0, cw: 0, tokens: 0 };
    for (const e of events || []) {
        if (e?.type === "agent.start") runtime.set(e.key, e.runtime);
        if (!e || !["agent.turn", "agent.service"].includes(e.type) || !(e.at >= since) || !e.key)
            continue;
        const r = byKey[e.key] || (byKey[e.key] = { turns: 0, in: 0, out: 0, cr: 0, cw: 0, tokens: 0, ctxMax: 0, ctxSum: 0 });
        const n = (v) => Math.max(0, Number(v) || 0);
        const { in: inT, out, cr, cw, tokens } = tokenParts({ ...e, runtime: e.runtime || runtime.get(e.key) });
        const ctx = n(e.ctx);
        if (e.type === "agent.service") {
            const s = services[e.purpose] ||= { calls: 0, unknown: 0, tokens: 0 };
            s.calls++;
            if (!e.measured) s.unknown++;
            s.tokens += tokens;
        } else {
            r.turns++;
            total.turns++;
        }
        r.in += inT;
        r.out += out;
        r.cr += cr;
        r.cw += cw;
        r.tokens += inT + out + cr + cw;
        r.ctxSum += ctx;
        if (ctx > r.ctxMax)
            r.ctxMax = ctx;
        total.in += inT;
        total.out += out;
        total.cr += cr;
        total.cw += cw;
        total.tokens += inT + out + cr + cw;
    }
    for (const r of Object.values(byKey)) {
        r.ctxAvg = r.turns ? Math.round(r.ctxSum / r.turns) : 0;
        delete r.ctxSum;
    }
    return { byKey, total, services, now, days };
}

/** Короткая запись числа: 12,3 тыс., 4,5 млн. */
export const shortTokens = (n) => {
    const v = Math.max(0, Number(n) || 0);
    if (v >= 1e9)
        return (v / 1e9).toFixed(1).replace(".", ",") + " млрд";
    if (v >= 1e6)
        return (v / 1e6).toFixed(1).replace(".", ",") + " млн";
    if (v >= 1e3)
        return (v / 1e3).toFixed(1).replace(".", ",") + " тыс.";
    return String(Math.round(v));
};
