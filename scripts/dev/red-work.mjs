#!/usr/bin/env node
// red-work.mjs — красное последнего прогона по владельцам: спека, последний красный прогон, кто чинит.
// Владелец берётся из кода прогона (spec-history: «wv1320:sha» → слот, «stg:sha» → staging, «train:id» → поезд),
// а не из имени файла: имя врёт, код прогона — нет. Только чтение.
//   node scripts/dev/red-work.mjs [--json]
import "./select-project.mjs";
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./dashboard/config.mjs";

const json = process.argv.includes("--json"), file = path.join(DATA, "spec-history.json");
const read = () => {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8")) || {};
    }
    catch {
        return null;
    }
};
const hist = read();
if (!hist) {
    console.log("red-work: нет " + file + " — полного прогона ещё не было или история не ведётся");
    process.exit(2);
}
const ledger = path.join(DATA, "quarantine.json");
const quarantine = fs.existsSync(ledger) ? JSON.parse(fs.readFileSync(ledger, "utf8")) : {};
const ownerOf = (code = "") => {
    const c = String(code || "");
    if (c.startsWith("stg:"))
        return "staging";
    if (c.startsWith("train:"))
        return "поезд " + c.slice(6);
    const m = /^([^:]+):/.exec(c);
    return m ? m[1] : "не назначено";
};
const rows = [];
for (const [spec, h] of Object.entries(hist)) {
    const list = (Array.isArray(h) ? h : []).filter((x) => x && typeof x.ok === "boolean").sort((a, b) => (a.at || 0) - (b.at || 0));
    const last = list[list.length - 1];
    if (!last || last.ok)
        continue;
    rows.push({ spec, owner: ownerOf(last.code), code: last.code || "", job: last.job || "", at: last.at || 0, runs: list.length, flaky: !!quarantine[spec]?.active });
}
rows.sort((a, b) => a.owner.localeCompare(b.owner) || a.spec.localeCompare(b.spec));
const groups = {};
for (const r of rows) (groups[r.owner] || (groups[r.owner] = [])).push(r);
if (json) {
    console.log(JSON.stringify({ at: Date.now(), red: rows.length, groups }, null, 1));
    process.exit(0);
}
console.log("КРАСНОЕ ПО ВЛАДЕЛЬЦАМ · " + rows.length + " спек");
if (!rows.length)
    console.log("Красного нет: последний прогон каждой спеки зелёный.");
for (const [owner, list] of Object.entries(groups)) {
    console.log("\n" + owner + " · " + list.length);
    for (const r of list)
        console.log("  ✗ " + r.spec + (r.flaky ? " (нестабильна)" : "") + (r.job ? " · " + r.job : "") + (r.code ? " · " + r.code : "") + (r.at ? " · " + new Date(r.at).toLocaleString("ru-RU") : ""));
}
console.log("\nОтчёт только для чтения. Карантин перепроверяет диспетчерская. Падения затронутых тестов разбирает слот.");
