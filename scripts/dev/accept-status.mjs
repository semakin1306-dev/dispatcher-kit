#!/usr/bin/env node
// accept-status.mjs — состояние приёмки: принято/ждёт/красное/ручные и что из красного чинить.
// Только чтение API пульта; стенд не трогает.
//   node scripts/dev/accept-status.mjs [--epic <id>] [--json]
import "./select-project.mjs";
import { PORT } from "./dashboard/config.mjs";

const argv = process.argv.slice(2), val = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const B = process.env.DASH_URL || "http://127.0.0.1:" + PORT, EPIC = val("--epic", ""), JSON_OUT = argv.includes("--json");
const get = async (p) => {
    const r = await fetch(B + p, { headers: EPIC ? { "x-dash-epic": EPIC } : {}, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(p + ": " + r.status);
    return r.json();
};
const cut = (s, n = 150) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
};
const isAuto = (x) => x && x.how === "auto";
const isBad = (x) => x && (x.state === "bad" || (x.auto && (x.auto.st === "bad" || x.auto.st === "fail")));
const isTodo = (x) => x && x.state === "todo" && !["ok","bad","fail","flaky"].includes(x.auto?.st);
const LABEL = { env: "окружение", data: "данные", spec: "спека", product: "продукт", unknown: "не разобрано" };
const ACTION = { env: "проверить окружение", data: "проверить стенд", spec: "проверить спеку", product: "проверить продукт", unknown: "разобрать" };

let o;
try { o = await get("/api/accept-state"); }
catch (e) { console.log("Приёмка недоступна (" + B + "): " + e.message); process.exit(2); }
const waves = (o.waves || []).filter(w => !EPIC || w.epic === EPIC).map((w) => {
    const items = w.items || [], auto = items.filter(isAuto), man = items.filter((x) => !isAuto(x));
    return {
        key: w.key, tag: w.tag, title: cut(w.title, 80), verdict: w.verdict || "", onStand: !!w.onStand,
        metrics: w.metrics, passed: auto.filter(x => x.auto?.st === "ok").length, visual: w.ui?.verdict || "", incomplete: w.incomplete?.why || "",
        items: items.length, auto: auto.length, man: man.length,
        bad: items.filter(isBad).length, todo: items.filter(isTodo).length,
        specs: (w.specs || []).length, triage: w.triage || null, redStreak: w.redStreak || 0,
        badItems: items.filter(isBad).map((x) => ({ id: x.id, why: cut(x.auto && x.auto.title ? x.auto.title : x.expect, 160), triage: x.triage || null })),
    };
});
const totals = {
    waves: waves.length,
    accepted: waves.filter((w) => w.verdict === "accepted").length,
    rejected: waves.filter((w) => w.verdict === "rejected").length,
    waiting: waves.filter((w) => !w.verdict).length,
    items: waves.reduce((n, w) => n + w.items, 0),
    passed: waves.reduce((n, w) => n + w.passed, 0),
    auto: waves.reduce((n, w) => n + w.auto, 0),
    man: waves.reduce((n, w) => n + w.man, 0),
    bad: waves.reduce((n, w) => n + w.bad, 0),
    todo: waves.reduce((n, w) => n + w.todo, 0),
    withoutSpec: waves.filter((w) => w.items && !w.specs).length,
};
const tri = {};
for (const w of waves) for (const [k, n] of Object.entries((w.triage || {}).by || {})) tri[k] = (tri[k] || 0) + Number(n || 0);
const report = { at: Date.now(), epic: EPIC || null, totals, triage: tri, run: o.run || null, waves };

if (JSON_OUT) { console.log(JSON.stringify(report, null, 1)); process.exit(0); }

const P = (s) => console.log(s);
P("ПРИЁМКА · " + (EPIC || "все эпики") + " · " + new Date().toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }));
P("Волн " + totals.waves + " · принято " + totals.accepted + " · не принято " + totals.rejected + " · ждут " + totals.waiting);
P("Пунктов " + totals.items + " · авто " + totals.auto + " · ручных " + totals.man + " · красных " + totals.bad +
    " · не отмечено " + totals.todo + (totals.withoutSpec ? " · без спеки " + totals.withoutSpec : ""));
if (Object.keys(tri).length)
    P("Красное: " + Object.entries(tri).map(([k, n]) => (LABEL[k] || k) + " " + n).join(" · ") + " → " +
        (ACTION[Object.entries(tri).sort((a, b) => b[1] - a[1])[0]?.[0]] || "человеку"));
P("Автоматически пройдено " + totals.passed + "/" + totals.auto);
for (const w of waves.filter(w => w.visual || w.incomplete))
    P(w.key + (w.visual ? " · визуальная проверка " + w.visual : "") + (w.incomplete ? " · " + w.incomplete : ""));
for (const { key, metrics: m } of waves) if (m) {
    const price = m.unknown || !m.calls ? "нет оценки" : "~$" + (m.usd || 0).toFixed(4);
    P(key + (m.shared ? " · общий прогон " : " · ") + Math.round(((m.ms || 0) + (m.visualMs || 0)) / 1000) + " с · UI " + (m.calls ? (m.tokens || 0) + " ток." : "нет замера") + " · " + price);
}
for (const run of o.runs || []) P("Идёт " + run.id + " · " + run.waves.join(", "));
if (!o.runs?.length && o.run && /running|queued|waiting/.test(o.run.status))
    P("⏳ Идёт прогон " + o.run.id + " · " + (o.run.waves || []).length + " волн" + (o.run.live ? " · " + o.run.live.n + "/" + o.run.live.of : ""));

const bad = waves.filter((w) => w.bad);
if (bad.length) {
    P("\nКрасные:");
    for (const w of bad) {
        const top = Object.entries((w.triage || {}).by || {}).sort((a, b) => b[1] - a[1])[0];
        P("  " + w.key + " · " + w.bad + " красных" + (w.redStreak ? " · подряд " + w.redStreak : "") +
            (top ? " · " + (LABEL[top[0]] || top[0]) : ""));
        for (const x of w.badItems.slice(0, 4)) P("    " + x.id + " " + x.why);
    }
}
const wait = waves.filter((w) => !w.verdict);
if (wait.length) {
    P("\nЖдут вердикта:");
    for (const w of wait) P("  " + w.key + " · пунктов " + w.items + " · авто " + w.auto + " · ручных " + w.man + (w.onStand ? "" : " · НЕ на стенде"));
}
P("\nЭто только чтение. Приёмку не запускает и вердикты не ставит.");
