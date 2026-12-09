#!/usr/bin/env node
// dispatcher-status.mjs — «что где застряло» одним ответом: поезда и слоты, ревью, приёмка, после выката.
// Только чтение: зовёт готовые отчёты и складывает их в один. Навык dispatcher-status пересказывает результат.
//   node scripts/dev/dispatcher-status.mjs [--epic <id>] [--json]
import "./select-project.mjs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2), val = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : ""; };
const EPIC = val("--epic"), json = argv.includes("--json");
const PARTS = [
    ["ПОЕЗДА И СЛОТЫ", "trains-status.mjs"],
    ["РЕВЬЮ", "review-status.mjs"],
    ["ПРИЁМКА", "accept-status.mjs"],
    ["ПОСЛЕ ВЫКАТА", "postdeploy-status.mjs"],
];
const run = ([title, file]) => {
    const args = [path.join(HERE, file), ...(EPIC ? ["--epic", EPIC] : []), ...(json ? ["--json"] : [])];
    const r = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 90000 });
    const out = String(r.stdout || "").trim(), err = String(r.stderr || "").trim();
    return { title, file, ok: r.status === 0, out, err: err || (r.error ? r.error.message : "") };
};
const parts = PARTS.map(run);
if (json) {
    const data = {};
    for (const p of parts) {
        const key = p.file.replace(/\.mjs$/, "");
        let parsed = null;
        try { parsed = p.out ? JSON.parse(p.out) : null; }
        catch { parsed = null; }
        data[key] = parsed || { error: p.err || "нет ответа", code: p.ok ? 0 : 1 };
    }
    console.log(JSON.stringify({ at: Date.now(), epic: EPIC || null, parts: data }, null, 1));
    process.exit(parts.some((p) => !p.ok) ? 1 : 0);
}
console.log("ДИСПЕТЧЕРСКАЯ · " + (EPIC || "все эпики") + " · " + new Date().toLocaleString("ru-RU"));
for (const p of parts) {
    console.log("\n══ " + p.title + " ══");
    if (p.ok && p.out)
        console.log(p.out);
    else
        console.log("✗ " + (p.err || "нет ответа") + (p.out ? "\n" + p.out : ""));
}
console.log("\nЭто только чтение: ничего не запускает и не останавливает.");
process.exit(parts.some((p) => !p.ok) ? 1 : 0);
