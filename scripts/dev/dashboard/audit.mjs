import { factory, mask } from "../factory.mjs"
import fs from "node:fs"
import path from "node:path"
import { prompt } from "../prompts.mjs"
import { writeAtomicSync } from "./store.mjs"
import { digest, reviewRound } from "./review-session.mjs"

const axes = ["план","корректность","тесты","соответствие плана файлам","безопасность","внешние интерфейсы","данные","соглашения",
  "конкурентность","откат","производительность","наблюдаемость"]
export const CODEX_PACKET_LIMIT = 192000
export function packets(parts,limit=8000) {
  const out = []
  for (const {block,file} of parts) {
    if (out.length && out.at(-1).length + block.length <= limit) { out[out.length-1] += block; continue }
    let rest = block
    while (rest) {
      const prefix = rest === block ? "" : file.slice(0,Math.floor(limit/4))+" (продолжение)\n"
      let n = limit-prefix.length
      if (rest.length > n) {
        const line = rest.lastIndexOf("\n",n-1)
        if (line > n/2) n = line+1
        if (/[\uD800-\uDBFF]/.test(rest[n-1])) n--
      }
      out.push(prefix+rest.slice(0,n))
      rest = rest.slice(n)
    }
  }
  return out.length ? out : [""]
}
function parse(text,id,n) {
  if (typeof text !== "string" || /──|\x1b/.test(text) || text.split("ВЕРДИКТ:").length !== 2) return
  const [head,row,...body] = text.trim().split(/\r?\n/)
  const vote = /^ВЕРДИКТ: (ЗА|ВОПРОСЫ|ПРОТИВ)$/.exec(head)?.[1]
  const prefix = "ОЦЕНКИ "+id+" "
  if (!vote || !row?.startsWith(prefix)) return
  const raw = row.slice(prefix.length)
  // Разделители групп в отрицательной оценке не должны скрывать замечание.
  // Для положительного вердикта сохраняем строгую форму без разделителей.
  const marks = vote === "ЗА" ? raw : raw.replace(/([+?-])[ \t]+(?=[+?-])/g,"$1")
  if (marks.length !== n || /[^+?-]/.test(marks)) return
  if ((vote === "ЗА") !== /^\++$/.test(marks) || (vote !== "ЗА" && !body.join("").trim())) return
  return {vote,marks,body:body.join("\n")}
}

export async function audit({data,identity,snapshot,parts,risky,fast,render,run,progress,force,cancelled,runtime,previous,delta,remember,clean=false,preferClean,singleCall=false,repeat}) {
  // В Codex передаём связанные изменения вместе, чтобы ревьюер видел и реализацию, и её тесты.
  const checks = axes.slice(0,risky ? 12 : fast ? 4 : 8)
  const codex = runtime === "codex"
  const limit = singleCall && codex ? 320000 : CODEX_PACKET_LIMIT
  const split = packets(parts,codex ? limit : 8000)
  // Большой исходный снимок не мешает целиком проверить небольшую разницу.
  // Истории отдельных фрагментов не продолжаем. Для них нужен самодостаточный запрос.
  if (repeat && (!singleCall || !codex || !repeat.text?.trim() || repeat.text.length>CODEX_PACKET_LIMIT))
    throw Error("Нет допустимого пакета повторного ревью Astra")
  const eligible = !repeat && codex && !force && (previous?.id || clean && previous?.segmented) && delta
  const compact = eligible && split.length > 1 && !cancelled() ? await delta() : null
  const joined = compact && compact.length <= CODEX_PACKET_LIMIT && compact.length < parts.reduce((n,p) => n+p.block.length,0)
  const chunks = repeat || joined ? [parts.map(p => p.block).join("")] : split
  if (singleCall && chunks.length>1) throw Error("Аудит требует нескольких запросов. Разделите задачу до ревью")
  const dir = path.join(data,"audit","checks")
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const results = []
  for (const [i,chunk] of chunks.entries()) {
    if (cancelled()) return {ok:false,err:"Ревью отменено"}
    const full = render(chunk), base = repeat ? repeat.text : full, position = (i+1)+"/"+chunks.length
    if (repeat && base.length>=full.length)
      throw Error("Повтор Astra не короче полной проверки. Нужен разбор границ правки")
    const id = digest(JSON.stringify([snapshot,identity,position,base])).slice(0,16)
    const tail = "\n\n"+prompt("audit-packet",{position,id,axes:checks.join(", "),marks:"+".repeat(checks.length)})
    const input = base+tail
    const key = digest(JSON.stringify([identity,snapshot,input]))
    const file = path.join(dir,key+".json")
    let result
    if (!force) try {
      const row = JSON.parse(fs.readFileSync(file,"utf8"))
      if (row.hash === digest(key+row.text)) result = parse(row.text,id,checks.length)
    } catch { /* Нет валидной точки, повторяем фрагмент. */ }
    const reused = !!result
    if (!result) {
      // Один полный пакет соответствует одной истории. Независимые фрагменты не смешиваем.
      const single = runtime === "codex" && chunks.length === 1
      const next = single && eligible ? (joined ? compact : await delta()) : null
      const resume = next && next.length < base.length ? previous : null
      const isolated = !!repeat || !!resume && (clean || !!preferClean?.())
      const r = isolated ? await run(repeat ? input : next+tail,undefined,true) : await reviewRound({previous:resume,full:input,next:next+tail,run,cancelled,allowReset:!singleCall && !joined})
      if (!r.ok || cancelled()) return {...r,ok:false,text:""}
      if (factory("redact")) r.text = mask(r.text)
      result = parse(r.text,id,checks.length)
      if (!result) return {ok:false,text:"",err:"Неполная оценка фрагмента "+position}
      if (single && r.sessionId) remember?.(r.sessionId, {continued:!!r.continued,reset:!!r.reset,
          clean:isolated,fullChars:full.length+tail.length,sentChars:next && (isolated || r.continued) ? next.length+tail.length : input.length})
      writeAtomicSync(file,JSON.stringify({hash:digest(key+r.text),text:r.text}),{mode:0o600})
    }
    results.push(result)
    progress({done:i+1,total:chunks.length,reused,marks:result.marks})
  }
  // Только после проверки всех частей можно сохранить базу без идентификатора сессии.
  if (codex && chunks.length > 1) remember?.(null,{segmented:true,continued:false,clean:false})
  const worst = ["ПРОТИВ","ВОПРОСЫ","ЗА"].find(v => results.some(r => r.vote === v))
  return {ok:true,text:["ВЕРДИКТ: "+worst,...results.map(r => r.body).filter(Boolean)].join("\n")}
}
