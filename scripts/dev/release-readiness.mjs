#!/usr/bin/env node
// release-readiness.mjs — можно ли катить прод: staging vs main, полный прогон, приёмка, post-deploy и вопросы.
// Только чтение: git (без fetch), API пульта, файлы состояния. Ничего не вливает и не выкатывает.
//   node scripts/dev/release-readiness.mjs [--epic <id>] [--json]
import "./select-project.mjs";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { MAIN } from "./slots.mjs";
import { DATA, PORT } from "./dashboard/config.mjs";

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
const git = (args) => {
    try { return execFileSync("git", ["-C", MAIN, ...args], { encoding: "utf8", timeout: 20000 }).trim(); }
    catch { return ""; }
};
const cut = (s, n = 140) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
};

const staging = git(["rev-parse", "--short", "staging"]), main = git(["rev-parse", "--short", "main"]);
const ahead = git(["rev-list", "--count", "main..staging"]), behind = git(["rev-list", "--count", "staging..main"]);
const diff = git(["diff", "--stat", "main..staging"]);
let state = null, acc = null;
try { state = await get("/api/state"); } catch { /* ниже скажем */ }
try { acc = await get("/api/accept-state"); } catch { /* приёмка может быть выключена */ }
const full = (() => {
    try {
        const o = JSON.parse(fs.readFileSync(path.join(DATA, "full-run.json"), "utf8"));
        return (o.runs || []).slice(-1)[0] || null;
    }
    catch { return null; }
})();

const rem = state && (state.reminders || []).filter((r) => r.st === "ready" || r.st === "fail" || r.st === "wait");
const ownerq = state && (state.inbox || []).filter((c) => c.kind === "ownerq");
const red = state && Object.keys(state.stagingRed || {}).length;
const waves = (acc && acc.waves) || [];
const waitAcc = waves.filter((w) => !w.verdict && (w.items || []).length).length;
const accepted = waves.filter((w) => w.verdict === "accepted").length;
const reasons = [];
if (!staging || !main) reasons.push("не вижу ветки staging/main в git");
if (behind !== "0") reasons.push("main впереди staging на " + behind + " — staging надо догнать main");
if (ahead === "0") reasons.push("в staging нет коммитов сверх main — выкатывать нечего");
if (red) reasons.push("staging красный: " + red + " спек");
if (waitAcc) reasons.push("приёмка: " + waitAcc + " волн без вердикта");
if (rem && rem.length) reasons.push("после выката висят карточки: " + rem.length);
if (ownerq && ownerq.length) reasons.push("вопросы владельцу без ответа: " + ownerq.length);
const fullOk = full && full.status === "done" && !full.fail;
if (full && !fullOk) reasons.push("полный прогон: " + (full.status || "нет статуса") + (full.fail ? ", красных " + full.fail : ""));

const report = {
    at: Date.now(), epic: EPIC || null, staging, main, ahead, behind, diff: cut(diff, 400),
    full: full ? { id: full.id, status: full.status, fail: full.fail || 0, sha: String(full.sha || "").slice(0, 10) } : null,
    accept: { waves: waves.length, accepted, waiting: waitAcc }, reminders: rem ? rem.length : 0,
    ownerQuestions: ownerq ? ownerq.length : 0, stagingRed: red || 0,
    verdict: reasons.length ? "ЖДАТЬ" : "МОЖНО", reasons,
};
if (JSON_OUT) { console.log(JSON.stringify(report, null, 1)); process.exit(0); }

const P = (s) => console.log(s);
P("ГОТОВНОСТЬ ПРОДА · " + (EPIC || "все эпики") + " · " + new Date().toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }));
P("staging " + (staging || "?") + " · main " + (main || "?") + " · staging впереди на " + (ahead || "?") + " · main впереди на " + (behind || "?"));
P("Полный прогон: " + (full ? full.status + (full.fail ? " · красных " + full.fail : "") : "нет"));
P("Приёмка: " + accepted + " принято · " + waitAcc + " ждут · post-deploy " + (rem ? rem.length : 0) +
    " · вопросы " + (ownerq ? ownerq.length : 0) + " · staging red " + (red || 0));
if (report.diff) P("diff main..staging: " + report.diff);
P("\n" + (report.verdict === "МОЖНО" ? "✅ МОЖНО катить" : "⛔ ПОКА НЕЛЬЗЯ"));
for (const r of reasons) P("  - " + r);
P("\nЭто только чтение. Влив и выкат — отдельным словом владельца.");
