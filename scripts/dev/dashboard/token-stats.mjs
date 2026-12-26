// Codex включает чтение кеша во вход. В отчёте вход и кеш хранятся раздельно.
export function tokenParts(e) {
    const n = x => Number.isFinite(+x) ? Math.max(0, +x) : 0;
    const limit = e.runtime === "codex" ? n(e.in) : Infinity;
    // Служебные вызовы могут сохранять исходные имена полей рантайма. Приоритет тот же, что в charge.
    const cr = Math.min(limit, n(e.cacheRead ?? e.cr)), cw = Math.min(limit - cr, n(e.cacheWrite ?? e.cw)), out = n(e.out);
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
            if (e.wave && typeof e.ok === "boolean" && (!r.lastTurn || r.lastTurn.at < e.at))
                r.lastTurn = { at: e.at, wave: e.wave, ok: e.ok };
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

// Только наблюдение. Для замера длинного контекста сессии не сбрасываются.
export function economyOf(events) {
    const row = () => ({ calls: 0, missing: 0, tokens: 0, fresh: 0, output: 0, cached: 0 });
    const total = row(), reasons = new Map(), waves = new Map(), contexts = new Map();
    const actions = new Map(), resolved = new Set();
    const decisions = new Map(), sessions = new Map(), findings = new Map(), wakes = new Map(), calls = [];
    const repeated = row(), idle = row();
    const cache = {read:0, written:0, input:0, percent:null};
    let reads = 0, rereads = 0, observed = 0;
    for (const e of events) {
        if (e.type === "review.verdict") for (const id of e.resolved || []) resolved.add(id);
        if (e.turnId && e.type === "orch.command") {
            if (!actions.has(e.turnId)) actions.set(e.turnId, new Set());
            actions.get(e.turnId).add(e.cmd);
        }
    }
    const continued = new Set(events.filter(e => e.type === "review.resume" && e.continued).map(e => e.id + ":" + e.reviewer));
    const counts = { notices: 0, plans: 0, checks: 0, toolFree: 0, resumed: 0, reset: 0 };
    for (const e of events) {
        if (e.type === "relay.notice") counts.notices++;
        if (e.type === "accept.plan") counts.plans++;
        if (e.type === "regress.auto") counts.checks++;
        if (e.type === "review.resume") {
            if (e.continued) counts.resumed++;
            if (e.reset) counts.reset++;
        }
        if (!["agent.turn","agent.service"].includes(e.type)) continue;
        const service = e.type === "agent.service";
        if (!service && e.tools === 0) counts.toolFree++;
        const role = String(e.key).startsWith("orchestrator@") ? "orch" : "slot";
        const resumed = service && (e.continued ?? continued.has(e.jobId + ":" + String(e.purpose).replace(/^review-/, "")));
        const reason = service ? (e.purpose || "service") + (resumed ? "/resume" : "") : role + "/" + (e.reason || "unknown");
        const p = tokenParts(e);
        const add = r => {
            r.calls++;
            if (e.measured === false || !p.tokens) r.missing++;
            r.tokens += p.tokens;
            r.fresh += p.in + p.out;
            r.output += p.out;
            r.cached += p.cr + p.cw;
        };
        function bump(map, key) {
            if (!map.has(key)) map.set(key, row());
            add(map.get(key));
        }
        if (e.measured !== false) {
            cache.read += p.cr;
            cache.written += p.cw;
            cache.input += p.in + p.cr + p.cw;
        }
        add(total);
        bump(reasons, reason);
        if (e.wave) bump(waves, e.wave.toUpperCase());
        const fresh = p.in + p.out, measured = e.measured !== false && !!p.tokens;
        const cmds = actions.get(e.turnId);
        const decision = cmds?.size ? [...cmds].sort().join(" + ") : e.decision || (e.edits ? "Изменение файлов" : e.action ? "Действие" : reason);
        bump(decisions, decision);
        if (measured) calls.push({ fresh, reason, decision, at: e.at, key: e.key, wave: e.wave, job: e.jobId, id: e.callId || e.turnId });
        if (e.repeated && ["accept-ui", "checklist", "acceptance"].includes(e.purpose || e.reason)) add(repeated);
        if (!service) {
            if (role === "orch") bump(wakes, e.reason || "нет данных");
            if (e.session) bump(sessions, role + " " + e.session);
            if (typeof e.edits === "number") {
                observed++;
                reads += e.reads || 0;
                rereads += e.rereads || 0;
                if (!e.edits && !cmds?.size && !e.action && (!e.decision || ["ПРИНЯЛ","ЖДУ"].includes(e.decision))) add(idle);
            }
        }
        // Одна перепроверка может касаться нескольких карточек. Делим поровну, не умножаем расход.
        const ids = [...new Set(e.findingIds || [])];
        for (const id of ids) {
            const item = findings.get(id) || { id, calls: 0, fresh: 0, repair: 0, review: 0, missing: 0, resolved: resolved.has(id) };
            item.calls++;
            if (measured) {
                item.fresh += fresh / ids.length;
                item[service ? "review" : "repair"] += fresh / ids.length;
            }
            else item.missing++;
            findings.set(id, item);
        }
        if (!service && typeof e.rotationCandidate === "boolean") bump(contexts, role + (e.rotationCandidate ? "/long" : "/regular"));
    }
    const sorted = m => [...m].map(([name,value]) => ({name,...value})).sort((a,b) => b.fresh - a.fresh);
    calls.sort((a,b) => b.fresh - a.fresh);
    let half = 0, sum = 0;
    while (half < calls.length && sum < total.fresh / 2) sum += calls[half++].fresh;
    if (cache.input) cache.percent = Math.round(100 * cache.read / cache.input);
    return { total, cache, counts, half, top: calls.slice(0, 10), reads, rereads, observed, idle, repeated,
        decisions: sorted(decisions), wakes: sorted(wakes), sessions: sorted(sessions),
        findings: [...findings.values()].sort((a,b) => b.fresh - a.fresh),
        reasons: sorted(reasons), waves: sorted(waves), contexts: sorted(contexts) };
}

// Счётчики одного явно указанного управляющего чата. Текст сообщений в отчёт не попадает.
export async function externalUsage(lines, from, to) {
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw Error("Неверное окно расхода");
    let prev, last, samples = 0, incomplete = false;
    const total = { input:0, cached:0, output:0 };
    for await (const line of lines) {
        if (!line.includes("token_count")) continue;
        let e;
        try { e = JSON.parse(line); } catch { incomplete = true; continue; }
        if (e.payload?.type !== "token_count") continue;
        const u = e.payload.info?.total_token_usage, at = Date.parse(e.timestamp);
        if (!u || at > to) continue;
        const next = { input:u.input_tokens, cached:u.cached_input_tokens, output:u.output_tokens };
        if (!Number.isFinite(at) || !Object.values(next).every(n => Number.isSafeInteger(n) && n >= 0)) { incomplete = true; continue; }
        if (at >= from) {
            if (!prev || at < last || Object.keys(next).some(k => next[k] < prev[k]) || next.cached-prev.cached > next.input-prev.input) incomplete = true;
            else if (next.input !== prev.input || next.output !== prev.output) {
                for (const k of Object.keys(total)) total[k] += next[k]-prev[k];
                samples++;
            }
        }
        prev = next;
        last = at;
    }
    return { ...total, samples, last, incomplete:incomplete || !samples, charged:total.input-total.cached+total.output };
}
