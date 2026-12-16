import { hints } from "./dashboard/symbol-index.mjs"
// Диагностика локальной установки или каталогов профилей на подключённых дисках.
import fs from "node:fs"
import { parseArgs } from "node:util"
import { DATA, DRY } from "./dashboard/config.mjs"
import { checked } from "./dashboard/attempts.mjs"
import { localProfiles, report } from "./dashboard/reliability-report.mjs"
import { waveAudit, documentAudit } from "./dashboard/reliability.mjs"
import { installSkills } from "../../setup/skills.mjs"

const { values:v } = parseArgs({options:{
  repo:{type:"string"},query:{type:"string"},
  docs:{type:"string"}, profiles:{type:"string"}, plan:{type:"string"}, wave:{type:"string"}, spec:{type:"string",multiple:true},
  key:{type:"string"}, checked:{type:"string"}, update:{type:"string"}
}})
const read = file => fs.readFileSync(file,"utf8")
const profiles = v.profiles ? JSON.parse(read(v.profiles)) : localProfiles
if (v.checked || v.update) {
  if (DRY) throw Error("Сухой режим. Запись отключена")
  if (v.checked) checked(DATA,v.key,v.checked)
  if (v.update) {
    if (!["claude","codex"].includes(v.update)) throw Error("Нужен локальный профиль claude или codex")
    installSkills({runtime:v.update})
  }
}
const audit = v.plan ? waveAudit(read(v.plan),v.wave || "",v.spec?.map(read).join("\n") ?? "") : null
const docs = v.docs ? documentAudit(v.docs) : []
const refs = v.repo && await hints(DATA,v.repo,v.query || "")
console.log(JSON.stringify({refs,docs,...report(DATA,profiles,audit?.items),audit:audit?.warnings},null,2))
if (docs.length || audit?.warnings.length) process.exitCode = 1
