#!/usr/bin/env node
// stand-facts.mjs — паспорт стенда из реальных фактов, а не из головы агента: проверяет URL, берёт факты проекта
// (`release.stand.facts` и `release.stand.factsCmd`), пишет DATA/stand-facts.json — его читает приёмка (BL-0244).
//   node scripts/dev/stand-facts.mjs [--write] [--json]
// factsCmd — команда проекта, печатающая JSON фактов; запускается как есть (может быть ssh-командой).
import "./select-project.mjs";
import { childEnv } from "./runtimes/child-env.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PROJECT } from "./slots.mjs";
import { DATA } from "./dashboard/config.mjs";
import { standReadiness } from "./dashboard/readiness-rules.mjs";

const argv = process.argv.slice(2), write = argv.includes("--write"), json = argv.includes("--json");
const FILE = path.join(DATA, "stand-facts.json");
const url = PROJECT.accept.standUrl || (PROJECT.release.stand && PROJECT.release.stand.url) || "";
const cfg = (PROJECT.release && PROJECT.release.stand) || {};
const facts = { ...(cfg.facts && typeof cfg.facts === "object" ? cfg.facts : {}) };
const notes = [];
if (cfg.factsCmd) {
    const r = spawnSync("bash", ["-lc", String(cfg.factsCmd)], { encoding: "utf8", timeout: 120000, env: childEnv("job") });
    if (r.status === 0 && String(r.stdout || "").trim()) {
        try {
            const o = JSON.parse(r.stdout);
            Object.assign(facts, o && o.facts && typeof o.facts === "object" ? o.facts : o);
            notes.push("factsCmd: " + String(cfg.factsCmd).slice(0, 80));
        }
        catch {
            notes.push("factsCmd напечатал не JSON — факты проекта не взяты");
        }
    }
    else
        notes.push("factsCmd упал (код " + (r.status ?? "?") + ") — факты проекта не взяты");
}
if (url) {
    try {
        const r = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(12000) });
        facts.standUrl = r.status < 500;
    }
    catch {
        facts.standUrl = false;
    }
}
else
    facts.standUrl = false;
facts.acceptRun = !!PROJECT.accept.run;
if (facts.missingSpecs === undefined)
    facts.missingSpecs = 0;
const out = { at: Date.now(), source: "stand-facts.mjs", facts };
if (write) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(out, null, 1));
}
const pass = standReadiness(facts);
if (json) {
    console.log(JSON.stringify({ file: FILE, written: write, notes, ...pass, facts }, null, 1));
    process.exit(0);
}
console.log("ПАСПОРТ СТЕНДА" + (write ? " · записан" : " · не записан (--write)"));
console.log("  " + pass.text);
if (pass.blockers.length)
    console.log("  блокеры: " + pass.blockers.join("; "));
if (pass.warnings.length)
    console.log("  предупреждения: " + pass.warnings.join("; "));
for (const c of pass.checks)
    console.log("  " + (c.ok ? "✓" : "✗") + " " + c.title + (c.why ? " — " + c.why : ""));
if (notes.length)
    console.log("  " + notes.join("; "));
