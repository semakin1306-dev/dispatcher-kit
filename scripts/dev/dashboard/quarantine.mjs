// Одна узкая проверка на свободной машине. В журнал идут только результаты неизменного staging.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EPIC_CLI, MAIN, PROJECT, loadEpics } from "../slots.mjs";
import { DATA, DRY, FINAL } from "./config.mjs";
import { git } from "./git.mjs";
import { specInput } from "./parsers.mjs";
import { TASKS, matchAny, stepOfTask } from "./tasks.mjs";
import { addCard, ibId, saveInbox } from "./inbox.mjs";
import { openEpics, orchKey } from "./trees.mjs";
import { epicPaused } from "./epic-pause.mjs";
import { close, DAY, repairOwner } from "./quarantine-rules.mjs";
import { flakyList, quarantine, saveQuarantine, specHistMap, sbase } from "./regress.mjs";
import { jobList } from "./jobs.mjs";

export async function cleanStaging() {
    const status = await git(MAIN, ["status", "--porcelain", "--branch", "-uno"]);
    if (!status.ok || !/^## staging(?:\.\.\.[^\n]*)?$/.test(status.out.trim())) return "";
    const tree = await git(MAIN, ["rev-parse", "staging^{tree}"]);
    return tree.ok ? tree.out.trim() : "";
}

async function repair(f, q, areas, epics) {
    const owner = repairOwner(epics, areas, specHistMap()[f] || []);
    if (!owner) return "Нужно выбрать поезд для исправления";
    const title = "Карантин — " + f;
    const find = () => loadEpics().epics.find(e => e.id === owner.epic)?.slots
        .flatMap(t => t.wagons || []).find(w => w.title === title)?.wave;
    const existing = find();
    if (existing) return existing;
    if (epicPaused(owner.epic)) return "Эпик на паузе";
    await promisify(execFile)(process.execPath, [EPIC_CLI, "add-wagon", "--epic", owner.epic,
        "--train", owner.slot, "--title", title, "--quarantine-jobs", q.failures.join(",")],
        { env: { ...process.env, DASH_DATA: DATA }, timeout: 30000 });
    return find() || "Проверить создание вагона";
}

let running = false, next = 0;
export async function quarantineTick(idle, enqueue) {
    if (DRY || running || Date.now() < next || !idle()) return;
    const epics = openEpics().filter(e => !epicPaused(e.id));
    if (!epics.length || jobList().some(j => !FINAL.includes(j.status))) return;
    running = true;
    try {
        next = Date.now() + 60000;
        const now = Date.now(), rows = flakyList().sort((a,b) => (quarantine[a.spec].attempt || 0) - (quarantine[b.spec].attempt || 0) || a.last - b.last);
        if (!rows.length) return;
        const tree = await cleanStaging();
        if (!tree) return;
        const files = await git(MAIN, ["-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", tree], 60000);
        if (!files.ok || !files.out || !idle()) return;
        const paths = files.out.split("\n"), batch = [];
        let task;
        for (const row of rows) {
            const f = row.spec, q = quarantine[f];
            if (!q?.active) continue;
            const matches = paths.filter(p => p === f || p.endsWith("/" + f));
            if (!matches.length && q.path && !paths.includes(q.path)) {
                quarantine[f] = close(q, now, "файл удалён из staging");
                continue;
            }
            if (matches.length !== 1) { q.action = "Сверить путь в staging"; continue; }
            q.path = matches[0];
            const areas = Object.keys(PROJECT.areas).filter(k => matchAny(q.path, PROJECT.areas[k].paths));
            if (idle() && row.confirmed && q.probeCode === "stg:" + tree && !q.wagon && (!q.escalated || now - q.escalated >= DAY)) {
                q.escalated = now;
                try {
                    q.action = await repair(f, q, areas, epics);
                    if (/^WV-\d+$/.test(q.action)) q.wagon = q.action;
                } catch (e) {
                    q.action = "Не удалось создать вагон — проверить реестр";
                    console.error("карантин:", e.message);
                }
            }
            if (now - (q.attempt || 0) < (row.confirmed && q.probeCode === "stg:" + tree ? DAY : 15 * 60000)) continue;
            const id = areas.flatMap(k => PROJECT.areas[k].tasks).find(k => specInput(k) && TASKS[k]);
            if (!id || paths.some(p => p !== q.path && sbase(p) === sbase(f))) {
                q.action ||= "Нужна однозначная команда проверки";
                continue;
            }
            if (!q.wagon && !row.confirmed) delete q.action;
            if ((task && task !== id) || batch.length >= 5) continue;
            task = id;
            batch.push(f);
        }
        // Одна сводка на установку вместо отдельных обращений к агентам.
        const due = rows.filter(r => {
            const q = quarantine[r.spec];
            return q.active && !q.wagon && !q.reported && (r.overdue || r.confirmed);
        });
        if (due.length) {
            addCard({ id: ibId(), kind: "quarantine", tree: "orchestrator-staging", epic: null,
                to: epics.length === 1 ? orchKey(epics[0].id) : "", at: now, specs: due.map(r => r.spec) });
            saveInbox();
            for (const r of due) quarantine[r.spec].reported = now;
        }
        saveQuarantine();
        if (!batch.length || !idle() || jobList().some(j => !FINAL.includes(j.status)) || tree !== await cleanStaging()) return;
        const input = specInput(task).make(batch), t = TASKS[task];
        if (!input) return;
        const job = await enqueue({ treeKey: "orchestrator-staging", cwd: MAIN, label: "Карантин · " + batch.length,
            taskId: task, input, lane: t.lane, steps: [stepOfTask(t, MAIN, input)],
            extra: { quarantine: true, baseline: true, treeSha: tree, by: "карантин", auto: true, noSplit: true, targetMachine: "local" } });
        if (job?.quarantine) {
            for (const f of batch) quarantine[f].attempt = now;
            saveQuarantine();
            next = now + 5 * 60000;
        }
    } finally { running = false; }
}
