// Проверка согласованности плана и карты. Сама приёмка остаётся отдельной станцией.
import fs from "node:fs"
import path from "node:path"
import {criteriaBody,parseChecklist} from "./accept-rules.mjs"

function read(root,relative) {
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).some(s=>!s || s==="." || s==="..")) return
  const base=fs.realpathSync(root), file=path.resolve(base,relative)
  try {
    const st=fs.lstatSync(file)
    if (!st.isFile() || st.size>1024*1024 || fs.realpathSync(file)!==file) return
    return fs.readFileSync(file,"utf8")
  } catch { return }
}

export function acceptanceGaps(root,plan,wave,pattern) {
  if (!pattern || !/^WV-\d+$/i.test(wave)) return []
  const file=pattern.replaceAll("{wave}",wave.toLowerCase())
  // У старых планов без карты остаются прежние требования.
  if (!plan.includes(file)) return []
  const body=criteriaBody(plan,wave.toUpperCase())
  if (!body) return []
  const {items,errors}=parseChecklist("```checklist\n"+body+"\n```")
  if (errors.length) throw Error("Не удалось разобрать критерии волны")
  const automatic=items.filter(i=>i.how==="auto")
  if (!automatic.length) return []
  let map
  try { map=JSON.parse(read(root,file)) } catch {}
  if (map?.wave!==wave.toUpperCase() || !Array.isArray(map.items))
    return ["Нет корректной карты приёмки "+file+" для "+wave]
  const gaps=[]
  for (const {id} of automatic) {
    const rows=map.items.filter(x=>x?.id===id)
    const row=rows[0], tag="["+id+"]"
    if (rows.length!==1 || row.how!=="auto") {
      gaps.push(file+" "+tag+" — план требует один автоматический сценарий. Ручная отметка его не заменяет.")
      continue
    }
    const name=row.file
    const text=typeof name==="string" && /^[\w.-]+\.(?:spec|test)\.[cm]?[jt]sx?$/.test(name) &&
      read(root,path.join(path.dirname(file),name))
    const titles=text && text.matchAll(/^\s*(?:test|it)\s*\(\s*(['"`])([^\n]*?)\1\s*,/gm)
    if (!titles || ![...titles].some(m=>m[2].includes(tag)))
      gaps.push(file+" "+tag+" — нужен исполняемый тест с этой меткой в указанном файле сценария.")
  }
  return gaps
}
