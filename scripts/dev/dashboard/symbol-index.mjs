import fs from "node:fs/promises"
import path from "node:path"
import { digest } from "./review-session.mjs"
import { filesOf, privateFile } from "./audit-tree.mjs"
import { writeAtomicSync } from "./store.mjs"

const tokens = s => s.replace(/([a-z])([A-Z])/g,"$1 $2").toLowerCase().match(/[\p{L}\d]{3,}/gu) || []
export async function hints(data,root,query) {
  const terms = new Set(tokens(query)), matches = []
  if (!terms.size) return ""
  const dir = path.join(data,"symbols-v1"), base = await fs.realpath(root)
  await fs.mkdir(dir,{recursive:true,mode:0o700})
  for (const file of await filesOf(root)) {
    if (privateFile(file) || !/\.(?:[cm]?[jt]sx?|py|go|rs|java|php|vue)$/i.test(file) || /[\r\n]/.test(file)) continue
    const src = path.join(base,file), st = await fs.lstat(src).catch(() => null)
    if (!st?.isFile() || st.size > 524288 || await fs.realpath(src) !== src) continue
    const text = await fs.readFile(src,"utf8")
    const cache = path.join(dir,digest(text)+".json")
    let rows
    try { rows = JSON.parse(await fs.readFile(cache,"utf8")) }
    catch {
      rows = []
      for (const [i,line] of text.split("\n").entries()) {
        const name = /^\s*(?:(?:export|default|async|public|private|pub)\s+)*(?:function|class|type|interface|def|func|fn|const|struct|enum)\s+([\w$]+)/.exec(line)?.[1]
        if (name) rows.push([i+1,name])
      }
      writeAtomicSync(cache,JSON.stringify(rows),{mode:0o600})
    }
    const pathScore = tokens(file).filter(x => terms.has(x)).length
    for (const [line,name] of rows) {
      const score = pathScore + tokens(name).filter(x => terms.has(x)).length*3 + (query.includes(name) && name.length >= 4 ? 10 : 0)
      if (score) matches.push({score,ref:file+":"+line+" "+name})
    }
  }
  return matches.sort((a,b) => b.score-a.score || a.ref.localeCompare(b.ref)).slice(0,12).map(m => m.ref).join("\n").slice(0,1600)
}
