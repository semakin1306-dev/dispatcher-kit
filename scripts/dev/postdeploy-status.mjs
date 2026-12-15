#!/usr/bin/env node
// postdeploy-status.mjs — что висит на стенде после выката: какие скрипты выполнены, какие ждут, какие упали и что устарело.
// Только чтение: API диспетчерской (напоминания, задания, выкаты) и её журнал событий. Стенд не трогает.
//   node scripts/dev/postdeploy-status.mjs [--epic <id>] [--json] [--since 24]
//       since — часы журнала для поиска reminder.ran (по умолчанию 24)
import "./select-project.mjs"; // первым: выбор проекта дома (--project) до загрузки slots.mjs
import fs from "node:fs";
import path from "node:path";
import { DATA, PORT } from "./dashboard/config.mjs";

const argv = process.argv.slice(2), val = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const B = process.env.DASH_URL || "http://127.0.0.1:" + PORT;
const EPIC = val("--epic", "");
const SINCE = Number(val("--since", "24")) * 3600e3;
const JSON_OUT = argv.includes("--json");
const hdr = EPIC ? { "x-dash-epic": EPIC } : {};
const get = async (p) => {
    const r = await fetch(B + p, { headers: hdr, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(p + ": " + r.status);
    return r.json();
};
const hm = (ms) => (ms ? new Date(ms).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const cut = (s, n = 180) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
};
const cmdOf = (r) => String(r.cmdRaw || r.cmd || "").trim();

let state;
try {
    state = await get(EPIC ? "/api/state" : "/api/state?reminders=all");
}
catch (e) {
    console.log("Дашборд не отвечает (" + B + "): " + e.message);
    process.exit(2);
}
const runs = (() => {
    try {
        const by = new Map();
        for (const l of fs.readFileSync(path.join(DATA, "runs.jsonl"), "utf8").split("\n")) {
            if (!l.trim()) continue;
            try {
                const j = JSON.parse(l);
                if (j && j.id) by.set(j.id, { ...(by.get(j.id) || {}), ...j });
            } catch { /* битая строка не мешает остальным */ }
        }
        for (const j of state.jobs || []) if (j && j.id) by.set(j.id, { ...(by.get(j.id) || {}), ...j });
        return by;
    }
    catch {
        return new Map((state.jobs || []).map((j) => [j.id, j]));
    }
})();
const jobOf = (id) => (id ? runs.get(id) || null : null);
const reminders = (state.reminders || []).filter((r) => r && r.status !== "dismissed");
const dep = [...runs.values()].filter((j) => j.task === "deploy-staging" && j.status === "ok" && j.endedAt).sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))[0] || null;
const depAt = dep ? dep.endedAt || dep.startedAt || 0 : 0;
const treeSha = dep ? String(dep.standSha || dep.treeSha || "").slice(0, 12) : "";

const events = (() => {
    try {
        return fs.readFileSync(path.join(DATA, "events.jsonl"), "utf8").trim().split("\n").slice(-12000).map((l) => {
            try { return JSON.parse(l); } catch { return null; }
        }).filter((e) => e && e.at && Date.now() - e.at < SINCE);
    }
    catch {
        return [];
    }
})();
const ran = events.filter((e) => e.type === "reminder.ran" && e.at > depAt);
const ranId = (r) => ran.some((e) => (e.ids || []).includes(r.id));
const ranCmd = (r) => {
    const c = cmdOf(r);
    return c ? ran.some((e) => String(e.cmd || "").trim() === c) : false;
};
const isDiag = (r) => /^(диагностика|контроль|снять зависший|что делает)/i.test(String(r.text || "")) || /\b(psql|pgrep|ps -o|kill )\b/.test(cmdOf(r));
const afterDeploy = (r) => Number(r.at || 0) >= depAt;

const rows = reminders.filter(r => r.stage !== "prod" && (r.status !== "done" || r.doneAt >= depAt)).map((r) => {
    const j = jobOf(r.jobId);
    const doneAfter = r.status === "done" || ranId(r) || (j && j.status === "ok" && (!depAt || (j.endedAt || 0) > depAt)) || ranCmd(r);
    const failed = !doneAfter && (r.st === "fail" || (j && j.status === "fail"));
    const stale = !doneAfter && !failed && !afterDeploy(r);
    const kind = isDiag(r) ? "diag" : doneAfter ? "done" : failed ? "fail" : stale ? "stale" : "wait";
    return {
        id: r.id,
        kind,
        st: r.st || "",
        stage: r.stage || "",
        from: r.fromTag || r.from || "",
        at: r.at || 0,
        text: String(r.text || ""),
        cmd: cmdOf(r),
        job: j ? { id: j.id, status: j.status, endedAt: j.endedAt || 0, summary: cut(j.summary, 160) } : null,
        rawMode: r.rawMode || "",
        rawWhy: r.rawWhy || "",
    };
});

// Дубли: одна и та же команда (или один текст) в нескольких карточках. Оставляем самую позднюю, остальные — stale.
const byCmd = new Map();
for (const r of rows) {
    const key = r.cmd || r.text;
    if (!key) continue;
    if (!byCmd.has(key)) byCmd.set(key, []);
    byCmd.get(key).push(r);
}
const dupes = [...byCmd.values()].filter((x) => x.length > 1);
for (const g of dupes) {
    g.sort((a, b) => b.at - a.at);
    for (const r of g.slice(1)) if (r.kind === "wait" || r.kind === "stale") r.kind = "dupe";
}

const groups = {
    done: rows.filter((r) => r.kind === "done"),
    fail: rows.filter((r) => r.kind === "fail"),
    wait: rows.filter((r) => r.kind === "wait"),
    stale: rows.filter((r) => r.kind === "stale"),
    dupe: rows.filter((r) => r.kind === "dupe"),
    diag: rows.filter((r) => r.kind === "diag"),
};
const report = { at: Date.now(), epic: EPIC || null, stand: { at: depAt, treeSha, job: dep ? dep.id : "" }, groups, counts: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])) };

if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 1));
    process.exit(0);
}

const P = (s) => console.log(s);
P("СТЕНД · " + (EPIC || "все эпики") + " · " + hm(Date.now()));
P("Последний успешный выкат: " + (dep ? hm(depAt) + " " + dep.id + (treeSha ? " · " + treeSha : "") : "нет"));
if (state.pipeline && state.pipeline.staging)
    P("staging: " + String(state.pipeline.staging).slice(0, 12) + (treeSha ? " · стенд " + treeSha : ""));

const show = (title, list, extra = (r) => "") => {
    if (!list.length) return;
    P("\n" + title + " (" + list.length + ")");
    for (const r of list)
        P("  " + hm(r.at) + " " + r.id + " · " + r.from + " · " + cut(r.text, 110) + extra(r));
};
show("✅ Выполнено после выката", groups.done, (r) => (r.job ? " · " + r.job.id + " " + r.job.status : ""));
show("⛔ Упало", groups.fail, (r) => (r.job ? " · " + r.job.id + " " + r.job.status + (r.job.summary ? " — " + r.job.summary : "") : " · задания нет"));
show("⏳ Ждёт выполнения", groups.wait, (r) => (r.cmd ? "\n      $ " + cut(r.cmd, 220) : ""));
show("🕸 Устарело: создано до последнего выката", groups.stale, (r) => (r.cmd ? "\n      $ " + cut(r.cmd, 220) : ""));
show("♻ Дубли (та же команда в другой карточке)", groups.dupe);
show("🔎 Диагностика (не менять данные; часто уже неактуальна)", groups.diag);

if (dep && state.pipeline && state.pipeline.staging && treeSha && !String(state.pipeline.staging).startsWith(treeSha))
    P("\n⚠ Стенд отстал от staging: последний выкат " + treeSha + ", staging " + String(state.pipeline.staging).slice(0, 12) + " — сначала выкат.");

P("\nИтог: выполнено " + groups.done.length + " · ждёт " + groups.wait.length + " · упало " + groups.fail.length +
    " · устарело " + groups.stale.length + " · дублей " + groups.dupe.length + " · диагностика " + groups.diag.length + ".");
P("Ничего не запускаю: это только чтение. Выполнение — отдельным словом/кнопкой; после команды — run-on-stand.mjs, чтобы карточка закрылась сама.");
