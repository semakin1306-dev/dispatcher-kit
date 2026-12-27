// Ответ Codex — список точных замен. Только диспетчерская пишет в рабочую копию.
// Проверяем весь пакет до первой записи, включая ответы по исходным ID.
import fs from "node:fs"
import path from "node:path"
import { writeAtomicSync } from "./store.mjs"
import { guardedPath, scopeCheck } from "./audit-tree.mjs"
import { readScope, saveScope } from "./plan-scope.mjs"
import { recordReviewReply, unanswered } from "./review-findings.mjs"
import { specialArtifact } from "./decomposition.mjs"
import { mask } from "../factory.mjs"

// Этот отказ возникает только при сборке замен в памяти, до вызова apply.
export class PatchMatchError extends Error {
    constructor(file,index,ambiguous) {
        super("Замена "+index+" в "+file+" — "+(ambiguous ? "before встречается несколько раз" : "before не найден"))
    }
}

// Проверяем все существующие компоненты, включая оборванные ссылки. Новые каталоги создаются только при записи.
export function patchParent(root,file,create) {
    let dir=root
    for (const name of file.split("/").slice(0,-1)) {
        dir=path.join(dir,name)
        const stat=fs.lstatSync(dir,{throwIfNoEntry:false})
        if (!stat && !create) return false
        if (!stat) { fs.mkdirSync(dir); create.push(dir) }
        else if (!stat.isDirectory()) throw Error("Ссылка в пути правки")
    }
    return true
}

function original(root,file,nested) {
    const target=path.join(root,file)
    if (nested && !patchParent(root,file)) return null
    if (fs.realpathSync(path.dirname(target))!==path.dirname(target)) throw Error("Ссылка в пути правки")
    let stat
    try { stat=fs.lstatSync(target) } catch (e) { if (e.code==="ENOENT") return null; throw e }
    if (!stat.isFile() || stat.nlink!==1 || stat.size>2**21) throw Error("Недопустимый файл правки")
    const text=fs.readFileSync(target,"utf8")
    if (/[\0\ufffd]/.test(text)) throw Error("Нужен текстовый файл")
    return {text,mode:stat.mode & 0o777}
}

export function preparePatch({root,snapshot,planFile,plan,expanded,wave,deny,issue,checks,exact},response) {
    if (response.length>128000) throw Error("Слишком большой ответ оркестратора")
    const result=JSON.parse(response)
    if (result.owner) {
        const error=Error(mask(String(result.owner)).slice(0,1200))
        if (Array.isArray(result.proofNeeds))
            error.proofNeeds=result.proofNeeds.filter(x=>typeof x==="string" && /^WV-\d{4}$/.test(x)).slice(0,8)
        throw error
    }
    const {edits,report,check}=result
    if (!Array.isArray(edits) || !edits.length || edits.length>64 || typeof report!=="string" || !report.trim())
        throw Error("Нет полного исправления с отчётом")
    if (check!=null && (!Number.isInteger(check) || !checks[check])) throw Error("Проверка вне плана")
    if (!readScope(expanded.text,wave)) throw Error("Нет границ волны")
    const changes=new Map()
    for (const [index,{file,before,after}] of edits.entries()) {
        if (typeof file!=="string" || !file || /[\\:\x00-\x1f]/.test(file) ||
            file.split("/").some(s=>!s || (s.startsWith(".") && !(exact?.includes(file) && specialArtifact(file,wave))) || /^AGENTS(?:\.override)?\.md$/i.test(s)) ||
            (exact && !exact.includes(file)) || guardedPath(file) || path.join(root,file)===planFile) throw Error("Недопустимый путь правки")
        scopeCheck(expanded.text,wave,[file],deny)
        if (typeof after!=="string" || /[\0\ufffd]/.test(after) || typeof before!=="string") throw Error("Нужна точная замена текста")
        if (!changes.has(file)) {
            const old=original(root,file,exact)
            if (old?.text!==original(snapshot,file,exact)?.text) throw Error("Файл изменился или отсутствует в снимке")
            changes.set(file,{old,text:old?.text || ""})
        }
        const item=changes.get(file)
        const i=item.text.indexOf(before)
        if (before ? i<0 || item.text.lastIndexOf(before)!==i : item.old || item.text)
            throw new PatchMatchError(file,index+1,!!before && i>=0)
        item.text=item.text.slice(0,i)+after+item.text.slice(i+before.length)
    }
    const reply=mask(report).slice(0,4000)
    const jobs=issue.jobs.map(job=>({...job,reported:true,reportedVia:"оркестратор"}))
    recordReviewReply(jobs,issue.jobs[0]?.tree,issue.cards.map(f=>f.id),reply)
    if (jobs.some(j=>unanswered(j).length)) throw Error("Нет адресного ответа по каждому замечанию")
    for (const [file,item] of changes) if (exact && specialArtifact(file,wave) && file.endsWith(".json")) {
        if (!item.old) throw Error("Снимок схемы должен существовать")
        JSON.parse(item.text)
    }
    for (const {old,text} of changes.values())
        if (!text.trim() || text===old?.text) throw Error("Пустая правка")
    return {reply,check:checks[check],files:[...changes.keys()],apply() {
        if (fs.readFileSync(planFile,"utf8")!==plan) throw Error("План изменился")
        for (const [file,{old}] of changes)
            if (original(root,file,exact)?.text!==old?.text) throw Error("Файл изменился до применения")
        const written=[],dirs=[]
        try {
            for (const [file,item] of changes) {
                const target=path.join(root,file)
                if (exact) patchParent(root,file,dirs)
                writeAtomicSync(target,item.text,{mode:item.old?.mode ?? 0o644,exclusive:!item.old})
                written.push([target,item])
            }
            if (expanded.added.some(x=>changes.has(x.add))) saveScope(planFile,plan,expanded,wave)
        } catch (e) {
            for (const [target,{old,text}] of written.reverse()) {
                if (fs.readFileSync(target,"utf8")!==text) continue
                if (old) writeAtomicSync(target,old.text,{mode:old.mode})
                else fs.unlinkSync(target)
            }
            for (const dir of dirs.reverse()) fs.rmdirSync(dir)
            throw e
        }
        jobs.forEach((j,i)=>Object.assign(issue.jobs[i],{reported:true,reportedVia:j.reportedVia,reportedAt:Date.now(),
            ...(j.review ? {reviewReply:j.reviewReply,reviewAnswered:j.reviewAnswered} : {})}))
    }}
}
