#!/usr/bin/env node
// stand-seed.mjs — цепочка сидов стенда одним входом: release.stand.seedChain (и resetChain с --reset).
// Каждый шаг идёт тем же путём, что кнопка «Выполнить»: run-on-stand.mjs (ssh, allow/deny, авто-закрытие карточки).
// Останавливается на первом ненулевом коде: следующий сид на неполных данных не нужен.
//   node scripts/dev/stand-seed.mjs [--reset] [--from N] [--dry]
import "./select-project.mjs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT } from "./slots.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = path.join(HERE, "run-on-stand.mjs");
const argv = process.argv.slice(2), dry = argv.includes("--dry"), reset = argv.includes("--reset");
const fi = argv.indexOf("--from"), from = fi >= 0 ? Math.max(1, Number(argv[fi + 1]) || 1) : 1;
const cfg = (PROJECT.release && PROJECT.release.stand) || {};
const norm = (x) => (typeof x === "string" ? { title: "", cmd: x } : { title: String((x && x.title) || ""), cmd: String((x && x.cmd) || "") });
const seed = (cfg.seedChain || []).map(norm).filter((x) => x.cmd), clean = (cfg.resetChain || []).map(norm).filter((x) => x.cmd);
if (!seed.length) {
    console.error("stand-seed: в dispatcher.project.json нет release.stand.seedChain");
    process.exit(2);
}
const list = [...(reset ? clean : []), ...seed];
console.log("СИДЫ СТЕНДА · шагов " + list.length + (reset ? " (со сбросом)" : "") + " · " + (PROJECT.release.stand.exec ? PROJECT.release.stand.exec.ssh : "без release.stand.exec"));
let bad = 0;
for (let i = from; i <= list.length; i++) {
    const s = list[i - 1], name = (s.title || "шаг " + i) + " · " + s.cmd.slice(0, 100);
    console.log("\n[" + i + "/" + list.length + "] " + name);
    if (dry) {
        const r = spawnSync(process.execPath, [RUN, "--dry", "--", s.cmd], { encoding: "utf8" });
        console.log((r.stdout || r.stderr || "").trim());
        continue;
    }
    const r = spawnSync(process.execPath, [RUN, "--by", "stand-seed", "--", s.cmd], { encoding: "utf8", timeout: 30 * 60e3 });
    if (r.stdout)
        process.stdout.write(r.stdout);
    if (r.stderr)
        process.stderr.write(r.stderr);
    if (r.status !== 0) {
        bad = r.status || 1;
        console.error("stand-seed: шаг " + i + " упал (код " + bad + ") — следующие не запускаю");
        break;
    }
}
if (bad)
    process.exit(bad);
console.log(dry ? "\nСИДЫ СТЕНДА: показано, ничего не запускалось." : "\nСИДЫ СТЕНДА: все шаги выполнены.");
