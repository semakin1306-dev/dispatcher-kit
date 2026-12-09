#!/usr/bin/env node
// readiness-passport.mjs — паспорт готовности стенда по файлу фактов: печатает блокеры и предупреждения, код 1 — не готов.
//
// Зачем: приёмка не должна начинаться «на живом, но пустом» стенде. Факты собирает проект (проба хоста, env, nginx,
// сиды, персоны) и кладёт JSON; здесь — один ответ и один код возврата для гейта выката/приёмки.
//
//   node tools/readiness-passport.mjs stand-facts.json
//
// Файл фактов: { standUrl, acceptRun, personas, seedIdempotent, secondShop, secondNetwork, demoHost, demoEnv, missingSpecs }
// Недостающее поле считается «нет»: паспорт скажет, чего не хватает, а не промолчит.
import fs from "node:fs";
import { standReadiness } from "../scripts/dev/dashboard/readiness-rules.mjs";

const file = process.argv[2] || "";
if (!file) {
    console.error("укажите файл фактов: node tools/readiness-passport.mjs stand-facts.json");
    process.exit(2);
}
let facts = {};
try {
    facts = JSON.parse(fs.readFileSync(file, "utf8"));
}
catch (e) {
    console.error("не прочитал факты " + file + ": " + e.message);
    process.exit(2);
}
const r = standReadiness(facts);
console.log(r.text);
for (const c of r.checks)
    console.log((c.ok ? "✓ " : c.blocker ? "✗ " : "· ") + c.title + (c.why ? " — " + c.why : ""));
process.exit(r.ready ? 0 : 1);
