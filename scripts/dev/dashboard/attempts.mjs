// Один активный ход на слот. Все диспетчеры проекта используют одно хранилище с атомарным mkdir.
import fs from "node:fs"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { writeAtomicSync } from "./store.mjs"

export const digestKey = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
const save = (file, row) => writeAtomicSync(file, JSON.stringify(row), { mode: 0o600 })
const read = file => JSON.parse(fs.readFileSync(file, "utf8"))
const base = (data, key) => path.join(data, "operations", digestKey(key))
const active = dir => path.join(dir, "current")

export function lookup(data, key, id) {
  const file = path.join(base(data,key), digestKey(id) + ".json")
  try { return read(file) } catch (e) { if (e.code !== "ENOENT") throw e }
}

export function pending(data, key) {
  const lock = active(base(data,key))
  if (!fs.existsSync(lock)) return null
  try { return read(path.join(lock, "owner.json")) }
  catch { return { state: "unknown", key } }
}

export function claim(data, { key, wave, model, id = randomUUID(), kind, input }) {
  if (!key || !/^[a-z0-9._:-]{1,128}$/i.test(id)) throw Error("Нет ключа слота или неверный ID операции")
  const dir = base(data,key), lock = active(dir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { fs.mkdirSync(lock, { mode: 0o700 }) }
  catch (e) {
    if (e.code !== "EEXIST") throw e
    throw Error("В слоте есть незакрытая операция. Проверьте процесс и изменения перед продолжением.")
  }
  const file = path.join(dir, digestKey(id) + ".json")
  if (fs.existsSync(file)) {
    fs.rmdirSync(lock)
    throw Error("Операция уже выдавалась. Повтор исключён.")
  }
  const row = { key, wave, model, id, kind, attempt: randomUUID(), at: Date.now(), inputHash: digestKey(input), state: "claimed" }
  save(path.join(lock, "owner.json"), row)
  save(file, row)
  return { data, row, file, lock }
}

export function progress(op, state) {
  const { row, file, lock } = op
  if (read(path.join(lock, "owner.json")).attempt !== row.attempt) throw Error("Сменилась попытка")
  const next = { ...row, state, updated: Date.now() }
  save(file, next)
  op.row = next
  if (["returned","rejected","checked"].includes(state)) {
    // Переименование целого каталога не оставляет окно между снятием владельца и снятием замка.
    const dest = path.join(path.dirname(lock), row.attempt + ".closed")
    fs.renameSync(lock, dest)
    fs.unlinkSync(path.join(dest,"owner.json"))
    fs.rmdirSync(dest)
  }
}

export function checked(data, key, attempt, {retryResults=false,formatRetry,guardRetry}={}) {
  const row = pending(data,key)
  if (!attempt || row?.attempt !== attempt) throw Error("Попытка не совпадает")
  const dir = base(data,key)
  const current = lookup(data,key,row.id) || row
  if (current.state === "capturing" && Date.now()-current.updated < 300000) throw Error("Дождитесь сохранения карантина")
  if (retryResults) {
    if (current.kind!=="results" || current.state!=="unknown" || current.attempt!==attempt) throw Error("Нет оборванной доставки")
    if (guardRetry) {
      const {job,fp,scope}=guardRetry
      if (formatRetry || !job || !fp || !scope || current.id!==digestKey("results",current.wave,[job]))
        throw Error("Нет привязки повтора гарда к доставке")
      current.guardRetry={job,fp,scope}
    }
    if (formatRetry) {
      const {job,card,prior,screen,fp,scope}=formatRetry
      if (!job || !card || !prior || !screen || !fp || !scope || current.id!==digestKey("results",current.wave,[job]))
        throw Error("Нет привязки повтора формата к доставке")
      if (formatRetry.kind && formatRetry.kind!=="patch") throw Error("Неизвестный вид повтора формата")
      current.formatRetry={job,card,prior,screen,fp,scope,...(formatRetry.kind ? {kind:formatRetry.kind} : {})}
    }
    current.retryResults=true
  }
  progress({ row: current, file: path.join(dir,digestKey(row.id)+".json"), lock: active(dir) }, "checked")
}

export function outcome(ev, acted) {
  if (ev.ok) return "returned"
  if (!acted && ev.refusedBeforeStart === true && !ev.cost && ev.usage &&
      ["in","out","cacheRead","cacheWrite"].every(k => ev.usage[k] === 0)) return "rejected"
  return "unknown"
}

export function reserve(op, model) {
  const { row } = op
  if (row.previous || !model || model === row.model || row.state !== "refused") throw Error("Нет основания для резерва")
  const next = { ...row, model, attempt: randomUUID(), previous:row.attempt, primary:row.model, state:"reserved", updated:Date.now() }
  save(op.file,next)
  save(path.join(op.lock,"owner.json"),next)
  op.row = next
}

// Повтор разрешается только адресной сверкой конкретной оборванной доставки.
// Ключ детерминирован, поэтому повторное пробуждение сервера не задвоит выдачу.
export function resultsOperation(data,key,wave,ids) {
  const id=digestKey("results",wave,[...ids].sort())
  const row=lookup(data,key,id)
  return row?.state==="checked" && row.retryResults && row.wave===wave && row.kind==="results" ? digestKey(id,row.attempt) : id
}
