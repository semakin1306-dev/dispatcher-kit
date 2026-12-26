// Основание для переноса зелёных тестов. Не является вердиктом ревью.
// Сохраняем ссылку на неизменяемое дерево один раз для всей группы прогонов.
import fs from "node:fs"
import path from "node:path"
import { digestKey } from "./attempts.mjs"
import { freezeTree } from "./audit-tree.mjs"
import { writeAtomicSync } from "./store.mjs"

const pending = new Map()
const saving = new Map()
export function waitRegression(key) { return saving.get(key) }
const fileOf = (data,t,wave,base,content) => path.join(data,"regression",digestKey(t.epic,t.key,wave,base,content)+".json")
const hash = /^[a-f0-9]{64}$/

function valid(j,t,wave) {
  return j.tree===t.key && j.epic===t.epic && j.factoryWave===wave && j.auto &&
    ((j.status==="ok" && j.code===0) || (j.status==="fail" && j.code===1)) &&
    !j.force && !j.dry && !j.cancelled && !j.skipped && !j.envFail && !j.infra && !j.quarantine && !j.splitOf && !j.splitParent &&
    j.fpStart && j.fpStart===j.fpEnd && j.treeSha && j.endedAt && j.factoryLog?.chars && hash.test(j.factoryLog.hash) &&
    hash.test(j.factoryStart) && j.factoryStart===j.factoryEnd
}

export async function saveRegression(data,t,base,jobs,freeze=freezeTree) {
  const wave = (t.wagon || t.wave || "").toUpperCase()
  if (!wave || !t.fp || !base || !t.regress?.length || !t.regress.some(r=>["ok","fail"].includes(r.status))) return
  // Снимок хранит границу прогона. Какие файлы прошли, доказывает только provenSpecs по журналам.
  const tasks = new Set(t.regress.map(r=>r.task))
  // В очереди порядок выдачи, а для доказательств важен порядок завершения.
  let last
  for (const j of jobs) {
    if (j.fpEnd===t.fp && tasks.has(j.task) && valid(j,t,wave) && (!last || j.endedAt>last.endedAt)) last=j
  }
  if (!last) return
  const content = last.factoryEnd, file = fileOf(data,t,wave,base,content)
  const running=pending.get(file)
  if (running) {
    if (last.endedAt>running.last.endedAt) running.last=last
    return running.work
  }
  const entry={last}
  const work = (async()=>{
    let row
    if (fs.existsSync(file)) {
      try { row=JSON.parse(fs.readFileSync(file,"utf8")) } catch { /* пересобрать повреждённую запись */ }
    }
    const same=row?.content===content && row.wave===wave && row.base===base &&
        row.treeSha===last.treeSha && row.fp===last.fpEnd
    // При переносе verifiedChanges сверяет оба дерева полностью. Пока идут пакеты,
    // один и тот же снимок не нужно повторно копировать при каждой новой отметке.
    if (!same || !fs.existsSync(path.join(data,"audit","trees",content))) {
      const snapshot = await freeze(data,t.path,wave,base)
      if (snapshot.content!==content) throw Error("После регресса снимок изменился")
    }
    const end=entry.last
    if (same && row.at>=end.endedAt && jobs.some(j=>j.id===row.id && j.endedAt===row.at && valid(j,t,wave))) return
    fs.mkdirSync(path.dirname(file),{recursive:true})
    writeAtomicSync(file,JSON.stringify({id:end.id,content,base,wave,fp:end.fpEnd,treeSha:end.treeSha,at:end.endedAt}),{mode:0o600})
  })()
  entry.work=work
  pending.set(file,entry)
  saving.set(t.key,work)
  try { await work } finally {
    pending.delete(file)
    if (saving.get(t.key)===work) saving.delete(t.key)
  }
}

export function regressionSources(data,t,base,history) {
  const wave = (t.wagon || t.wave || "").toUpperCase(), sources = [], seen = new Set()
  for (const j of [...history].reverse()) {
    if (j.fpEnd===t.fp || !valid(j,t,wave) || seen.has(j.factoryEnd)) continue
    const file = fileOf(data,t,wave,base,j.factoryEnd)
    if (!fs.existsSync(file)) { seen.add(j.factoryEnd); continue }
    let row
    try { row=JSON.parse(fs.readFileSync(file,"utf8")) } catch { continue }
    if (row?.id!==j.id || row.content!==j.factoryEnd || row.wave!==wave || row.base!==base ||
        row.treeSha!==j.treeSha || row.fp!==j.fpEnd || row.at!==j.endedAt) continue
    seen.add(row.content)
    sources.push(row)
  }
  return sources
}
