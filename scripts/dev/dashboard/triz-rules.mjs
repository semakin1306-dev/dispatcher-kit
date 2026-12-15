import { economyOf, tokenParts } from "./token-stats.mjs";
// ТРИЗ в действующем эпике. В модель уходят только номера волн и прогонов, без текста из логов.
import { normWave } from "./train-rules.mjs";

export const WEEK = 7 * 86400e3;
const wave = t => normWave(t.train ? t.current : t.wave || t.plannedBranch || t.key);
const active = t => !t.readOnly && !t.archived && (t.train ? !!t.current : !t.verdict?.merged);
const signal = (kind, id, text) => ({ kind, id: kind + "/" + id, text });

// Вершины графа — слоты и отдельные вагоны. Очередь также задаёт неявный порядок.
export function cycles(trees) {
    const graph = new Map(), labels = new Map();
    for (const t of trees) {
        if (!t.train) {
            if (t.verdict?.merged) continue;
            graph.set(t.key, (t.deps || []).filter(d => !d.merged).map(d => d.key));
            labels.set(t.key, t.tag);
            continue;
        }
        let prev;
        for (const w of t.wagons || []) {
            if (w.state === "staging") continue;
            const deps = (w.after || []).map(x => x.split("@")[0]);
            if (prev) deps.push(prev);
            graph.set(w.wave, deps);
            labels.set(w.wave, t.tag + "/" + w.wave);
            prev = w.wave;
        }
    }
    const seen = new Set(), path = [], found = [];
    function visit(k) {
        if (!graph.has(k)) return;
        const at = path.indexOf(k);
        if (at >= 0) {
            const loop = path.slice(at);
            found.push(signal("cycle", [...loop].sort().join(","), "Замкнутое ожидание " +
                [...loop, k].map(n => labels.get(n)).join(" → ") + ". Найди минимальную зависимость, которую можно заменить контрактом."));
            return;
        }
        if (seen.has(k)) return;
        seen.add(k);
        path.push(k);
        for (const dep of graph.get(k)) visit(dep);
        path.pop();
    }
    for (const k of graph.keys()) visit(k);
    return found;
}

export function repeated(trees, jobs, checks, now) {
    const slots = new Map(trees.filter(active).map(t => [t.key, t]));
    const last = new Map(), found = [], passed = new Map();
    for (const j of jobs) {
        const t = slots.get(j.tree), w = t && wave(t);
        if (!w || j.status !== "ok" || j.baseline || (t.train && j.trizWave !== w)) continue;
        const id = JSON.stringify([w, j.task, j.input || ""]);
        if ((passed.get(id)?.queuedAt ?? -1) < j.queuedAt) passed.set(id, j);
    }
    // Сначала последний результат. Зелёный закрывает серию, повтор без изменения кода её не продвигает.
    for (const j of [...jobs].sort((a,b) => b.queuedAt - a.queuedAt)) {
        const t = slots.get(j.tree), w = t && wave(t);
        if (!w || !checks.has(j.task) || j.queuedAt < now - WEEK || j.baseline || j.cancelled ||
            j.infra || j.envFail || j.hung || j.timedOut || j.status === "skipped" || j.status === "interrupted") continue;
        if (t.train && j.trizWave !== w) continue;
        const id = JSON.stringify([w, j.task, j.input || ""]);
        const latest = last.get(id);
        if (latest === null) continue;
        if (j.status !== "fail" || !j.fpEnd || j.fpStart !== j.fpEnd) { last.set(id, null); continue; }
        if (!latest) {
            last.set(id, (!t.fp || j.fpEnd === t.fp) ? j : null);
        } else if (latest.fpEnd !== j.fpEnd) {
            found.push(signal("repeat", id + "/" + (passed.get(id)?.id || ""), w + " " + j.task + " упала на разных версиях (" + j.id + ", " + latest.id +
                "). Сверь причины. Если разные, разбери их отдельно. Если одна, пересмотри гипотезу до следующей правки."));
            last.set(id, null);
        }
    }
    return found;
}

// Сравниваем волны внутри одного эпика. У Codex чтение кэша уже включено во вход.
export function overBudget(trees, events, now) {
    const slots = new Map(trees.map(t => [t.key, t])), totals = new Map(), runtime = new Map(), issued = new Map();
    const fresh = new Map(), missing = new Set(), largest = new Map();
    for (const e of events) {
        if (e.at < now - WEEK) continue;
        if (e.type === "agent.start") runtime.set(e.key, e.runtime);
        if (e.type === "train.wagon") issued.set(e.tree, e.wave);
        const t = slots.get(e.key);
        if (!t || !["agent.turn", "agent.service"].includes(e.type)) continue;
        const w = normWave(e.wave || (t.train ? issued.get(e.key) : wave(t)));
        const rt = e.runtime || runtime.get(e.key);
        if (!w || !rt) continue;
        const p = tokenParts({ ...e, runtime: rt }), n = p.tokens;
        if (!n || e.measured === false) missing.add(w);
        fresh.set(w, (fresh.get(w) || 0) + p.in + p.out);
        if (p.in + p.out > (largest.get(w)?.n || 0)) largest.set(w, { n: p.in + p.out, kind: e.purpose || e.reason || "ход" });
        if (n > 0) totals.set(w, (totals.get(w) || 0) + n);
    }
    for (const w of missing) totals.delete(w);
    if (totals.size < 3) return [];
    const sum = [...totals.values()].reduce((a,b) => a+b, 0), found = [];
    for (const t of trees.filter(active)) {
        const w = wave(t), n = totals.get(w);
        if (!n) continue;
        const mean = (sum - n) / (totals.size - 1);
        const avg = [...totals.keys()].filter(k => k !== w).reduce((a,k) => a + fresh.get(k), 0) / (totals.size - 1);
        const ev = events.filter(e => e.at >= now-WEEK && normWave(e.wave) === w && (e.tree || e.key) === t.key);
        const stats = economyOf(ev);
        const extra = " Больше всего вне кеша — " + (stats.decisions[0]?.name || "нет разбивки") + " " + (stats.decisions[0]?.fresh || 0) +
            ". Повторных чтений " + stats.rereads + ", ходов без заметного действия " + stats.idle.calls + ", повторная приёмка " + stats.repeated.fresh +
            ", самая дорогая перепроверка замечания " + Math.round(stats.findings[0]?.fresh || 0) + ".";
        const hot = stats.observed && fresh.get(w) > 1.5 * avg && fresh.get(w) > 50000;
        if (n > mean || hot) found.push(signal("tokens", w, w + " за 7 дней " + n + " учтённых токенов слота, среднее других волн " +
            Math.round(mean) + " (волн " + (totals.size - 1) + "). Вне кеша с ответами " + fresh.get(w) +
            ", максимум за вызов " + (largest.get(w)?.n || 0) + " (" + (largest.get(w)?.kind || "ход") + ")." + extra + " Проверь повторы контекста. Сохрани обязательные проверки."));
    }
    return found;
}

export function advice(batch) {
    return "[Диспетчерская · ТРИЗ] Короткая диагностика по навыку triz. Только анализ, без команд, правок и запусков. " +
        "Проверь факты, назови мешающее допущение, два требования, имеющийся ресурс и минимальную проверку решения. " +
        "Если противоречия нет, скажи об этом.\n" + batch.map(x => "• " + x.text).join("\n");
}
