// Проверяем оба полных снимка. Git читает только изменённые файлы, без
// повторного обхода десятков тысяч совпадающих путей под таймером diff.
import { execFile } from "node:child_process"
import path from "node:path"
import fs from "node:fs/promises"
import os from "node:os"
import { createHash } from "node:crypto"
import { promisify } from "node:util"
import { verifyCopy } from "./audit-tree.mjs"

const exec = promisify(execFile)
const hash = /^[a-f0-9]{64}$/
// Читаем только запись уже проверенного манифеста. В том числе при выдаче
// соседних строк заново сверяем путь, права и хеш именно прочитанных байтов.
async function verifiedBytes(root,files,file,limit=Infinity) {
    if (!files.has(file)) return
    const src=path.join(root,file)
    const [,executable,expected]=JSON.parse(files.get(file))
    const st=await fs.lstat(src)
    if (!st.isFile() || !!(st.mode & 0o111)!==executable || await fs.realpath(src)!==src)
        throw Error("Снимок изменился при сравнении")
    if (st.size>limit) return
    const data=await fs.readFile(src)
    if (createHash("sha256").update(data).digest("hex")!==expected)
        throw Error("Снимок изменился при сравнении")
    return {data,executable}
}

async function materialize(dir,files,changed,dest) {
    await fs.mkdir(dest)
    const root=await fs.realpath(dir)
    for (const file of changed) {
        if (!files.has(file)) continue
        const dst=path.join(dest,file)
        const {data,executable}=await verifiedBytes(root,files,file)
        await fs.mkdir(path.dirname(dst),{recursive:true})
        const out=await fs.open(dst,"wx",executable ? 0o700 : 0o600)
        try { await out.writeFile(data) } finally { await out.close() }
    }
}
// Общий перечень текущей копии живёт ровно одну подготовку ревью. Старые
// копии проверяем независимо, содержимое изменённых файлов сверяем при чтении.
export function comparisonsFor(current,verify=verifyCopy) {
    const snapshot={dir:current.dir,content:current.content}
    let index
    const scan=async()=>{
        const files=new Map()
        await verify(snapshot,files)
        return files
    }
    return (before,options)=>difference(snapshot,before,options,()=>index??=scan(),verify)
}

export function snapshotDelta(current,before,options) {
    return comparisonsFor(current)(before,options)
}

async function difference(current,before,{strict=false,inspect}={},currentIndex,verify) {
    let cwd,created
    try {
        if (!hash.test(before) || !hash.test(current.content) || path.basename(current.dir)!==current.content)
            throw Error("Некорректный адрес снимка")
        if (before===current.content) throw Error("После ревью содержимое не изменилось")
        const dir=path.join(path.dirname(current.dir),before)
        const old=new Map()
        await verify({dir,content:before},old)
        const next=await currentIndex()
        const changed=[...new Set([...old.keys(),...next.keys()])].filter(f=>old.get(f)!==next.get(f))
        cwd=await fs.mkdtemp(path.join(os.tmpdir(),"review-delta-"))
        created=await fs.lstat(cwd)
        await materialize(dir,old,changed,path.join(cwd,"old"))
        await materialize(current.dir,next,changed,path.join(cwd,"new"))
        try {
            // Сравниваем байты снимков без нормализации строк из пользовательских настроек Git.
            await exec("git",["-c","core.autocrlf=false","diff","--no-index","--no-ext-diff","--no-textconv",
                "--no-renames","--no-color","--src-prefix=a/","--dst-prefix=b/","-U4","--","old","new"],
                {cwd,timeout:90000,maxBuffer:2**20,env:{...process.env,LC_ALL:"C"}})
        } catch(e) {
            if (e.killed) throw Error("Истекло время сравнения снимков")
            if (e.code!==1 || e.stderr || !e.stdout) throw Error("Git не построил разницу ("+(e.code || "ошибка")+")")
            if (e.stdout.includes("\ufffd") || /^(Binary files |GIT binary patch)/m.test(e.stdout))
                throw Error("В разнице есть двоичные данные или неверная кодировка")
            const patch=e.stdout.replace(/^(diff --git |--- |\+\+\+ ).*$/gm,line=>
                line.replace(/^(diff --git |--- |\+\+\+ )([ab])\/(?:old|new)\//,"$1$2/")
                    .replace(/^(diff --git .* )b\/(?:old|new)\//,"$1b/"))
            if (inspect) {
                const root=await fs.realpath(current.dir)
                await inspect(patch,async(file,limit)=>(await verifiedBytes(root,next,file,limit))?.data)
            }
            return patch
        }
        throw Error("Git не обнаружил изменений")
    } catch(e) {
        if (!strict) return null
        throw Error(e.code ? "Ошибка чтения снимка ("+e.code+")" : e.message)
    } finally {
        if (created) {
            const now=await fs.lstat(cwd)
            if (now.isDirectory() && now.dev===created.dev && now.ino===created.ino)
                await fs.rm(cwd,{recursive:true,force:true})
        }
    }
}
