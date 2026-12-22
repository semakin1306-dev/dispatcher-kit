import {git} from "./git.mjs"
import {guardedPath} from "./audit-tree.mjs"

// Ветка может сохранить свою проверенную базу, если staging вырос только
// автоматическими вливами и результат слияния в точности добавляет её патч.
export async function independentMerge(dir,jobs,pin=null) {
  const run=async (...args)=>{
    const x=await git(dir,args,30000,true)
    if (!x.ok) throw Error("Нет доказательства независимого слияния")
    return x.out.trimEnd()
  }
  try {
    const source=await run("rev-parse","HEAD"), stage=await run("rev-parse","staging")
    if (pin && (source!==pin.source || stage!==pin.base)) return false
    const base=await run("merge-base","--all",stage,source)
    if (!/^[a-f0-9]{40,64}$/.test(base) || base===stage || base===source) return false
    const approved=new Set(jobs.filter(j=>j.task==="merge" && j.auto && j.status==="ok" &&
      j.code===0 && !j.dry && !j.force && !j.cancelled).flatMap(j=>Object.values(j.mergeSha||{})))
    const incoming=(await run("rev-list","--first-parent",base+".."+stage)).split("\n")
    if (!incoming.every(id=>approved.has(id)) || await run("rev-parse",incoming.at(-1)+"^1")!==base) return false
    const names=async sha=>(await run("diff","--no-renames","--name-only","-z",base,sha,"--")).split("\0").filter(Boolean)
    const own=new Set(await names(source)), peers=await names(stage)
    if (!own.size || !peers.length || peers.some(f=>own.has(f) || guardedPath(f))) return false
    const tree=await run("merge-tree","--write-tree",stage,source)
    if (!/^[a-f0-9]{40,64}$/.test(tree)) return false
    const patch=(a,b)=>run("diff","--no-ext-diff","--raw","--no-abbrev","--no-renames","-z",a,b,"--")
    return (await patch(base,source))===(await patch(stage,tree)) &&
      (await patch(base,stage))===(await patch(source,tree))
  } catch { return false }
}
