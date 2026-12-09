#!/usr/bin/env node
// lineage-status.mjs — дерево «эпик → слот → агент → задание» из /api/lineage. Только чтение.
//   node scripts/dev/lineage-status.mjs [--epic <id>] [--json]
import "./select-project.mjs";
import { PORT } from "./dashboard/config.mjs";

const argv = process.argv.slice(2), val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const B = process.env.DASH_URL || "http://127.0.0.1:" + PORT, EPIC = val("--epic", ""), JSON_OUT = argv.includes("--json");
const get = async (p) => {
    const r = await fetch(B + p, { headers: EPIC ? { "x-dash-epic": EPIC } : {}, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(p + ": " + r.status);
    return r.json();
};
let o;
try { o = await get("/api/lineage"); }
catch (e) { console.log("Lineage недоступен (" + B + "): " + e.message); process.exit(2); }
const nodes = (o.nodes || []).filter((n) => !EPIC || n.id.startsWith("epic:" + EPIC) || n.epic === EPIC || (n.parentId || "").includes(EPIC));
const byParent = new Map();
for (const n of nodes) {
    const p = n.parentId || "";
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(n);
}
const roots = nodes.filter((n) => !n.parentId || !nodes.some((x) => x.id === n.parentId));
if (JSON_OUT) { console.log(JSON.stringify({ epic: EPIC || null, nodes, roots: roots.map((n) => n.id) }, null, 1)); process.exit(0); }
const line = (n) => n.id + " · " + (n.label || n.kind) + (n.state ? " · " + n.state : "") + (n.status ? " · " + n.status : "") + (n.tag ? " · " + n.tag : "");
const walk = (n, depth) => {
    console.log("  ".repeat(depth) + (depth ? "└ " : "") + line(n));
    for (const c of (byParent.get(n.id) || []).sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)))
        walk(c, depth + 1);
};
console.log("LINEAGE · " + (EPIC || "все эпики") + " · узлов " + nodes.length);
for (const r of roots.sort((a, b) => a.id.localeCompare(b.id))) walk(r, 0);
