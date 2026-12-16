import { factory, scrub } from "./factory.mjs"
import { protect, changedFiles } from "./dashboard/audit-tree.mjs"
import { xray, scanPatch } from "./dashboard/xray.mjs"
import { preflightFactory } from "./dashboard/factory-health.mjs"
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
  seal:{type:"boolean"},preflight:{type:"boolean"},xray:{type:"boolean"},base:{type:"string"},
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
if ((v.seal || v.xray) && !v.repo) throw Error("Укажите --repo")
if (v.seal && DRY) throw Error("Сухой режим. Запись отключена")
const sealed = v.seal && (await protect(DATA,v.repo,true)).length
const preflight = v.preflight && await preflightFactory()
const scan = v.xray && await xray(v.repo,await changedFiles(v.repo,v.base || "HEAD"),await scanPatch(v.repo,v.base || "HEAD"))
const result = {refs,docs,sealed,preflight,scan,...report(DATA,profiles,audit?.items),audit:audit?.warnings}
console.log(JSON.stringify(factory("redact") ? scrub(result) : result,null,2))
if (preflight && !preflight.ok) process.exitCode = 1
if (docs.length || audit?.warnings.length) process.exitCode = 1
