// Проверки дают подсказки. Источники вердиктов — станции, тесты и человек.
import fs from "node:fs"
import path from "node:path"
import { digestKey } from "./attempts.mjs"
import { writeAtomicSync } from "./store.mjs"
import { parseChecklist, criteriaBody, itemOwner } from "./accept-rules.mjs"

export { feature } from "../runtime-guards.mjs"

export function route(plan, runtime, routes) {
  const level = /^Сложность:[ \t]*(простая|обычная|сложная)[ \t]*\r?$/im.exec(plan)?.[1]?.toLowerCase()
  const model = routes?.[runtime]?.[level]
  return level && typeof model === "string" ? model.trim() : ""
}

export function waveAudit(plan, wave, source, answer, patch = "") {
  const warnings = []
  let items = []
  try {
    const body = criteriaBody(plan,wave)
    if (!body) warnings.push("Нет критериев текущей волны")
    else {
      const result = parseChecklist("```checklist\n" + body + "\n```")
      items = result.items
      if (result.errors.length) warnings.push("Ошибки чек-листа: " + result.errors.length)
    }
  } catch { warnings.push("Не разобраны критерии или сценарии") }
  const ids = text => new Set([...text.matchAll(/\[(i\d{1,3}[a-z]?)\]/gi)].map(m => m[1].toLowerCase()))
  if (typeof source === "string") {
    const tags = ids(source)
    for (const x of items) if (x.how === "auto" && !tags.has(x.id)) warnings.push("Нет теста [" + x.id + "]")
    for (const id of tags) if (!items.some(x => x.id === id)) warnings.push("Лишняя метка [" + id + "]")
  }
  if (typeof answer === "string") {
    const cited = ids(answer)
    for (const item of items) if (!cited.has(item.id)) warnings.push("В отчёте нет [" + item.id + "]")
    if (/оставил[аи]? на потом|осталось доделать|не успел[аи]? реализовать/i.test(answer)) warnings.push("В отчёте есть отложенная работа")
    if (/^\+(?!\+\+).*\b(TODO|FIXME|NotImplementedError|stub)\b/im.test(patch)) warnings.push("В добавленных строках возможна заглушка")
  }
  return { warnings, items }
}

export function memoryFields(text) {
  const fields = {}
  for (const [,k,v] of text.matchAll(/^(Цель|Решение|Проверено|Следующий шаг|СВОДКА):[ \t]*(.+)$/gmi)) {
    if (!/password|token|secret|пароль|токен|bearer |ключ доступа/i.test(v)) fields[k.toLowerCase()] = v.trim().slice(0,420)
  }
  return fields
}
const memoPath = (data, scope) => path.join(data,"memory",digestKey(scope)+".json")
export function remember(data, scope, text) {
  const fields = memoryFields(text)
  if (!scope.fp || !scope.wave || !Object.keys(fields).length) return
  const file = memoPath(data,scope)
  fs.mkdirSync(path.dirname(file),{recursive:true, mode:0o700})
  writeAtomicSync(file, JSON.stringify({ scope, fields, at: Date.now() }), { mode:0o600 })
}
export function recall(data,scope) {
  if (!scope.fp || !scope.wave) return ""
  try {
    const row = JSON.parse(fs.readFileSync(memoPath(data,scope),"utf8"))
    return digestKey(row.scope) === digestKey(scope) ? JSON.stringify(row.fields).slice(0,3000) : ""
  } catch { return "" }
}

const casesFile = data => path.join(data,"manual-cases.json")
export function manualCases(data) {
  try { return JSON.parse(fs.readFileSync(casesFile(data),"utf8")) }
  catch (e) { if (e.code === "ENOENT") return []; throw e }
}
const caseId = x => digestKey(x.where,x.todo,x.expect)
export function collectCases(data, origin, items) {
  const rows = new Map(manualCases(data).map(x => [caseId(x), x]))
  for (const x of items.filter(x => x.how === "manual")) {
    const { where, todo, expect } = x
    const id = caseId(x), prev = rows.get(id)
    rows.set(id, { where, todo, expect, owner: itemOwner(x), first: prev?.first || origin, last: origin, at: Date.now() })
  }
  writeAtomicSync(casesFile(data),JSON.stringify([...rows.values()]),{mode:0o600})
}

export function suggestions(rows,items) {
  const screens = new Set(items.map(x => x.where.trim().toLowerCase()))
  const present = new Set(items.map(caseId))
  return rows.filter(x => screens.has(x.where.trim().toLowerCase()) && !present.has(caseId(x))).sort((a,b) => b.at-a.at)
}

export function usageSummary(events) {
  const by = new Map()
  for (const e of events) {
    if (!["agent.turn","agent.service"].includes(e.type)) continue
    const id = JSON.stringify([e.epic,e.key,e.wave])
    if (!by.has(id)) by.set(id, { epic:e.epic, slot:e.key, wave:e.wave, turns:0, reads:0, rereads:0, retries:0, tokens:0, recovery:0, review:0, cost:0, unmeasured:0 })
    const row = by.get(id), tokens = (e.in || 0) + (e.out || 0)
    row.turns++
    row.tokens += tokens
    row.cost += e.cost || 0
    if (!e.measured && !tokens) row.unmeasured++
    row.reads += e.reads || 0
    row.rereads += e.rereads || 0
    if (e.repeated || /resume|turn-retry|rotate|reserve/.test(e.kind || e.reason)) { row.retries++; row.recovery += tokens }
    if (/review/.test(e.purpose || e.role || e.reason)) row.review += tokens
  }
  return [...by.values()]
}

// Ограничиваем только полные чтения файлов слота. Запросить следующий диапазон можно всегда.
export function readBudget(cwd, ev) {
  const x = ev.input
  if (ev.kind === "bash" && Array.isArray(x?.commandActions)) {
    for (const action of x.commandActions) {
      if (action?.type !== "read" || !/^(?:\S*\/)?(?:cat|tac|type|Get-Content)\s/i.test(action.command)) continue
      if (/[|]|\s-(?:TotalCount|First|Tail)\s/i.test(action.command)) continue
      const limit = readBudget(cwd,{kind:"read",input:{path:action.path}})
      if (limit) return limit
    }
    return null
  }
  if (!cwd || ev.kind !== "read" || !x?.path || (Number.isInteger(x.limit) && x.limit > 0 && x.limit <= 500)) return null
  try {
    const root = fs.realpathSync(cwd), file = fs.realpathSync(path.resolve(cwd,x.path))
    const rel = path.relative(root,file)
    if (path.isAbsolute(rel) || rel.startsWith("..")) return null
    const stat = fs.statSync(file)
    if (stat.isFile() && stat.size > 512*1024) return {deny:"Файл больше 512 КиБ. Укажите диапазон до 500 строк или используйте поиск."}
  } catch { /* недоступный путь разбирает рантайм */ }
  return null
}

// Необязательный аудит набора Markdown-файлов спецификации. Ссылки не открываем в сети.
export function documentAudit(root) {
  const base = fs.realpathSync(root), warnings = [], defined = new Map(), refs = new Set()
  const visit = dir => {
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      if (entry.isSymbolicLink() || entry.name.startsWith(".") || entry.name === "node_modules") continue
      const file = path.join(dir,entry.name), rel = path.relative(base,file)
      if (entry.isDirectory()) { visit(file); continue }
      if (!entry.isFile() || !/\.md$/i.test(file)) continue
      const text = fs.readFileSync(file,"utf8").replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*/gm,"")
      for (const [id] of text.matchAll(/\bADR-\d{3,}[A-Z]?(?:\.\d+)?\b/g)) refs.add(id)
      for (const [,id] of text.matchAll(/^#{1,6}\s+(ADR-\d{3,}[A-Z]?(?:\.\d+)?)\b/gm)) {
        if (defined.has(id)) warnings.push(id+" определён повторно в "+rel+" и "+defined.get(id))
        defined.set(id,rel)
      }
      for (const [,href] of text.matchAll(/\]\(([^\s)#]+)(?:#[^)]*)?\)/g)) {
        if (/^(?:[a-z]+:|\/)/i.test(href)) continue
        let target
        try { target = decodeURIComponent(href) } catch { target = href }
        if (!fs.existsSync(path.resolve(dir,target))) warnings.push(rel+" — нет файла "+href)
      }
    }
  }
  visit(base)
  for (const ref of refs) if (!defined.has(ref)) warnings.push("Нет определения "+ref)
  return warnings
}
