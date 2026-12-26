import { snapshotDelta } from "./audit-delta.mjs"
import { writeAtomicSync } from "./store.mjs"
import fs from "node:fs"
import path from "node:path"
import { PROJECT } from "../slots.mjs"
import { slotPolicy } from "../areas.mjs"
import { factory, mask, scrub } from "../factory.mjs"
import { prompt } from "../prompts.mjs"
import { runtime } from "../runtimes/index.mjs"
import { lookup, pending } from "./attempts.mjs"
import { freezeTree, liveId, changedFiles, privateFile, protect } from "./audit-tree.mjs"
import { codeFp } from "./fingerprint.mjs"
import { git } from "./git.mjs"
import { readScope, expandScope } from "./plan-scope.mjs"
import { reviewScope } from "./review-scope.mjs"
import { reviewDocs, sameDocs } from "./review-docs.mjs"
import { exceptionId } from "./orch-exception.mjs"
import { preparePatch } from "./orch-patch.mjs"
import { callEngineer } from "./orch-call.mjs"
import { sandboxStatus } from "./sandbox.mjs"
import { late } from "./late.mjs"

const {planFileOf,wagonPlanFile}=late("stations.mjs",["planFileOf","wagonPlanFile"])
// В реестре корень рабочей копии может быть ссылкой. Разрешаем только этот
// корень, а каталоги внутри него и сам файл плана проверяем без перехода по ссылкам.
export function canonicalPlan(file) {
    if (!file) return null
    const root=path.resolve(path.dirname(file),"../../..")
    const expected=path.join(fs.realpathSync(root),".claude","plans","waves",path.basename(file))
    if (fs.realpathSync(file)!==expected || !fs.lstatSync(expected).isFile()) throw Error("Нет обычного файла плана")
    return expected
}
const planOf=t=>canonicalPlan(t.train ? wagonPlanFile(t,t.wagon) : planFileOf(t))
const readPlan=file=>{
    if (!file || fs.realpathSync(file)!==file || !fs.lstatSync(file).isFile()) throw Error("Нет обычного файла плана")
    return fs.readFileSync(file,"utf8")
}

function context(t,jobs) {
    const wave=(t.wagon || t.wave || "").toUpperCase()
    const history=jobs.filter(j=>j.tree===t.key && (j.reviewWave || j.factoryWave || "").toUpperCase()===wave)
    const reviews=history.filter(j=>j.review?.verdict).map(j=>({id:j.id,fp:j.fpEnd,verdict:j.review.verdict,text:j.review.text,reply:j.reviewReply}))
    const results=history.filter(j=>j.task!=="review" && j.fpEnd===t.fp).slice(-40)
        .map(({task,input,status,summary,id,infra,envFail})=>({task,input,status,summary,id,infra,envFail}))
    return {slot:t.key,wave,branch:t.branch,reviews,results}
}

// Доступ на чтение к соседям того же эпика. Слот в процессе записи может не дать стабильного снимка.
async function bundle(data,cwd,t,snapshot,trees,jobs,details) {
    const slots=[],readTrees=[]
    for (const other of [t,...trees.filter(s=>s.key!==t.key && s.kind==="slot" && s.epic===t.epic && s.exists && !s.archived)]) {
        const row=context(other,jobs)
        try {
            const file=planOf(other)
            if (file) row.plan=readPlan(file)
            const snap=other===t ? snapshot : await freezeTree(data,other.path,other.key,other.branch)
            row.dir="slot-"+readTrees.length
            fs.mkdirSync(path.join(cwd,row.dir))
            readTrees.push(snap.dir)
        } catch (e) {
            if (other===t) throw e
            row.unavailable=true
        }
        slots.push(row)
    }
    writeAtomicSync(path.join(cwd,"case.json"),JSON.stringify(scrub({...details,slots}),null,2),{mode:0o400})
    return readTrees
}

export async function repair({data,t,key,model,issue,checks,trees,jobs,budget,current,answers=[],run=callEngineer}) {
    const wave=(t.wagon || t.wave || "").toUpperCase()
    if (!factory("sandbox") || !factory("proof") || !sandboxStatus().installed || !runtime("codex").caps.persistentProcess)
        throw Error("Разбор требует sandbox, proof и Codex App Server")
    if (pending(data,t.key)) throw Error("Не завершён предыдущий ход слота")
    const planFile=planOf(t), plan=readPlan(planFile)
    if (!readScope(plan,wave)) throw Error("В плане нет dispatcher-scope")
    const area=t.train ? t.trainArea : t.area
    const expanded=expandScope(plan,wave,PROJECT,area)
    const policy=slotPolicy({...t,area})
    const deny=[...policy.deny.edit,...policy.editDeny,...policy.deny.read,...PROJECT.protected]
    const before=await reviewScope(t,planFile)
    const base=await git(t.path,["merge-base","staging","HEAD"])
    if (!base.ok || !base.out) throw Error("Нет базы сравнения")
    const source=issue.jobs[0]
    // У частичного ответа есть новый снимок с журналом исправлений. Его целиком,
    // включая документы, должна подтверждать проверка после ответа автора.
    const updated=issue.kind==="unresolved" && issue.proof
    const docs=await reviewDocs(t.path)
    if (source?.review && (source.reviewScope!==before || docs===null || (!updated && !sameDocs(source,docs))))
        throw Error("План или документы изменились после ревью")
    await protect(data,t.path)
    const snapshot=await freezeTree(data,t.path,before,base.out)
    for (const job of updated ? [updated] : issue.jobs) {
        const expected=job.audit?.content || job.factoryEnd
        if (!expected || expected!==snapshot.content) throw Error("Результат относится к другому снимку")
    }
    const id=exceptionId(t,snapshot.content,issue.conflict)
    if (lookup(data,t.key,id)) throw Error("Этот снимок уже передавался оркестратору")
    const unchanged=async()=>{
        const branch=await git(t.path,["branch","--show-current"])
        if (!branch.ok || branch.out!==t.branch) throw Error("Не удалось подтвердить ветку слота")
        if (planOf(t)!==planFile || readPlan(planFile)!==plan) throw Error("План слота изменился")
        if (await reviewScope(t,planFile)!==before || await reviewDocs(t.path)!==docs) throw Error("Изменились условия ревью или документы")
        if (await codeFp(t.path,true)!==t.fp || await liveId(t.path)!==snapshot.content) throw Error("Файлы слота отличаются от снимка")
        if (!await current(true)) throw Error("Маршрут разбора остановлен или изменился")
    }
    const files=await changedFiles(t.path,base.out)
    if (files.some(privateFile)) throw Error("Затронут закрытый файл")
    const delta=await snapshotDelta(snapshot,issue.previous?.audit?.content)
    const diff=delta ? null : await git(t.path,["diff","--no-ext-diff","--no-textconv","--no-renames",base.out,"--"],60000,true)
    // У разового разбора нет истории чата. Передаём только ответы по этим ID после исходного ревью.
    const ids=new Set(issue.cards.map(f=>f.id))
    const ownerDecisions=answers.filter(r=>r?.tree===t.key && r.epic===t.epic && String(r.wave).toUpperCase()===wave &&
        r.at>=(source?.startedAt || 0) && typeof r.a==="string" && r.a.length<=4000 && typeof r.q==="string" && r.q.startsWith("Разбор исключения ") &&
        r.q.match(/\brc-[\w-]+-\d+\b/g)?.some(id=>ids.has(id)))
        .sort((a,b)=>a.at-b.at).slice(-3).map(r=>({question:r.q,answer:r.a}))
    const facts={kind:issue.kind,findings:issue.cards,ownerDecisions,checks,files,changesFrom:delta ? issue.previous.id : base.out,
        changes:(delta || (diff.ok ? diff.out : "")).slice(0,60000),
        conflict:issue.conflict,previous:issue.previous?.id,failures:issue.jobs.map(j=>({id:j.id,summary:j.summary})),
        allowed:readScope(expanded.text,wave).allowed,dependencies:expanded.added,deny}
    const limit=budget.config(t.epic).orch
    const details=mask(JSON.stringify({previous:issue.previous?.review?.verdict || issue.previous?.summary,reply:issue.reply,
        findings:issue.cards.map(f=>[f.id,f.file,f.line,String(f.defect || f.body).slice(0,500)]),failures:facts.failures,checks})).slice(0,8000)
    const message=prompt("orch-exception",{slot:t.key,kind:issue.kind,limit,details})
    const cwd=fs.mkdtempSync(path.join(data,"exception-"))
    try {
        const readTrees=await bundle(data,cwd,t,snapshot,trees,jobs,facts)
        await unchanged()
        return await run({data,t,key,model,id,cwd,readTrees,message,budget,current,apply:async response=>{
            const patch=preparePatch({root:t.path,snapshot:snapshot.dir,planFile,plan,expanded,wave,deny,issue,checks},response)
            await protect(data,t.path)
            await unchanged()
            patch.apply()
            return patch
        }})
    } finally {
        // Удаляем только собственную справку и пустые точки монтирования.
        for (const name of fs.readdirSync(cwd)) {
            if (name==="case.json") fs.unlinkSync(path.join(cwd,name))
            if (/^slot-\d+$/.test(name)) fs.rmdirSync(path.join(cwd,name))
        }
        fs.rmdirSync(cwd)
    }
}
