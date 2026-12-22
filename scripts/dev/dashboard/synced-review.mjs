// Разрешаем перенос только вердикта по той же правке. Проверки плана и регресс
// считаются отдельно на объединённом дереве. Ворота повторяют расчёт без кеша.
import path from "node:path"
import {git} from "./git.mjs"
import {reviewScope,belongsToWave} from "./review-scope.mjs"
import {guardedPath,liveId,verifiedChanges} from "./audit-tree.mjs"

const cache = new Map()
export async function syncedReview({data,t,file,review:r,jobs,preview=false}) {
  const a=r?.audit
  if (!file || !a?.complete || !a.strict || !belongsToWave(r,t) || !r.reviewScope ||
      r.status!=="ok" || r.review?.verdict!=="ЗА" || r.cancelled || r.force || r.dry ||
      !r.fpStart || r.fpStart!==r.fpEnd || !/^[a-f0-9]{64}$/.test(a.content) ||
      !/^[a-f0-9]{40,64}$/.test(a.base) || t.readOnly || t.planError || t.verdict?.merged) return null
  const run=async (...args)=>{
    const x=await git(t.path,args,30000,true)
    if (!x.ok) throw Error("Не удалось проверить синхронизацию")
    return x.out.trimEnd()
  }
  try {
    const [head,first,base,extra]=(await run("rev-list","--parents","-1","HEAD")).split(" ")
    if (!base || extra || base===a.base || await run("merge-base","staging",head)!==base ||
        await reviewScope(t,file,a.base)!==r.reviewScope) return null
    if (await run("status","--porcelain","-z","--untracked-files=all")) return null
    const landed=new Set(jobs.filter(j=>j.task==="merge" && j.status==="ok" && j.code===0 &&
      !j.dry && !j.force && !j.cancelled && j.auto).flatMap(j=>Object.values(j.mergeSha||{})))
    const incoming=(await run("rev-list","--first-parent",a.base+".."+base)).split("\n")
    if (!incoming.every(id=>landed.has(id))) return null
    // Следующий сосед может приехать в staging, пока идут проверки.
    // Разворачиваем лишь последовательные синхронизации, без правок между ними.
    let own=first
    for (let n=0;n<incoming.length;n++) {
      const common=await run("merge-base",own,base)
      if (common===a.base) break
      const [,parent,peer,other]=(await run("rev-list","--parents","-1",own)).split(" ")
      if (!peer || other || peer!==common || !incoming.includes(peer)) return null
      own=parent
    }
    if (await run("merge-base",own,base)!==a.base) return null
    const key=JSON.stringify([t.key,head,r.id,a.content,t.fp,t.reviewDocs])
    if (preview && cache.has(key)) return cache.get(key)
    const raw=(from,to)=>run("diff","--no-ext-diff","--no-renames","--raw","--no-abbrev","-z",from,to,"--")
    const patch=await raw(a.base,own)
    if (!patch || patch!==await raw(base,head)) return null
    const upstream=await raw(a.base,base)
    if (!upstream || upstream!==await raw(own,head)) return null
    const rows=upstream.split("\0"), paths=new Map()
    for (let i=0;i<rows.length-1;i+=2) {
      const match=/^:(000000|100644) 100644 ([a-f0-9]+) ([a-f0-9]+) ([AM])$/.exec(rows[i])
      const f=rows[i+1]
      if (!match || !f || guardedPath(f) || f.split("/").some(s=>!s || s===".." || s===".git")) return null
      paths.set(f,match)
    }
    const previous={content:a.content,dir:path.join(data,"audit","trees",a.content)}
    const content=await liveId(t.path)
    const changes=await verifiedChanges(previous,t.path,content)
    if (!changes.length || changes.length!==paths.size) return null
    for (const x of changes) {
      const m=paths.get(x.file)
      if (!m || x.removed || x.executable || x.added!==(m[4]==="A")) return null
      const blob=dir=>run("hash-object","--no-filters","--",path.join(dir,x.file))
      if (await blob(t.path)!==m[3] || (!x.added && await blob(previous.dir)!==m[2])) return null
    }
    if (await run("rev-parse","HEAD")!==head || await reviewScope(t,file,a.base)!==r.reviewScope) return null
    const proof={head,base,content,review:r.id,original:a.content,originalBase:a.base,originalScope:r.reviewScope}
    if (cache.size>=24) cache.delete(cache.keys().next().value)
    cache.set(key,proof)
    return proof
  } catch { return null }
}
