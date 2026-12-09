#!/usr/bin/env node
// skills-list.mjs — каталог навыков диспетчерской: версия, куда разложен, где отстал. Только чтение.
//   node scripts/dev/skills-list.mjs [--json]
import "./select-project.mjs";
import { catalogLine, skillCatalog } from "./skills-catalog.mjs";

const json = process.argv.includes("--json"), list = skillCatalog();
if (json) {
    console.log(JSON.stringify({ count: list.length, skills: list }, null, 1));
    process.exit(0);
}
const word = { same: "установлен", outdated: "устарел", missing: "не установлен", foreign: "чужой" };
console.log("НАВЫКИ · " + list.length);
for (const x of list) {
    const st = Object.entries(x.status).map(([k, v]) => k + ":" + (word[v] || v)).join(" · ");
    console.log("  " + x.name.padEnd(22) + x.version + "  " + st);
    if (x.description)
        console.log("    " + x.description);
}
console.log("\nразложить: node setup.mjs apply --runtime claude|codex");
