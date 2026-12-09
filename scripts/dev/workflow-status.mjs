#!/usr/bin/env node
// workflow-status.mjs — шаблон эпика: у каждой волны исполнитель, проверяющий, управляющий и тесты. Только чтение.
//   node scripts/dev/workflow-status.mjs [--epic <id>] [--all] [--json]
import "./select-project.mjs";
import { loadEpics, orchOf } from "./slots.mjs";
import { TEMPLATES, workflowRows, workflowSummary } from "./dashboard/workflow-rules.mjs";

const argv = process.argv.slice(2);
const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : ""; };
const json = argv.includes("--json"), all = argv.includes("--all") || !val("--epic");
const reg = loadEpics();
const epics = (reg.epics || []).filter((e) => all || e.id === val("--epic"));
const out = epics.map((e) => {
    const presets = Object.fromEntries((e.slots || []).map((s) => [s.slot, s.presets || []]));
    const rows = workflowRows({ epic: e, slots: e.slots || [], presets, hasOrch: !!orchOf(e) });
    return { id: e.id, title: e.title || e.id, status: e.status || "", summary: workflowSummary(rows), rows };
});
if (json) {
    console.log(JSON.stringify({ epics: out }, null, 1));
    process.exit(0);
}
const mark = (c) => (c.ok ? "✓" : "✗");
console.log("ШАБЛОНЫ ЭПИКОВ · " + out.length);
for (const e of out) {
    console.log("\n" + e.id + " · " + e.title + (e.status ? " · " + e.status : ""));
    for (const r of e.rows) {
        console.log("  " + (r.tag || r.slot).padEnd(5) + " " + (r.template + " ").padEnd(15) + (r.holes ? "ДЫР: " + r.holes : "все роли закрыты"));
        for (const c of r.checks)
            console.log("      " + mark(c) + " " + c.role.padEnd(8) + c.text);
    }
    const s = e.summary;
    console.log("  итог: волн " + s.slots + ", дыр " + s.holes + (s.bad.length ? " (" + s.bad.join(", ") + ")" : ""));
}
