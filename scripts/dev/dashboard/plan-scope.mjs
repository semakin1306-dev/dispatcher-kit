import fs from "node:fs"
import path from "node:path"
import { matchAny } from "./path-globs.mjs"
import { writeAtomicSync } from "./store.mjs"

export function readScope(plan,wave) {
  const heads = [...plan.matchAll(/^```dispatcher-scope[^\n]*/gm)]
  if (!heads.length) return null
  const m = /^```dispatcher-scope[ \t]+(WV-\d{4})[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/m.exec(plan)
  if (heads.length !== 1 || !m || m[1] !== wave?.toUpperCase()) throw Error("Проверьте номер волны и единственность dispatcher-scope")
  const allowed = JSON.parse(m[2])
  if (!Array.isArray(allowed) || !allowed.length || allowed.some(g => typeof g !== "string" || !g.trim() || /(^\/|\\|(^|\/)\.\.(\/|$)|[\r\n])/.test(g)))
    throw Error("Нужен список относительных путей dispatcher-scope")
  const start = m.index + m[0].indexOf("\n") + 1
  return { allowed, start, end:start + m[2].length }
}

// Источники связей задаёт установка. Текст плана и сообщения проверок не могут выдавать права.
export function expandScope(source,wave,project,area) {
  const rules = project.scopeDependencies || []
  const scope = rules.length && readScope(source,wave)
  if (!scope) return {text:source, added:[]}
  const {allowed,start,end} = scope
  const deny = [...project.deny.edit,...project.deny.read,...project.protected,...(project.areas[area]?.denyEdit || [])]
  const added = []
  // Итератор посещает добавленные пути. Каждый конкретный файл попадает в очередь один раз.
  for (const file of allowed) {
    for (const {when,add,reason} of rules) {
      if (!when.includes(file) && !matchAny(file,when)) continue
      if (matchAny(add,allowed)) continue
      if (matchAny(add,deny)) throw Error("Зависимый файл закрыт для слота: " + add)
      allowed.push(add)
      added.push({file,add,reason})
    }
  }
  if (!added.length) return {text:source,added}
  const nl = source.includes("\r\n") ? "\r\n" : "\n"
  const notes = added.map(x => "- `" + x.add + "` ← `" + x.file + "` — " + x.reason)
  const tail = source.slice(end).replace(/^```[ \t]*/, m => [m,"","Зависимые файлы (только для связанной правки)",...notes].join(nl))
  return {text:source.slice(0,start) + JSON.stringify(allowed,null,2).replaceAll("\n",nl) + nl + tail,added}
}

export function saveScope(file,source,expanded,wave) {
  if (!expanded.added.length) return
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || !path.basename(file).startsWith(wave+"-") || !file.endsWith(".md") || fs.readFileSync(file,"utf8") !== source)
    throw Error("Проверьте путь и актуальность плана " + wave)
  writeAtomicSync(file,expanded.text,{mode:stat.mode & 0o777})
}
