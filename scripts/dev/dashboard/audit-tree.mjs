import { readScope } from "./plan-scope.mjs"
import { diskGate, factory } from "../factory.mjs"
import { writeAtomic, publishOnce } from "./store.mjs"
import { PROJECT } from "../slots.mjs"
// Материализуем ровно доступные git файлы рабочего дерева. Индекс и ветку исходной копии не меняем.
import fs from "node:fs/promises"
import { Worker, isMainThread } from "node:worker_threads"
import path from "node:path"
import { createHash } from "node:crypto"
import { git } from "./git.mjs"
import { matchAny } from "./tasks.mjs"
import { digest } from "./review-session.mjs"

const sensitive = /(^|\/)(?:\.env(?:\..*)?|id_(?:rsa|ed25519)|credentials\.json|auth\.json|[^/]+\.(?:p12|pfx|pem|p8|key))$/i
export const privateFile = name => matchAny(name,PROJECT.deny.read || []) ||
  (sensitive.test(name) && !/\.env\.(example|sample|template)$/i.test(name))
async function names(root,args) {
  // При перегрузке диска повторяем только чтение списка. Ответ модели остаётся
  // в текущем вызове, все сверки снимка по-прежнему обязательны.
  let r = await git(root,args,60000,true)
  if (!r.ok && r.hung) r = await git(root,args,90000,true)
  if (!r.ok || r.out.includes("\ufffd")) {
    const why=r.hung ? "дважды истекло время ожидания Git" : r.ok ? "некорректное имя файла" : "ошибка Git"
    throw Error("Не удалось получить полный список файлов для аудита ("+args[0]+", "+why+")")
  }
  return r.out.split("\0").filter(Boolean)
}
export const filesOf = root => names(root,["ls-files","-z","--cached","--others","--exclude-standard"])
export async function changedFiles(root,base) {
  const changed = await names(root,["diff","--no-renames","--name-only","-z",base,"--"])
  const loose = await names(root,["ls-files","--others","--exclude-standard","-z"])
  return [...new Set([...changed,...loose])].sort()
}

export function scopeCheck(plan,wave,files,deny = []) {
  const allowed = readScope(plan,wave)?.allowed
  const bad = files.filter(f => (allowed && !matchAny(f,allowed)) || matchAny(f,deny))
  if (bad.length) throw Error("За границами волны: " + bad.slice(0,12).join(", "))
}

async function listCopy(root,dir="") {
  const result = []
  for (const e of await fs.readdir(path.join(root,dir),{withFileTypes:true})) {
    const n = dir ? dir+"/"+e.name : e.name
    if (e.isDirectory()) result.push(...await listCopy(root,n))
    else result.push(n)
  }
  return result
}

async function manifest(root,files,dest,scopes = [],index) {
  const sum = createHash("sha256")
  const real = await fs.realpath(root)
  for (const f of [...new Set(files)].sort()) {
    if (!f || path.isAbsolute(f) || f.split("/").some(x => !x || x === ".." || x === ".git")) throw Error("Недопустимый путь снимка")
    const src = path.join(real,f)
    let st
    try { st = await fs.lstat(src) } catch (e) { if (e.code === "ENOENT") continue; throw e }
    if (!st.isFile() || await fs.realpath(src) !== src) throw Error("Для снимка нужен обычный файл без ссылок: "+f)
    const hash = createHash("sha256")
    const target = dest && path.join(dest,f)
    if (target) await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700})
    const stream = await fs.open(src,"r")
    try {
      const out = target && await fs.open(target,"wx",st.mode & 0o111 ? 0o500 : 0o400)
      try {
        for await (const chunk of stream.createReadStream({autoClose:false})) {
          hash.update(chunk)
          if (out) await out.writeFile(chunk)
        }
      } finally { await out?.close() }
    } finally { await stream.close() }
    const line = JSON.stringify([f,!!(st.mode & 0o111),hash.digest("hex")])
    index?.set(f,line)
    sum.update(line)
    for (const scope of scopes) if (!matchAny(f,scope.exclude)) scope.sum.update(line)
  }
  return sum.digest("hex")
}

export async function liveId(root) {
  return manifest(root,(await filesOf(root)).filter(f => !privateFile(f)))
}
// На папку идёт один обход. Заявки после начала чтения ждут СЛЕДУЮЩИЙ
// обход, даже если предыдущий ещё не закончен. Готовые хеши не кешируем.
const pendingProof = new Map()
async function scanPending(root,queue) {
  while (queue.length) {
    const batch=queue.splice(0)
    try {
      const byPattern=new Map()
      for (const {entries} of batch) for (const {exclude} of entries)
        if (!byPattern.has(JSON.stringify(exclude))) byPattern.set(JSON.stringify(exclude),byPattern.size)
      const exclusions=Array.from(byPattern.keys(),key=>JSON.parse(key))
      const files=(await filesOf(root)).filter(f=>!privateFile(f))
      const {content,hashes}=await new Promise((resolve,reject)=>{
        const worker=new Worker(new URL("./proof-worker.mjs",import.meta.url),{
          workerData:{proofScan:true,root,files,exclusions},
          // Node 24 добавляет в аргументы тестового процесса флаги, недопустимые в Worker.
          execArgv:[]
        })
        worker.once("error",reject)
        worker.once("message",resolve)
        worker.once("exit",code=>reject(Error("Нет результата проверки снимка, код "+code)))
      })
      for (const {entries,resolve} of batch) {
        const inputs=Object.fromEntries(entries.map(({rule,exclude})=>[rule,hashes[byPattern.get(JSON.stringify(exclude))]]))
        resolve({content,inputs})
      }
    } catch (e) { for (const item of batch) item.reject(e) }
  }
  pendingProof.delete(root)
}
export async function proofSnapshot(root,entries) {
  if (process.platform==="win32") {
    const scopes = [...new Map(entries.map(({rule,exclude}) => [rule,{rule,exclude,sum:createHash("sha256")}])).values()]
    const content = await manifest(root,(await filesOf(root)).filter(f => !privateFile(f)),undefined,scopes)
    return {content,inputs:Object.fromEntries(scopes.map(({rule,sum}) => [rule,sum.digest("hex")]))}
  }
  return new Promise((resolve,reject)=>{
    const item={entries:structuredClone(entries),resolve,reject}
    const queue=pendingProof.get(root)
    if (queue) queue.push(item)
    else {
      const next=[item]
      pendingProof.set(root,next)
      setImmediate(()=>scanPending(root,next))
    }
  })
}
export async function verifyCopy(snapshot,index) {
  const current = await manifest(snapshot.dir,await listCopy(snapshot.dir),undefined,[],index)
  if (current !== snapshot.content) throw Error("Снимок изменён во время проверки")
}
export async function freezeTree(data,root,scope,base) {
  const store = path.join(data,"audit","trees")
  await fs.mkdir(store,{recursive:true,mode:0o700})
  // Не отдаём системному поиску полные копии каждого дерева. Маркер
  // снаружи снимков не участвует в их проверке и не изменяет проект.
  if (process.platform==="linux") {
    await publishOnce(path.join(data,"audit",".trackerignore"),"")
      .catch(e=>console.error("Маркер каталога аудита:",e.message))
  }
  const content = await liveId(root)
  const dir = path.join(store,content)
  const snapshot = {dir,content,id:digest(JSON.stringify([scope,base,content]))}
  const exists = await fs.lstat(dir).catch(e => { if (e.code !== "ENOENT") throw e })
  if (!exists) {
    const tmp = await fs.mkdtemp(path.join(store,"tree-"))
    const created = await fs.lstat(tmp)
    let published = false
    try {
      const files = (await filesOf(root)).filter(f => !privateFile(f))
      if (factory("disk")) {
        let need = 0
        for (const f of files) need += (await fs.lstat(path.join(root,f)).catch(() => null))?.size || 0
        diskGate(data,need)
      }
      if (await manifest(root,files,tmp) !== content) throw Error("Во время создания снимка код изменился")
      try { await fs.rename(tmp,dir); published = true }
      catch (e) { if (!["EEXIST","ENOTEMPTY"].includes(e.code)) throw e }
    } finally {
      if (!published) {
        const now = await fs.lstat(tmp)
        if (now.isDirectory() && now.dev === created.dev && now.ino === created.ino)
          await fs.rm(tmp,{recursive:true,force:true})
      }
    }
  } else if (!exists.isDirectory()) throw Error("Недопустимый каталог снимка")
  await verifyCopy(snapshot)
  if (await liveId(root) !== content) throw Error("Во время создания снимка код изменился")
  return snapshot
}

// Копия незакоммиченных изменений слота. Манифест содержит также удалённые пути.
export async function quarantine(data,root,attempt) {
  const parent = path.join(data,"quarantine")
  await fs.mkdir(parent,{recursive:true,mode:0o700})
  const dir = await fs.mkdtemp(path.join(parent,digest(attempt)+"-"))
  const head = await git(root,["rev-parse","HEAD"])
  if (!head.ok) throw Error("Нет базы карантина")
  const files = await changedFiles(root,head.out)
  const visible = files.filter(f => !privateFile(f))
  const copy = path.join(dir,"files")
  await fs.mkdir(copy,{mode:0o700})
  const content = await manifest(root,visible,copy)
  await verifyCopy({dir:copy,content})
  const row = {attempt,base:head.out,content,files:visible,excluded:files.length-visible.length}
  if (await manifest(root,visible) !== content || JSON.stringify(files) !== JSON.stringify(await changedFiles(root,head.out)))
    throw Error("Слот изменился во время карантина")
  await writeAtomic(path.join(dir,"manifest.json"),JSON.stringify(row),{mode:0o400})
  return path.basename(dir)
}

// Учитываем также исключённые Git секреты. Вне слота сохраняется только отпечаток.
export const guardedPath = f => privateFile(f) || matchAny(f,PROJECT.protected || [])
export async function protectedPaths(root) {
  const paths = [".env*","*.key","*.p12","*.pfx","*.pem","*.p8","id_rsa","id_ed25519","auth.json","credentials.json",
    ...[...(PROJECT.deny.read || []),...(PROJECT.protected || [])].map(x => x.replace(/^\//,""))]
  const patterns = paths.flatMap(x => [":(icase,glob)"+x,...(x.includes("/") ? [] : [":(icase,glob)**/"+x])])
  const ignored = await names(root,["ls-files","-z","--others","--ignored","--exclude-standard","--",...patterns])
  return [...new Set([...(await filesOf(root)),...ignored].filter(guardedPath))].sort()
}
export async function protect(data,root,init=false) {
  const branch = await git(root,["symbolic-ref","--short","HEAD"])
  if (!branch.ok) throw Error("Нет ветки для контроля защищённых файлов")
  const dir = path.join(data,"seals")
  const file = path.join(dir,digest(JSON.stringify([await fs.realpath(root),branch.out])))
  const files = await protectedPaths(root)
  const value = await manifest(root,files)
  if (init) {
    await fs.mkdir(dir,{recursive:true,mode:0o700})
    await publishOnce(file,value)
  }
  const saved = await fs.readFile(file,"utf8").catch(e => {
    if (e.code === "ENOENT") throw Error("Нет исходного отпечатка защищённых файлов. Сначала проверьте слот и запустите --seal")
    throw e
  })
  if (saved !== value) throw Error("Изменились защищённые файлы слота. Проверьте и восстановите их до продолжения")
  return files
}

// Сравнение двух полных манифестов учитывает новые файлы, удаления и смену режима.
// Вызывается в рабочем потоке, не блокирует пульт.
export async function verifiedChanges(previous,root,current) {
  const before=new Map(), after=new Map()
  // В рабочем потоке читаем блоками без асинхронного вызова на каждый файл.
  // В главном потоке и на Windows сохраняем прежний способ проверки.
  const scan = !isMainThread && process.platform!=="win32" ? (await import("./proof-worker.mjs")).scan : null
  const inspect=(root,files,index)=>scan ? scan({root,files,exclusions:[]},index).content :
    manifest(root,files,undefined,[],index)
  const [a,b]=await Promise.all([
    inspect(previous.dir,await listCopy(previous.dir),before),
    inspect(root,(await filesOf(root)).filter(f=>!privateFile(f)),after),
  ])
  if (a!==previous.content || b!==current) throw Error("Снимок регресса изменился")
  return [...new Set([...before.keys(),...after.keys()])].filter(f=>before.get(f)!==after.get(f)).map(file=>({
    file, added:!before.has(file), removed:!after.has(file),
    beforeHash:before.has(file) ? JSON.parse(before.get(file))[2] : null,
    afterHash:after.has(file) ? JSON.parse(after.get(file))[2] : null,
    executable:[before.get(file),after.get(file)].some(line=>line && JSON.parse(line)[1]),
  }))
}
