import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {gitSlot} from "./git.mjs"
import {writeAtomic} from "./store.mjs"
import {guardedPath,privateFile} from "./audit-tree.mjs"
import {factory} from "../factory.mjs"

const exec=promisify(execFile)
const oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const ensure=(ok,message="Нет доказательства независимого слияния")=>{ if (!ok) throw Error(message) }

// Не наследуем перенаправление Git на индекс, рабочую папку или объекты родителя.
// Временная копия не получает удалённые репозитории и обработчики исходного проекта.
async function run(cwd,...args) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))
  // Git for Windows понимает /dev/null, но отклоняет системный путь устройства из os.devNull.
  Object.assign(env,{GIT_OPTIONAL_LOCKS:"0",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",
    GIT_NO_REPLACE_OBJECTS:"1",GIT_TERMINAL_PROMPT:"0",GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",
    GIT_AUTHOR_NAME:"Диспетчерская",GIT_COMMITTER_NAME:"Диспетчерская",
    GIT_AUTHOR_EMAIL:"candidate@localhost",GIT_COMMITTER_EMAIL:"candidate@localhost"})
  const release=await gitSlot()
  try {
    const {stdout}=await exec("git",["-c","core.fsmonitor=false","-c","core.hooksPath=/dev/null",...args],
      {cwd,env,timeout:60000,windowsHide:true,maxBuffer:32*1024*1024})
    ensure(!stdout.includes("\ufffd"))
    return stdout.trimEnd()
  } finally { release() }
}

async function clean(dir,source=false) {
  // При проверке исходного слота учитываем только его правило CRLF. Во временной копии остаётся чистая конфигурация.
  const options=[]
  if (source) {
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))
    const {stdout}=await exec("git",["config","--default","false","--get","core.autocrlf"],{cwd:dir,env,timeout:5000,windowsHide:true})
    const mode=stdout.trim().toLowerCase()
    ensure(/^(true|false|input|yes|no|on|off|0|1)$/.test(mode),"Неизвестный режим core.autocrlf")
    options.push("-c","core.autocrlf="+mode)
  }
  ensure(!await run(dir,...options,"status","--porcelain","-z","--untracked-files=all","--ignore-submodules=none"),
    "Во время проверки изменились файлы")
}
async function refs(dir,pin) {
  const [branch,source,base,meta]=await Promise.all([
    run(dir,"branch","--show-current"),run(dir,"rev-parse","--verify","HEAD^{commit}"),
    run(dir,"rev-parse","--verify","refs/heads/staging^{commit}"),run(dir,"rev-parse","--absolute-git-dir")
  ])
  const pending=new Set(["index.lock","MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-apply","rebase-merge","sequencer","BISECT_LOG"])
  ensure(!(await fs.readdir(meta)).some(name=>pending.has(name)),"В слоте ещё идёт операция Git")
  ensure(oid.test(source) && oid.test(base) && source.length===base.length && branch && !["HEAD","staging","main"].includes(branch))
  ensure(!pin || source===pin.source && base===pin.base && (pin.branch===undefined || branch===pin.branch),
    "Сменилась ветка, исходный коммит или staging")
  return {branch,source,base}
}

const patch=(cwd,a,b)=>run(cwd,"diff","--no-ext-diff","--no-textconv","--ignore-submodules=none","--raw","--no-abbrev","--no-renames","-z",a,b,"--")
const safePath=f=>!!f && !/[\r\n\\]/.test(f) && !f.split("/").some(p=>!p || p==="." || p===".." || p.toLowerCase()===".git")
function changes(raw) {
  const paths=new Set(), rows=raw.split("\0")
  ensure(rows.pop()==="" && rows.length>0 && rows.length%2===0)
  for (let i=0;i<rows.length;i+=2) {
    const f=rows[i+1]
    ensure(/^:(?:000000|100644|100755) (?:000000|100644|100755) [a-f0-9]+ [a-f0-9]+ [AMD]$/.test(rows[i]))
    ensure(safePath(f) && !guardedPath(f) && !/(^|\/)\.git(?:modules|attributes)$/i.test(f))
    paths.add(f)
  }
  return paths
}

// Обычный коммит или ручное слияние в staging требуют проверки совместного
// дерева. История с более чем двумя родителями здесь не поддерживается.
async function incoming(dir,jobs,common,base) {
  const approved=new Set(jobs.filter(j=>j.task==="merge" && j.auto && j.status==="ok" &&
    j.code===0 && !j.dry && !j.force && !j.cancelled).flatMap(j=>Object.values(j.mergeSha||{})))
  const lines=await run(dir,"rev-list","--first-parent","--parents",common+".."+base)
  let parent=base,requiresChecks=false
  for (const line of lines.split("\n")) {
    const [sha,first,second,extra]=line.split(" ")
    ensure(sha===parent && oid.test(first) && !extra)
    if (second) ensure(oid.test(second))
    if (!second || !approved.has(sha)) requiresChecks=true
    parent=first
  }
  ensure(parent===common)
  return requiresChecks
}

async function sameDirectory(dir,created) {
  const st=await fs.lstat(dir)
  ensure(st.isDirectory() && st.dev===created.dev && st.ino===created.ino,"Подменён каталог кандидата")
}

// Git читает исходные объекты через alternates. Все новые деревья, коммиты,
// ссылки, индекс и рабочие файлы создаются только в этой временной папке.
async function isolated(dir,source,action) {
  const gitRoot=await fs.realpath(await run(dir,"rev-parse","--path-format=absolute","--git-common-dir"))
  const objects=await fs.realpath(await run(dir,"rev-parse","--path-format=absolute","--git-path","objects"))
  ensure(objects===path.join(gitRoot,"objects") && !/[\r\n]/.test(objects))
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),"merge-candidate-"))
  const created=await fs.lstat(cwd)
  try {
    await run(cwd,"init","-q","--template=","--object-format="+(source.length===40?"sha1":"sha256"))
    const gitDir=path.join(cwd,".git"),meta=await fs.lstat(gitDir)
    await writeAtomic(path.join(gitDir,"objects","info","alternates"),objects.split(path.sep).join("/")+"\n",{mode:0o600})
    const verifyDirectory=async()=>{
      await sameDirectory(cwd,created)
      await sameDirectory(gitDir,meta)
    }
    return await action(cwd,verifyDirectory,objects)
  } finally {
    await sameDirectory(cwd,created)
    await fs.rm(cwd,{recursive:true,force:true,maxRetries:3})
  }
}

async function materialize(cwd,candidate,hideInSandbox) {
  const {base,source,tree}=candidate
  const omitted=[],hidden=[]
  const files=(await run(cwd,"ls-tree","-r","-z",tree)).split("\0")
  ensure(files.pop()==="" && files.length)
  for (const row of files) {
    const i=row.indexOf("\t"),f=row.slice(i+1)
    ensure(i>0 && /^100(?:644|755) blob [a-f0-9]+$/.test(row.slice(0,i)) && safePath(f),"В кандидате есть ссылка или подмодуль")
    if (privateFile(f) && !hideInSandbox) omitted.push(f)
    else if (guardedPath(f)) hidden.push(f)
  }
  const head=await run(cwd,"commit-tree",tree,"-p",base,"-p",source,"-m","Проверка совместимости со staging")
  ensure(oid.test(head))
  await run(cwd,"update-ref","refs/heads/staging",base)
  await run(cwd,"update-ref","--no-deref","HEAD",head)
  await run(cwd,"read-tree",tree)
  for (let i=0;i<omitted.length;i+=32) await run(cwd,"update-index","--skip-worktree","--",...omitted.slice(i,i+32))
  await run(cwd,"checkout-index","--all","--index")
  const verify=async()=>{
    for (const f of omitted) {
      try { await fs.lstat(path.join(cwd,f)) }
      catch (e) { if (e.code==="ENOENT") continue; throw e }
      throw Error("В кандидате появился исключённый файл")
    }
    await clean(cwd)
    ensure(await run(cwd,"rev-parse","HEAD")===head && await run(cwd,"rev-parse","HEAD^{tree}")===tree &&
      await run(cwd,"rev-parse","refs/heads/staging")===base,"Сменился проверяемый кандидат")
  }
  return {verify,hidden:Object.freeze(hidden)}
}

async function inspect(dir,jobs,pin,check,hideInSandbox=false) {
  ensure(await fs.realpath(dir)===await fs.realpath(await run(dir,"rev-parse","--show-toplevel")),"Нужен корень слота")
  const start=await refs(dir,pin)
  const {source,base}=start
  await clean(dir,true)
  const common=await run(dir,"merge-base","--all",base,source)
  ensure(oid.test(common) && common!==base && common!==source && (pin?.common===undefined || pin.common===common))
  const requiresChecks=await incoming(dir,jobs,common,base)
  ensure(pin?.requiresChecks===undefined || pin.requiresChecks===requiresChecks,"Изменились условия проверки совместимости")
  const [own,peers]=await Promise.all([patch(dir,common,source),patch(dir,common,base)])
  const mine=changes(own), others=changes(peers)
  const overlap=[...mine].some(f=>others.has(f))
  return isolated(dir,source,async (cwd,verifyDirectory,objects)=>{
    const tree=await run(cwd,"merge-tree","--write-tree",base,source)
    ensure(oid.test(tree) && (pin?.tree===undefined || pin.tree===tree),"Дерево кандидата изменилось")
    if (!overlap) {
      ensure(own===await patch(cwd,base,tree) && peers===await patch(cwd,source,tree),
        "Правки изменились при пробном слиянии")
    }
    const candidate=Object.freeze({...start,common,tree,requiresChecks})
    if (check) {
      ensure(!overlap,"Правки ветки пересекаются со staging")
      const {verify,hidden}=await materialize(cwd,candidate,hideInSandbox)
      await verify()
      await refs(dir,start)
      ensure(await check(Object.freeze({...candidate,cwd,objects,hidden}))===true,"Проверки кандидата не прошли")
      await verifyDirectory()
      await verify()
    }
    await clean(dir,true)
    await refs(dir,start)
    return overlap ? {kind:"overlap"} : {kind:"independent",candidate}
  })
}

export async function classifyMerge(dir,jobs=[],pin=null) {
  try { return (await inspect(dir,jobs,pin)).kind } catch { return "unknown" }
}
export async function mergeCandidate(dir,jobs=[],pin=null) {
  try { return (await inspect(dir,jobs,pin)).candidate ?? null } catch { return null }
}
export async function independentMerge(dir,jobs,pin=null) {
  return (await mergeCandidate(dir,jobs,pin))?.requiresChecks===false
}
export async function withMergeCandidate(dir,jobs,pin,check,{hidden=false}={}) {
  ensure(pin && oid.test(pin.source) && oid.test(pin.base) && typeof check==="function","Нет закреплённой пары коммитов и проверки")
  ensure(!hidden || factory("sandbox"),"Закрытые файлы требуют изоляции")
  return (await inspect(dir,jobs,pin,check,hidden)).candidate
}
