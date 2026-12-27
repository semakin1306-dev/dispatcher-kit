// На свободной машине упаковываем по одному устаревшему снимку.
// Ссылки проверяем по полному журналу, а не только по окну прогонов в памяти.
import fs from "node:fs"
import path from "node:path"
import {createHash} from "node:crypto"
import {createInterface} from "node:readline"
import {execFile} from "node:child_process"
import {promisify} from "node:util"
import {verifyCopy} from "./audit-tree.mjs"
import {writeJsonSync} from "./store.mjs"
import {diskGate} from "../factory.mjs"

const hash=/^[a-f0-9]{64}$/
const exec=promisify(execFile)
const age=72*3600e3
const cold=e=>!!e && !e.repo && (e.status==="closed" || !!e.pausedAt)

export function archivePlan(jobs,epics,now=Date.now()) {
    const groups=new Map(),skip=new Set(),candidates=new Map()
    for (const j of [...jobs].sort((a,b)=>b.queuedAt-a.queuedAt)) {
        const h=j.audit?.content
        if (!hash.test(h)) continue
        const e=epics.find(e=>e.id===j.epic)
        if (!cold(e) || !e.slots?.some(s=>s.slot===j.tree) || !j.reviewWave ||
            !["fail","ok","cancelled"].includes(j.status) || !j.endedAt || now-j.endedAt<age ||
            j.reviewPending || j.resultPending || j.retryAt || j.review?.verdict==="ЗА" ||
            j.flashGate?.status==="green") skip.add(h)
        const source=[j.epic,j.tree,j.reviewWave], key=JSON.stringify(source)
        if (!groups.has(key)) groups.set(key,{last:new Set(),roles:new Set()})
        const {last,roles}=groups.get(key)
        last.add(h)
        if (last.size<=3) skip.add(h)
        if (j.review?.verdict) {
            const role=(j.flashOnly ? "flash" : "final") + (j.review.verdict==="ЗА" ? "-ok" : "-red")
            if (!roles.has(role)) skip.add(h)
            roles.add(role)
        }
        candidates.set(h,{hash:h,source})
    }
    return [...candidates.values()].reverse().filter(c=>!skip.has(c.hash))
}

async function referenced(data,h) {
    for(const dir of ["regression","proofs","proof-returns"]) {
        const root=path.join(data,dir)
        if (!fs.existsSync(root)) continue
        for(const name of await fs.promises.readdir(root))
            if (name.endsWith(".json") && (await fs.promises.readFile(path.join(root,name),"utf8")).includes(h)) return true
    }
    return false
}

export async function archiveOne(data,{hash:h,source},allow) {
    if (!hash.test(h) || !allow() || await referenced(data,h)) return
    const root=path.join(data,"audit"),store=path.join(root,"archives"),trees=path.join(root,"trees")
    const dir=path.join(trees,h), archive=h+".tar.zst", dest=path.join(store,archive)
    if (!fs.existsSync(dir) || fs.existsSync(dest)) return
    const io=fs.promises
    await io.mkdir(store,{recursive:true,mode:0o700})
    for(const p of [root,trees,dir,store]) if (!(await io.lstat(p)).isDirectory()) throw Error("Ссылка в пути снимка")
    if ((await io.stat(store)).mode & 0o077) throw Error("Проверьте права на каталог архивов")
    const old=await io.stat(dir)
    const tmp=await io.mkdtemp(path.join(store,"pack-"))
    const file=path.join(tmp,archive), held=path.join(tmp,h)
    const tar=(base,mode)=>exec("tar",["--zstd","-C",base,mode,file,"--",h],
        {timeout:600000,maxBuffer:1048576,env:{...process.env,TAR_OPTIONS:"",ZSTD_NBTHREADS:"1"}})
    const created=await io.lstat(tmp)
    const same=async(p,st)=>{
        const cur=await io.lstat(p)
        return cur.isDirectory() && cur.dev===st.dev && cur.ino===st.ino
    }
    let moved=false
    try {
        const size=Number((await exec("du",["-sB1","--",dir])).stdout.split(/\s/)[0])
        if (!Number.isSafeInteger(size) || size<=0) throw Error("Не удалось измерить снимок")
        diskGate(data,size)
        const space=await io.statfs(store)
        if (space.bavail*space.bsize<size+1024**3) return
        const index=new Map()
        await verifyCopy({dir,content:h},index)
        if(!allow()) return
        await tar(trees,"-cf")
        await io.chmod(file,0o600)
        const fd=await io.open(file,"r")
        try { await fd.sync() } finally { await fd.close() }
        const net=size-(await io.stat(file)).blocks*512
        if(net<=0) return
        await tar(trees,"-df")
        const digest=createHash("sha256")
        for await(const part of fs.createReadStream(file)) digest.update(part)
        const row={hash:h,source,size,net,files:index.size,sha256:digest.digest("hex"),archive}
        if(await referenced(data,h) || !allow()) return
        const current=await io.lstat(dir)
        if(current.ino!==old.ino || current.dev!==old.dev || current.ctimeMs!==old.ctimeMs) return
        await io.link(file,dest)
        writeJsonSync(path.join(store,h+".json"),row,{exclusive:true,mode:0o600})
        if (!allow() || !await same(tmp,created) || !await same(dir,old)) return
        await io.rename(dir,held)
        moved=true
        try {
            await tar(tmp,"-df")
            if (await referenced(data,h) || !allow()) throw Error("Снимок снова нужен")
            if (!await same(tmp,created) || !await same(held,old)) throw Error("Папка снимка сменилась")
        } catch(e) {
            if (!fs.existsSync(dir) && await same(tmp,created) && await same(held,old)) { await io.rename(held,dir); moved=false }
            throw e
        }
        // Отныне разрешено убрать проверенную копию внутри нашего временного каталога.
        moved=false
        return row
    } finally {
        // При невозможности вернуть исходник оставляем его рядом с проверенным архивом.
        if (!moved && await same(tmp,created)) await io.rm(tmp,{recursive:true,force:true})
    }
}

export async function archiveTick(data,registry,idle) {
    if(process.platform!=="linux" || !idle()) return
    const file=path.join(data,"runs.jsonl")
    if(!fs.existsSync(file) || !fs.existsSync(path.join(data,"audit","trees"))) return
    const stamp=fs.statSync(file,{bigint:true}).mtimeNs
    const jobs=new Map()
    const lines=createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})
    try {
        for await(const line of lines) {
            if(!line.trim()) continue
            const j=JSON.parse(line)
            if(j.id) jobs.set(j.id,{id:j.id,epic:j.epic,tree:j.tree,reviewWave:j.reviewWave,
                queuedAt:j.queuedAt,endedAt:j.endedAt,status:j.status,reviewPending:j.reviewPending,
                resultPending:j.resultPending,retryAt:j.retryAt,flashOnly:j.flashOnly,flashGate:j.flashGate,
                audit:{content:j.audit?.content},review:{verdict:j.review?.verdict}})
        }
    } finally { lines.close() }
    for(const row of archivePlan(jobs.values(),registry())) {
        const allow=()=>idle() && fs.statSync(file,{bigint:true}).mtimeNs===stamp &&
            cold(registry().find(e=>e.id===row.source[0]))
        if(!allow()) return
        if(!fs.existsSync(path.join(data,"audit","trees",row.hash)) || await referenced(data,row.hash)) continue
        return archiveOne(data,row,allow)
    }
}
