// Части полного прогона могут содержать несколько семейств тестов.
// Наблюдаем только уже открытые карточки, не меняя подбор задач регресса.
import { compileParser, parseWith } from "./parsers.mjs"
import { close, TARGET } from "./quarantine-rules.mjs"

export function usable(job) {
  return ["ok","fail"].includes(job.status) && !job.cancelled && !job.timedOut &&
    !job.hung && !job.envFail && !job.infra && !job.splitOf &&
    !(job.status === "fail" && [130,137,143].includes(job.code)) &&
    !(job.fpStart && job.fpEnd && job.fpStart !== job.fpEnd)
}

export function evidence(job, parser, text, cards) {
  if (!usable(job) || !job.endedAt || !text) return []
  const { passed, failed } = parseWith(compileParser(parser), text)
  const infra = failed.length ? infrastructureOnly(text) : new Set()
  const results = new Map()
  for (const [names, ok] of [[passed,true],[failed,false]]) {
    for (const name of names) {
      const file = name.replaceAll("\\","/").replace(/^\.\//,"")
      const q = cards[file]
      if (q?.active && !infra.has(file) && job.endedAt >= q.since) results.set(file, ok)
    }
  }
  return [...results].map(([file,ok]) => [file, {job:job.id, at:job.endedAt, ok, code:job.treeSha ? "stg:"+job.treeSha : "", part:true}])
}

// Повторяем события в порядке завершения. До последнего сбоя серия не важна.
// Если обрезанная история не подтверждает текущую серию, оставляем карточку.
export function mergeEvidence(cards, history, events) {
  const groups = new Map()
  for (const [f,x] of events) {
    if (!groups.has(f)) groups.set(f,new Map())
    groups.get(f).set(x.job,x)
  }
  const closed = [], skipped = []
  let added = 0
  for (const [f,extra] of groups) {
    const q = cards[f], h = history[f] || []
    if (!q?.active) continue
    for (const x of h) extra.delete(x.job)
    const fresh = [...extra.values()].filter(x => x.at >= q.since && x.at > (q.lastFail || 0))
    if (!fresh.length) continue
    const base = h.filter(x => x.at >= q.since && x.at > (q.lastFail || 0) && x.ok)
    if (base.length !== q.green) { skipped.push(f); continue }
    const all = [...h,...fresh].sort((a,b) => a.at-b.at)
    const last = all.at(-1), lastFail = all.findLast(x => !x.ok)?.at || 0
    const sinceFail = Math.max(lastFail,q.lastFail || 0)
    const green = all.filter(x => x.ok && x.at >= q.since && x.at > sinceFail).length
    const next = {...q, green, last:last.at, job:last.job}
    if (sinceFail) next.lastFail = sinceFail
    history[f] = all.slice(-20)
    added += fresh.length
    if (green >= TARGET) closed.push(f)
    cards[f] = green >= TARGET ? close(next,last.at,TARGET+" успешных прогонов") : next
  }
  return {added,closed,skipped}
}

// Только первичная ошибка каждого теста. Посторонний текст из console.log
// и сбой соседнего файла не оправдывают упавшую проверку.
export function infrastructureOnly(text) {
  const clean = text.replace(/\x1b\[[0-9;]*m/g,"")
  const verdict = new Map()
  for (const section of clean.split(/^(?=(?:FAIL|PASS)\s+)/m)) {
    const file = /^FAIL[ \t]+(\S+\.(?:spec|test)\.[cm]?[jt]sx?)\b/.exec(section)?.[1]?.replaceAll("\\","/")
    if (!file) continue
    const errors = section.split(/^  [●✗] .*$/m).slice(1)
    const infra = errors.length > 0 && errors.every(block => {
      const first = block.trimStart().split("\n",1)[0].trim()
      return /^(?:Error: )?ENOSPC: no space left on device/i.test(first) ||
        /^(?:error: )?(?:система баз данных запускается|the database system is starting up|connect ECONNREFUSED 127\.0\.0\.1:(?:5432|55432))$/i.test(first) ||
        /^(?:error|DriverException): .*?(?:No space left on device|нет места на устройстве)/i.test(first)
    })
    verdict.set(file, verdict.get(file) !== false && infra)
  }
  return new Set([...verdict].filter(([,ok])=>ok).map(([f])=>f))
}

export function repairInfra(cards, history, read, now) {
  const invalid = new Map(), closed = []
  let removed = 0
  for (const [file,q] of Object.entries(cards)) {
    if (!q.active) continue
    const h = history[file] || []
    const clean = h.filter(x => {
      if (x.ok || x.at <= (q.previous || 0)) return true
      if (!invalid.has(x.job)) invalid.set(x.job,infrastructureOnly(read(x.job)))
      return !invalid.get(x.job).has(file)
    })
    if (clean.length === h.length || (h.length === 20 && !clean.some(x => !x.ok && x.at > (q.previous || 0)))) continue
    removed += h.length - clean.length
    history[file] = clean
    const lastFail = clean.findLast(x => !x.ok && x.at > (q.previous || 0))
    const last = clean.at(-1)
    const next = {...q, lastFail:lastFail?.at, job:last?.job, last:last?.at,
      failures:(q.failures || []).filter(id => !invalid.get(id)?.has(file)),
      green:clean.filter(x => x.ok && x.at >= q.since && x.at > (lastFail?.at || 0)).length}
    if (!lastFail && h.some(x => !x.ok && x.at === q.lastFail) && !q.wagon) {
      cards[file] = close(next,now,"подтверждены только сбои инфраструктуры")
      closed.push(file)
    } else cards[file] = next
  }
  return {removed,closed}
}
