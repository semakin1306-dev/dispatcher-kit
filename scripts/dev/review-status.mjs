#!/usr/bin/env node
// review-status.mjs — состояние ревью: что идёт сейчас, сколько длится, чем кончилось и почему долго.
// Только чтение: runs.jsonl (история прогонов) и API пульта (текущие задания). Модели и файлы не трогает.
//   node scripts/dev/review-status.mjs [--epic <id>] [--since 7] [--json]
//       since — дней истории (по умолчанию 7)
import "./select-project.mjs";
import { readEventJournalAsync } from "./dashboard/event-journal.mjs";
import { reviewReturns } from "./dashboard/review-cycle.mjs";
import { reviewTraffic } from "./dashboard/review-costs.mjs";
import fs from "node:fs";
import path from "node:path";
import { DATA, PORT } from "./dashboard/config.mjs";

const argv = process.argv.slice(2), val = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const B = process.env.DASH_URL || "http://127.0.0.1:" + PORT, EPIC = val("--epic", ""), DAYS = Number(val("--since", "7")), JSON_OUT = argv.includes("--json");
const get = async (p) => {
    const r = await fetch(B + p, { headers: EPIC ? { "x-dash-epic": EPIC } : {}, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(p + ": " + r.status);
    return r.json();
};
const hm = (ms) => ms ? new Date(ms).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const mins = (ms) => Math.round(ms / 6000) / 10;
const cut = (s, n = 120) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
};
const median = (v) => { const x = [...v].sort((a, b) => a - b); return x.length ? x[Math.floor(x.length / 2)] : 0; };
const p90 = (v) => { const x = [...v].sort((a, b) => a - b); return x.length ? x[Math.min(x.length - 1, Math.floor(x.length * 0.9))] : 0; };

let state = null;
try { state = await get("/api/state"); } catch { /* история всё равно есть */ }
const by = new Map();
try {
    for (const l of fs.readFileSync(path.join(DATA, "runs.jsonl"), "utf8").split("\n")) {
        if (!l.trim()) continue;
        try {
            const j = JSON.parse(l);
            if (j && j.task === "review" && j.id) by.set(j.id, { ...(by.get(j.id) || {}), ...j });
        } catch { /* битая строка */ }
    }
} catch { /* журнала нет */ }
// Пульт отдаёт сокращённую карточку. У завершённого задания сохраняем
// полный протокол из журнала, включая подтверждения каждого ID.
for (const j of state && state.jobs || []) if (j.task === "review" && j.id) {
    const saved = by.get(j.id);
    by.set(j.id,{...saved,...j,review:saved?.endedAt && saved.review ? saved.review : j.review});
}

const cutAt = Date.now() - Math.max(1, DAYS) * 86400e3;
const rows = [...by.values()].filter((j) => (!EPIC || j.epic === EPIC) && (j.startedAt || j.queuedAt) >= cutAt).map((j) => {
    const st = j.startedAt || j.queuedAt || 0, en = j.endedAt || 0;
    return { j, st, en, dur: en && st ? en - st : 0, verdict: (j.review || {}).verdict || "", votes: (j.review || {}).votes || [] };
});
// Снятое с очереди задание не выполняло ревью. Оно не увеличивает ни
// длительность проверки, ни число повторных кругов или отказов без вердикта.
const notStarted = rows.filter(x => x.en && !x.j.startedAt && !x.j.reviewInvoked && !x.verdict);
const skipped = new Set(notStarted);
const done = rows.filter((x) => x.en && !skipped.has(x));
const running = rows.filter((x) => !x.en);
const durs = done.map((x) => x.dur);
const noV = done.filter((x) => !x.verdict);
const bVotes = done.flatMap((x) => x.votes.filter((v) => v.name === "B"));

// «Не понадобился» — не воздержание: второй голос не запускали или погасили, потому что A дал «ЗА» без риска.
const bSkipped = bVotes.filter((v) => v.skipped).length;
const bAbstain = bVotes.filter((v) => !v.verdict && !v.skipped).length;

const vVotes = done.flatMap((x) => x.votes.filter((v) => v.name === "V"));
// R7: доля rework — деревья, которым понадобилось больше одного ревью; находки — структурные замечания A/B.
const perTree = new Map();
for (const x of done) perTree.set(x.j.tree, (perTree.get(x.j.tree) || 0) + 1);
const findings = done.reduce((n, x) => n + (((x.j.review || {}).findings || []).length), 0);
const journal = await readEventJournalAsync(path.join(DATA,"events.jsonl"),32e6).catch(() => null);
const {providers,requests}=reviewTraffic(journal?.rows || [],cutAt,EPIC);
const costs=providers.length===1 ? providers[0] : null;
const report = {
    costs, providers, requests, returns:reviewReturns(done.map(x=>x.j)),
    at: Date.now(), epic: EPIC || null, sinceDays: DAYS,
    current: running.map((x) => ({
        id: x.j.id, tree: x.j.tree, status:x.j.status, elapsedMin: mins(Date.now() - x.st), etaMin: mins(x.j.etaMs || 0), size: x.j.size,
        lastOutAgeMin: x.j.lastOutAt ? mins(Date.now() - x.j.lastOutAt) : null,
    })),
    notStarted: notStarted.map(({j,dur})=>({id:j.id,tree:j.tree,status:j.status,waitMin:mins(dur)})),
    summary: {
        done: done.length, medianMin: mins(median(durs)), p90Min: mins(p90(durs)), maxMin: mins(Math.max(0, ...durs)),
        noVerdict: noV.length, bVotes: bVotes.filter((v) => v.verdict).length, bTotal: bVotes.length,

        bSkipped, bAbstain,

        vVotes: vVotes.filter((v) => v.verdict).length, vTotal: vVotes.length,
        findings, trees: perTree.size, reworkTrees: [...perTree.values()].filter((n) => n > 1).length,
    },
    last: done.slice(-10).reverse().map((x) => ({
        id: x.j.id, tree: x.j.tree, at: x.st, verdict: x.verdict || "нет", min: mins(x.dur), size: x.j.size,
        summary: cut(x.j.summary, 120),
    })),
};
if (JSON_OUT) { console.log(JSON.stringify(report, null, 1)); process.exit(0); }

const P = (s) => console.log(s);
P("РЕВЬЮ · " + (EPIC || "все эпики") + " · последние " + DAYS + " дн · " + hm(Date.now()));
if (!rows.length) {
    P("За это окно ревью не было.");
    process.exit(0);
}
if (notStarted.length)
    P("Снято до запуска — "+notStarted.length+". Последнее задание "+notStarted.at(-1).j.id+".");
if (running.length) {
    P("\n⏳ Текущие задания");
    for (const x of running) {
        if (!x.j.startedAt && x.j.status === "queued") {
            P("  "+x.j.id+" "+x.j.tree+" · в очереди "+mins(Date.now()-x.st)+" мин");
            continue;
        }
        P("  " + x.j.id + " " + x.j.tree + " · " + mins(Date.now() - x.st) + " мин из ETA " + (x.j.etaMs ? mins(x.j.etaMs) : "—") +
            " · без вывода " + (x.j.lastOutAt ? mins(Date.now() - x.j.lastOutAt) + " мин" : "—"));
    }
}
P("\nИтог: " + done.length + " завершено · медиана " + report.summary.medianMin + " мин · p90 " + report.summary.p90Min + " · максимум " + report.summary.maxMin + " · без вердикта " + noV.length);

for (const item of report.returns) {
    P(item.wave+" · ревью "+item.rounds+" · все прежние закрыты при отказе "+item.replaced+" · остались прежние "+item.pending);
}
for (const r of requests) {
    P(r.id+" · "+r.model+" · изменения после "+r.previous+" · патч "+r.patchChars+" знаков · отправлено "+r.chars+
        (r.fullChars ? " из "+r.fullChars : "")+" знаков"+(r.tokens==null ? " · нет замера" : " · "+r.tokens+" токенов без чтения кэша"));
}
for (const costs of providers) {
    P(costs.name);
    P(`По доступным событиям · вызовов ${costs.calls}, повторных ${costs.repeats}, продолжений ${costs.continued}, в чистом контексте ${costs.clean}`);
    P(`Токены без чтения кэша · ${costs.tokens}, из них на повторы ${costs.repeatTokens}, без измерения ${costs.unknown}`);
}
P("Кворум: B голосов " + report.summary.bVotes + "/" + report.summary.bTotal +
    (report.summary.bSkipped ? " · не понадобился " + report.summary.bSkipped : "") +
    (report.summary.bAbstain ? " · воздержался " + report.summary.bAbstain : "") +
    " · V " + report.summary.vVotes + "/" + report.summary.vTotal);

P("Находки: " + report.summary.findings + " · повторных ревью (rework): " + report.summary.reworkTrees + " из " + report.summary.trees + " деревьев");
P("\nПоследние:");
for (const x of report.last)
    P("  " + hm(x.at) + " " + x.id + " " + x.tree + " · " + x.verdict + " · " + x.min + " мин · " + (x.size || "—") + " · " + x.summary);
P("\nЭто только чтение. Ревью не запускает и не останавливает.");
