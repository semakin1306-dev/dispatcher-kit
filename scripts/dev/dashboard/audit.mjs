import { factory, mask } from "../factory.mjs"
import fs from "node:fs"
import path from "node:path"
import { prompt } from "../prompts.mjs"
import { writeAtomicSync } from "./store.mjs"
import { digest } from "./review-session.mjs"

const axes = ["план","корректность","тесты","соответствие плана файлам","безопасность","внешние интерфейсы","данные","соглашения",
  "конкурентность","откат","производительность","наблюдаемость"]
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
  const marks = row?.split(" ")[2]
  if (!vote || !marks || row !== "ОЦЕНКИ "+id+" "+marks || marks.length !== n || /[^+?-]/.test(marks)) return
  if ((vote === "ЗА") !== /^\++$/.test(marks) || (vote !== "ЗА" && !body.join("").trim())) return
  return {vote,marks,body:body.join("\n")}
}

export async function audit({data,identity,snapshot,parts,risky,fast,render,run,progress,force,cancelled,runtime}) {
  // В Codex передаём связанные изменения вместе, чтобы ревьюер видел и реализацию, и её тесты.
  const chunks = packets(parts,runtime === "codex" ? 160000 : 8000), checks = axes.slice(0,risky ? 12 : fast ? 4 : 8)
  const dir = path.join(data,"audit","checks")
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const results = []
  for (const [i,chunk] of chunks.entries()) {
    if (cancelled()) return {ok:false,err:"Ревью отменено"}
    const base = render(chunk), position = (i+1)+"/"+chunks.length
    const id = digest(JSON.stringify([snapshot,identity,position,base])).slice(0,16)
    const input = base+"\n\n"+prompt("audit-packet",{position,id,axes:checks.join(", "),marks:"+".repeat(checks.length)})
    const key = digest(JSON.stringify([identity,snapshot,input]))
    const file = path.join(dir,key+".json")
    let result
    if (!force) try {
      const row = JSON.parse(fs.readFileSync(file,"utf8"))
      if (row.hash === digest(key+row.text)) result = parse(row.text,id,checks.length)
    } catch { /* Нет валидной точки, повторяем фрагмент. */ }
    const reused = !!result
    if (!result) {
      const r = await run(input)
      if (!r.ok || cancelled()) return {...r,ok:false,text:""}
      if (factory("redact")) r.text = mask(r.text)
      result = parse(r.text,id,checks.length)
      if (!result) return {ok:false,text:"",err:"Неполная оценка фрагмента "+position}
      writeAtomicSync(file,JSON.stringify({hash:digest(key+r.text),text:r.text}),{mode:0o600})
    }
    results.push(result)
    progress({done:i+1,total:chunks.length,reused,marks:result.marks})
  }
  const worst = ["ПРОТИВ","ВОПРОСЫ","ЗА"].find(v => results.some(r => r.vote === v))
  return {ok:true,text:["ВЕРДИКТ: "+worst,...results.map(r => r.body).filter(Boolean)].join("\n")}
}
