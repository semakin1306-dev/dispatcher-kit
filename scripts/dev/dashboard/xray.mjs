// Статический анализ без выполнения кода проекта. Имена и номера строк вместо содержимого.
import fs from "node:fs/promises"
import path from "node:path"
import { git } from "./git.mjs"
import { filesOf, privateFile } from "./audit-tree.mjs"
import { digest } from "./review-session.mjs"
export const sourceLimitMiB = 2
export const oversizeReason = "больше " + sourceLimitMiB + " МиБ"
const extensions = ["js","mjs","cjs","ts","tsx","jsx","py","go","rs","vue","java","php"]
const source = new RegExp("\\.("+extensions.join("|")+")$","i")
// Не принимаем за заглушки слова в документации, строках фикстур и самих правилах проверки.
function placeholder(line) {
  const clean = line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,"_")
  return /(?:\/\/|\/\*|^\s*[#*])\s*(?:TODO|FIXME|stub)\b|\b(?:unimplemented|todo)!\s*\(|\braise\s+NotImplementedError\b/i.test(clean)
    || /^\s*throw new Error\(["']not implemented/i.test(line)
}
function stubsInPatch(patch) {
  let code = false, n = 0
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) code = false
    else if (line.startsWith("+++ b/")) code = source.test(line)
    else if (code && line.startsWith("+") && placeholder(line.slice(1))) n++
  }
  return n
}
const imported = /(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["'](\.\.?\/[^"'\n]+)["']/
const symbol = /\b(?:function|class|type|interface|def|func|fn|const|struct|enum)\s+([\w$]+)/
export async function scanPatch(root,base) {
  const patch = await git(root,["diff","--no-ext-diff","--no-renames","-U0",base,"--"],60000,true)
  if (!patch.ok) throw Error("Не удалось получить полный патч")
  return patch.out
}
export async function xray(root,changed=[],patch="",select=null) {
  const loose = await git(root,["ls-files","-z","--others","--exclude-standard"],60000,true)
  if (!loose.ok) throw Error("Не удалось проверить новые файлы")
  const added = new Set(loose.out.split("\0").filter(Boolean))
  let stubs = stubsInPatch(patch)
  const real = await fs.realpath(root), all = new Set((await filesOf(root)).filter(f => !privateFile(f)))
  const files = [], issues = [], edges = [], tags = new Map(), tagsByFile = new Map(), touched = new Set(changed)
  const skippedFiles = []
  let skipped = 0
  for (const f of [...all].sort()) {
    if (!source.test(f) || (select && !select(f))) continue
    const src = path.join(real,f), st = await fs.lstat(src).catch(() => null)
    if (!st?.isFile() || st.size > sourceLimitMiB * 1048576 || await fs.realpath(src) !== src) {
      skipped++
      if (skippedFiles.length < 30) skippedFiles.push({file:f,bytes:st?.size ?? null,changed:touched.has(f),
        reason:!st?.isFile() ? "нет обычного файла" : st.size > sourceLimitMiB * 1048576 ? oversizeReason : "непрямой путь"})
      continue
    }
    const text = await fs.readFile(src,"utf8"), symbols = []
    for (const [i,line] of text.split("\n").entries()) {
      const n = i+1, name = symbol.exec(line)?.[1], rel = /^\s*(?:import|export|(?:const|let|var)\s+.*?=\s*(?:require|import)\()/.test(line) && imported.exec(line)?.[1]
      if (added.has(f) && touched.has(f) && placeholder(line)) stubs++
      if (name && !/^\s*(?:#|\/\/|\*)/.test(line)) symbols.push([name,n])
      const py = f.endsWith(".py") && /^\s*(?:from|import)\s+([.\w]+)/.exec(line)?.[1]
      if (py) {
        const dots = py.match(/^\.+/)?.[0].length || 0
        const base = path.posix.join(dots ? path.posix.dirname(f) : "", "../".repeat(Math.max(0,dots-1)),py.slice(dots).replaceAll(".","/"))
        const target = [base+".py",base+"/__init__.py"].find(x => all.has(x))
        if (target) edges.push([f,target])
      }
      if (rel) {
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(f),rel))
        const target = [base,...extensions.flatMap(e => [base+"."+e,base+"/index."+e,base.replace(/\.js$/,"."+e)])].find(x => all.has(x))
        if (target) edges.push([f,target])
        else if (touched.has(f)) issues.push({file:f,line:n,kind:"не найден локальный импорт"})
      }
      if (/(?:^|\/)(?:tests?|specs?|__tests__)\/|[._-](?:test|spec)\./i.test(f)) {
        for (const [,id] of line.matchAll(/\[(i\d{1,3}[a-z]?)\]/gi)) {
          tags.set(id.toLowerCase(),f)
          if (!tagsByFile.has(f)) tagsByFile.set(f,new Set())
          tagsByFile.get(f).add(id.toLowerCase())
        }
      }
      if (touched.has(f) && /(?:password|api[_-]?key|secret)\s*[:=]\s*["'][^"']{6,}/i.test(line))
        issues.push({file:f,line:n,kind:"возможный секрет"})
    }
    files.push({file:f,hash:digest(text),symbols})
  }
  const affected = new Set(touched)
  const reverse = new Map()
  for (const [a,b] of edges) {
    if (!reverse.has(b)) reverse.set(b,[])
    reverse.get(b).push(a)
  }
  for (const file of affected) for (const parent of reverse.get(file) || []) affected.add(parent)
  return {files,edges,skipped,skippedFiles,issues,stubs,tagsByFile,tags:Object.fromEntries(tags),affected:[...affected].sort()}
}
export function summary(scan) {
  return {files:scan.files.length,links:scan.edges.length,skipped:scan.skipped,skippedFiles:scan.skippedFiles,
    stubs:scan.stubs,issues:scan.issues.slice(0,30),affected:scan.affected.slice(0,60)}
}
