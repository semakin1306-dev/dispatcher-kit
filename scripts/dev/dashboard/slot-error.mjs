import { mask } from "../factory.mjs"
import { cleanLines, guardReason } from "./digest.mjs"
import { compactBlockers, openCards } from "./review-findings.mjs"
import { prompt } from "../prompts.mjs"

// В сводке Jest часто остаётся только expect(...). Забираем обе стороны
// сравнения до обрезки, в том числе если между ними много одинаковых полей.
function comparison(lines) {
  const start = lines.findIndex(l => /^\s*-?\s*Expected(?:\s|:)/i.test(l))
  if (start < 0) return ""
  const part = lines.slice(start, start + 80)
  const end = part.findIndex((l,i) => i && /^\s*(?:at |>|FAIL |[-+]?\s*Expected\b)/.test(l))
  const diff = part.slice(0, end < 0 ? part.length : end)
  const side = sign => diff.filter(l => l.trimStart().startsWith(sign)).slice(0,3)
  const rows = [...side("-"), ...side("+")]
  if (!rows.length) return diff.slice(0,4).join("\n").slice(0,700)
  return rows.map(l => l.trim().slice(0,150)).join("\n")
}

export function slotError(raw, summary, limit = 2000) {
  const lines = cleanLines(mask(raw))
  const excerpt = mask(summary).split("\n").filter(l => !/⤷ Полный лог|dash-log\.mjs|SECURITY_OVERRIDE/.test(l)).join("\n")
  const detail = guardReason(lines) || comparison(lines)
  return [detail && !excerpt.includes(detail) ? detail : "", excerpt].filter(Boolean).join("\n").slice(0,limit)
}

// У изолированного автора уже есть формат ответа. Для одной автоматической сборки
// оставляем диагностику компилятора, без дублирующих хвоста, правил чата и сводки pnpm.
export function buildFailure(job,raw,root,wave,jobs=[]) {
  if (!["build","typecheck"].includes(job?.task) || !job.auto || job.status!=="fail" || job.na || !root || !wave || !/^j\d+$/.test(job.id)) return
  const lines=cleanLines(mask(raw))
  const errors=new Set(), files=new Set(), missing=new Set()
  let dir="", narrow=true
  for (const line of lines) {
    if (/^> \S+ (build|compile|typecheck) /.test(line)) {
      const prefix=line.replace(/^> \S+ (build|compile|typecheck) /,"")
      dir=prefix.startsWith(root+"/") ? prefix.slice(root.length+1)+"/" : ""
    }
    const hit=/^(.+?\.[cm]?[jt]sx?)\((\d+),(\d+)\): error (TS\d+): (.+)$/.exec(line)
    if (!hit) {
      if (/\berror TS\d+|\b(?:EACCES|ENOSPC|ENOENT|ECONNREFUSED|ENOMEM|EAI_AGAIN)\b|(?:^|\s)(?:fatal|error):|^\s{2,}\S/i.test(line) &&
          !/^\s+\(в .+\)$/.test(line)) return
      continue
    }
    const name=hit[1].startsWith(root+"/") ? hit[1].slice(root.length+1) : dir+hit[1]
    if (name.startsWith("/") || name.includes("..") || /[\\\0]/.test(name)) return
    if (hit[4]!=="TS2339" || !dir && job.task!=="typecheck") narrow=false
    if (hit[4]==="TS2304" || hit[4]==="TS2552") missing.add(name)
    files.add(name)
    errors.add(name+"("+hit[2]+","+hit[3]+"): "+hit[4]+" "+hit[5])
  }
  if (!errors.size) return
  const seconds=Math.round((job.endedAt-job.startedAt)/1000)
  const duration=Number.isFinite(seconds) && seconds>=0 ? " · "+seconds+" с" : ""
  const label=job.task==="typecheck" ? "Проверка типов" : "Автосборка"
  const message=[label+" "+job.id+" · "+wave+" · ошибка"+duration,...errors].join("\n")
  if (message.length>1500) return
  // После правки по ревью компилятор может снова не найти имя. Одной
  // диагностики недостаточно, чтобы исключить уже отвергнутую реализацию.
  if (missing.size && job.epic && job.tree) {
    const last=jobs.findLast(j=>j.task==="review" && j.tree===job.tree && j.epic===job.epic && j.reviewWave===wave)
    if (last?.status==="fail" && last.reported && last.reportedAt && last.reportedAt<=job.startedAt) {
      const cards=openCards([last]).filter(f=>f.jobId===last.id && missing.has(f.file))
      const detail=compactBlockers(cards,1800)
      if (detail) return {message:message+"\n"+prompt("flash-missing-name",{detail:mask(detail)})}
    }
  }
  return {message,file:narrow && files.size===1 ? [...files][0] : undefined}
}

// Читаем все пункты до обрезки сводки. Путь в начале пункта указывает
// на нарушение. Ссылка в скобках объясняет его и не даёт прав на файл.
export function guardFailure(job,raw,wave) {
  if (!job?.auto || job.status!=="fail" || job.na || !wave || !/^j\d+$/.test(job.id)) return
  const lines=cleanLines(mask(raw))
  const end=lines.findLastIndex(l=>/КРАСНЫЙ шаг.*guard:/.test(l))
  const name=lines[end]?.match(/guard:[a-z0-9_-]+/i)?.[0]
  if (!name || lines.slice(0,end).some(l=>/КРАСНЫЙ шаг/.test(l))) return
  const start=lines.slice(0,end).findLastIndex(l=>l.includes("["+name+"]"))
  if (start<0) return
  const items=lines.slice(start+1,end).map(l=>l.trim()).filter(l=>/^[•✗✖-]/.test(l))
  const count=lines[start].match(/нарушений\s*:\s*(\d+)/i)
  if (!items.length || count && Number(count[1])!==items.length || items.join("\n").length>6000) return
  const files=new Set()
  for (const item of items) {
    const m=/^[•✗✖-]\s+(?:[\p{L}\d_-]+:\s+)?((?:[\w@.\[\]-]+\/)+[\w@.\[\]-]+\.[a-z0-9]+)(?=[:\s]|$)/iu.exec(item)
    if (!m || m[1].split("/").some(part=>part===".." || part===".") || /SECURITY_OVERRIDE/.test(item)) return
    const rest=item.slice(m[0].length).replace(/\([^()]*\)/g,"")
    if (/[\w.-]+\/[\w./-]+\.[\w]+/.test(rest)) return
    files.add(m[1])
  }
  return {message:["Гард "+name+" · "+job.id+" · "+wave,...items].join("\n"),focus:{guard:name,files:[...files]}}
}
