import fs from "node:fs"
import path from "node:path"
import { protect, liveId, changedFiles, scopeCheck, guardedPath } from "./audit-tree.mjs"
import { digest } from "./review-session.mjs"
import { slotPolicy } from "../areas.mjs"
import { git } from "./git.mjs"
import { TASKS } from "./tasks.mjs"
import { PROJECT } from "../slots.mjs"
import { criteriaBody, parseChecklist } from "./accept-rules.mjs"
import { writeAtomicSync } from "./store.mjs"
import { xray, summary, scanPatch } from "./xray.mjs"

export function criteria(plan,wave,scan) {
  const block = criteriaBody(plan,wave.toUpperCase())
  const {items,errors} = block ? parseChecklist("```checklist\n"+block+"\n```") : {items:[],errors:[]}
  if (errors.length || (block && !items.length) || (!block && /^```checklist/m.test(plan))) throw Error("Не удалось разобрать критерии волны")
  const rows = [...plan.matchAll(/^```dispatcher-proof[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)]
  if (rows.length !== (plan.match(/^```dispatcher-proof/gm) || []).length || rows.length > 1) throw Error("Проверьте блок dispatcher-proof")
  const links = rows.length ? JSON.parse(rows[0][1]) : []
  if (!Array.isArray(links)) throw Error("В dispatcher-proof нужен список")
  const seen = new Set()
  for (const x of links) {
    if (!x || typeof x.file !== "string" || !x.file || typeof x.task !== "string" || !x.task || typeof (x.input ?? "") !== "string")
      throw Error("В доказательстве нужны file и task")
    const row = scan.files.find(f => f.file === x.file)
    if (!row || (x.symbol && !row.symbols.some(([s]) => s === x.symbol))) throw Error("Не найдено в коде — "+x.file+" "+(x.symbol || ""))
    if (x.id) {
      if (seen.has(x.id) || !items.some(y => y.id === x.id && y.how === "auto")) throw Error("Неверная связь критерия "+x.id)
      seen.add(x.id)
    }
  }
  for (const i of items.filter(i => i.how === "auto")) {
    if (!scan.tags[i.id] || !seen.has(i.id)) throw Error("Нужны тест с меткой ["+i.id+"] и связь dispatcher-proof")
  }
  return {links,manual:items.filter(i => i.how === "manual").map(i => i.id)}
}

export function receipts(key,jobs,needs,content,read,wave) {
  const result = []
  if (!needs.length) throw Error("Нет обязательного прогона для подтверждения результата")
  for (const {task,input="",id} of needs) {
    const j = jobs.findLast(j => j.tree === key && j.task === task && (j.input || "") === input)
    if (wave && j?.factoryWave !== wave.toUpperCase()) throw Error("Нет прогона для этой волны — "+task)
    if (!j || j.status !== "ok" || j.code !== 0 || j.cancelled || j.envFail || j.infra || j.factoryStart !== content || j.factoryEnd !== content ||
        !j.fpStart || j.fpStart !== j.fpEnd || j.dry || j.skipped || j.force || j.quarantine)
      throw Error("Нет успешного прогона на текущем снимке — "+task+" "+input)
    const log = read(j.id)?.slice(0,j.factoryLog?.chars)
    if (!log?.trim() || log.length !== j.factoryLog?.chars || digest(log) !== j.factoryLog?.hash) throw Error("Нет проверенного журнала прогона "+j.id)
    if (id && !log.split("\n").some(s => s.includes("["+id+"]") && /^\s*(?:✓|✔|PASS\b|ok\s+\d+\b)/i.test(s) && !/\b(skip|todo|fail|skipped)\b/i.test(s)))
      throw Error("В журнале "+j.id+" нет успешной проверки ["+id+"]")
    result.push({task,input,id,job:j.id,log:digest(log)})
  }
  return result
}

export async function inspectWave(data,t,plan,base) {
  await protect(data,t.path)
  const files = await changedFiles(t.path,base)
  if (files.some(guardedPath)) throw Error("Изменён защищённый файл")
  const policy = slotPolicy(t)
  scopeCheck(plan,t.wagon || t.wave,files,[...policy.deny.edit,...policy.editDeny])
  const scan = await xray(t.path,files,await scanPatch(t.path,base))
  if (scan.stubs || scan.issues.some(x => x.kind === "возможный секрет")) throw Error("В правках найдены заглушки или возможные секреты")
  return {scan:summary(scan),...criteria(plan,t.wagon || t.wave,scan)}
}

export async function attest({data,t,file,review,jobs,read,scope,expected}) {
  if (!file || t.planError || !t.wave && !t.wagon) throw Error("Нужен корректный план волны")
  const a = review?.audit
  if (!a?.complete || !a.strict || review.status !== "ok" || review.review?.verdict !== "ЗА" || review.reviewScope !== scope)
    throw Error("Нужно полное ревью 12/12 по текущему плану")
  if (!a.votes?.length || a.votes.some(x => x.done !== x.total || !x.total || !x.allPassed || x.marks !== "+".repeat(12)))
    throw Error("Нет подтверждения всех фрагментов")
  if (review.reviewPlan?.risky && (new Set(a.votes.map(x => x.role)).size < 2 || new Set(a.votes.map(x => x.runtime+"/"+x.model)).size < 2))
    throw Error("Для риска нужны два независимых голоса")
  const plan = fs.readFileSync(file,"utf8")
  const {scan,links,manual} = await inspectWave(data,t,plan,a.base)
  const tests = t.presets?.length ? t.presets : PROJECT.stations.tests.filter(id => TASKS[id] && !TASKS[id].input).map(task => ({task}))
  const required = [...PROJECT.stations.beforeBuild,...PROJECT.stations.guards,...(t.buildNeeded ? ["build"] : [])]
  if (links.some(x => !Object.hasOwn(TASKS,x.task) && x.task !== "build")) throw Error("Неизвестная задача в dispatcher-proof")
  const needs = [...required.map(task => ({task})),...tests.map(({task,input}) => ({task,input})),...links]
  const records = receipts(t.key,jobs,needs,a.content,read,t.wagon || t.wave)
  const head = await git(t.path,["rev-parse","HEAD"])
  if (expected) {
    const state = await git(t.path,["status","--porcelain","-z","--untracked-files=all"])
    if (head.out !== expected || !state.ok || state.out) throw Error("Для влива нужен чистый проверенный коммит")
  }
  if (!head.ok || await liveId(t.path) !== a.content || plan !== fs.readFileSync(file,"utf8")) throw Error("Изменился код или план")
  await protect(data,t.path)
  if (expected && (await git(t.path,["rev-parse","HEAD"])).out !== expected) throw Error("Сменился коммит")
  const report = {key:t.key,wave:t.wagon || t.wave,head:head.out,scope,content:a.content,review:review.id,votes:a.votes,records,manual,scan}
  const dir = path.join(data,"proofs"), id = digest(JSON.stringify(report))
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  writeAtomicSync(path.join(dir,id+".json"),JSON.stringify(report),{mode:0o600})
  return id
}
