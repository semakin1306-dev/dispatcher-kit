import { telemetry } from "./factory-health.mjs"
import fs from "node:fs"
import path from "node:path"
import { skillAudit } from "../../../setup/skills.mjs"
import { manualCases, suggestions, usageSummary } from "./reliability.mjs"
import { readEventJournal } from "./event-journal.mjs"
import { pending, lookup } from "./attempts.mjs"

export function report(data, profiles, items = []) {
  const events = readEventJournal(path.join(data,"events.jsonl")).rows
  const operations = path.join(data,"operations"), active = []
  if (fs.existsSync(operations)) for (const dir of fs.readdirSync(operations)) {
    const current = path.join(operations,dir,"current")
    if (!fs.existsSync(current)) continue
    try {
      const {key} = JSON.parse(fs.readFileSync(path.join(current,"owner.json"),"utf8"))
      const op = pending(data,key)
      if (op) {
        const {wave,attempt,state,at} = lookup(data,key,op.id) || op
        active.push({key,wave,attempt,state,at})
      }
    } catch { active.push({state:"unknown",dir}) }
  }
  const cases = manualCases(data)
  return {
    models:telemetry(events),
    factoryEvents:events.filter(e => ["factory.route","factory.switch","factory.protected","factory.disk","factory.process.end","factory.proof"].includes(e.type)).slice(-20),
    profiles:profiles.map(({label,dir,runtime,home}) => ({label,skills:skillAudit({dir,runtime,home})})),
    audits:events.filter(e => e.type === "audit.progress").slice(-20),
    quarantine:events.filter(e => e.type === "agent.quarantine").slice(-20),
    active, usage:usageSummary(events),
    checks:events.filter(e => e.type === "agent.quality").slice(-50).map(({key,wave,warnings}) => ({key,wave,warnings})),
    cases:cases.length, related:suggestions(cases,items)
  }
}
export const localProfiles = ["claude","codex"].map(runtime => ({label:runtime,runtime}))
