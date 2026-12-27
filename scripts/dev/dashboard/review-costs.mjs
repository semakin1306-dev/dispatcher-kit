// Один запуск может состоять из нескольких платных вызовов. Повтор считаем
// по волне в дереве, включая первый проход до начала окна отчёта.
import { charge } from "./token-budget.mjs";

export function reviewCosts(events, since = 0, epic = "") {
    const seen = new Set(), jobs = new Map(), waves = new Set();
    const result = {calls:0, repeats:0, tokens:0, repeatTokens:0, unknown:0, continued:0, clean:0, waves:0};
    const touched = new Set();
    for (const e of events) {
        if (e.type !== "agent.service" || !e.purpose?.startsWith("review-") || !e.jobId || (epic && e.epic !== epic)) continue;
        if (e.callId && seen.has(e.callId)) continue;
        if (e.callId) seen.add(e.callId);
        const key = JSON.stringify([e.epic,e.key,e.wave]);
        const id = key + "/" + e.jobId;
        if (!jobs.has(id)) jobs.set(id,!!e.wave && waves.has(key));
        if (e.wave) waves.add(key);
        if (e.at < since) continue;
        if (e.wave) touched.add(key);
        const repeat = jobs.get(id);
        result.calls++;
        if (repeat) result.repeats++;
        if (e.continued) result.continued++;
        if (e.clean) result.clean++;
        const n = e.measured && e.accounting?.basis !== "unverified" ? charge(e.runtime,e) : null;
        if (n == null) { result.unknown++; continue; }
        result.tokens += n;
        if (repeat) result.repeatTokens += n;
    }
    result.waves = touched.size;
    return result;
}

// У Flash и Astra один номер задания, но отдельные запросы и счётчики.
export function reviewTraffic(events, since = 0, epic = "") {
    const groups = new Map(), requests = [], pending = new Map();
    for (const e of events) {
        if (epic && e.epic !== epic) continue;
        if (e.type==="agent.service" && e.purpose?.startsWith("review-") && e.jobId) {
            const name = e.runtime+" / "+(e.model || "по умолчанию");
            if (!groups.has(name)) groups.set(name,[]);
            groups.get(name).push(e);
            const key = JSON.stringify([e.epic,e.key,e.jobId,e.purpose]);
            const r = pending.get(key);
            if (r && e.measured && e.accounting?.basis!=="unverified") r.tokens=charge(e.runtime,e);
            pending.delete(key);
            continue;
        }
        const flash=e.type==="review.flash.request";
        if ((!flash && e.type!=="review.request") || e.at<since || !e.id || !e.previous) continue;
        const role=flash ? "flash" : e.reviewer;
        const r={id:e.id,tree:e.tree,model:e.model,previous:e.previous,mode:e.mode,
            patchChars:e.patchChars,chars:e.chars,fullChars:e.fullChars,tokens:null};
        requests.push(r);
        pending.set(JSON.stringify([e.epic,e.tree,e.id,"review-"+role]),r);
    }
    const providers=[...groups].map(([name,rows])=>({name,...reviewCosts(rows,since,epic)})).filter(p=>p.calls);
    return {providers,requests:requests.slice(-10).reverse()};
}
