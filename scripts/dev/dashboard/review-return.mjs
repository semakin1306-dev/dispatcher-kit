// Квитанция относится к исходникам, волне и плану. Она не является вердиктом
// и не засчитывается как ревью. Повторный запуск сервера её не сбрасывает.
import fs from "node:fs"
import path from "node:path"
import { digestKey, lookup } from "./attempts.mjs"
import { writeAtomicSync } from "./store.mjs"
import { mask } from "../factory.mjs"

// Не выдаём повторный запрос по одному вердикту после каждой правки кода.
const idOf = t => t.replyJob ? digestKey("missing-reply",t.epic,t.key,t.wagon || t.wave,t.replyJob) : digestKey("missing-proof",t.epic,t.key,t.wagon || t.wave,t.fp,t.reviewScope)
const receipt = (dir,t) => path.join(dir,"proof-returns",idOf(t)+".json")

export function returnedProof(dir,t) {
  if (!t.fp || !t.reviewScope) return ""
  try { return JSON.parse(fs.readFileSync(receipt(dir,t),"utf8")).reason }
  catch (e) { if (e.code!=="ENOENT") throw e }
  return ""
}

export async function returnProof(dir,t,gaps,{prepare,current,send}) {
  if (!gaps.length || !t.fp || !t.reviewScope) return ""
  const old = returnedProof(dir,t)
  if (old) return old
  const operationId = idOf(t)
  const prior = lookup(dir,t.key,operationId)
  const text = mask(gaps.join("\n"))
  const reason = t.replyJob ? text : text.slice(0,2400)
  const file = receipt(dir,t)
  fs.mkdirSync(path.dirname(file),{recursive:true})
  if (!prior || prior.state==="rejected") {
    const agent = await prepare()
    if (!await current() || agent.busy || agent.dead) throw Error("Состояние слота изменилось до передачи замечаний")
    send(agent,reason,operationId)
  } else if (!["sent","returned"].includes(prior.state)) {
    throw Error("Проверьте доставку предыдущей задачи автору")
  }
  writeAtomicSync(file,JSON.stringify({reason,at:Date.now()}),{mode:0o600})
  return reason
}
