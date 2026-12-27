import {FlashFormatError,FORMAT_RETRIES,formatInput} from "./flash-format.mjs"
import {disputeReply} from "./flash-dispute.mjs"
import {missingAnswerIds,scopeRefusal} from "./review-findings.mjs"
import {flashReviewContext,excerpt} from "./flash-context-guard.mjs"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import {randomUUID} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {slotPolicy} from "../areas.mjs"
import {mask} from "../factory.mjs"
import {prompt} from "../prompts.mjs"
import {waveChecks} from "./wave-manifest.mjs"
import {scopeCheck,liveId} from "./audit-tree.mjs"
import {matchAny} from "./path-globs.mjs"
import {readScope} from "./plan-scope.mjs"
import {preparePatch,patchParent,PatchMatchError} from "./orch-patch.mjs"
import {safeFile,bindTask,taskPlan,checkNodeMajor} from "./decomposition.mjs"
import {flash,FLASH,flashCLI,flashRetry,FlashTransportError} from "./flash.mjs"

// Явный отказ до первой записи не требует сверки неизвестного результата.
class FlashBlocked extends Error {}

export function preflight(env,local) {
    if (env.node!==Number(process.versions.node.split(".")[0])) throw Error("Нужен Node "+env.node)
    const extensions=process.platform==="win32" ? [".exe",".cmd",".bat",".com"] : [""]
    for (const tool of env.tools) {
        const names=process.platform==="win32" && /\.(exe|cmd|bat|com)$/i.test(tool) ? [tool] : extensions.map(ext=>tool+ext)
        if (!/^[\w.+-]+$/.test(tool) || !(process.env.PATH || "").split(path.delimiter).some(dir=>{
            if (!path.isAbsolute(dir)) return false
            return names.some(name=>{
                const file=path.join(dir,name)
                try { fs.accessSync(file,fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
            })
        })) throw Error("Нет инструмента "+tool)
    }
    for (const s of env.services) {
        const check=local.ready?.[s]
        try { execFileSync(check.argv[0],check.argv.slice(1),{cwd:os.tmpdir(),timeout:3000,stdio:"ignore"}) }
        catch { throw Error("Сервис не готов "+s) }
    }
}

function source(root,file,required,task) {
    safeFile(file,task.wave)
    if (!patchParent(root,file) && !required) return null
    const target=path.join(root,file)
    if (fs.realpathSync(path.dirname(target))!==path.dirname(target)) throw Error("Ссылка в пути задачи")
    const stat=fs.lstatSync(target,{throwIfNoEntry:false})
    if (!stat && !required) return null
    if (!stat?.isFile() || stat.nlink!==1 || stat.size>2097152) throw Error("Проверьте размер и тип "+file)
    const text=fs.readFileSync(target,"utf8")
    if (/[\0\ufffd]/.test(text)) throw Error("Нужен безопасный текстовый файл "+file)
    return text
}

export function prepareFlash({root,key,epic,wave,planFile,project},kind,message,focus,reviewCase,room=Infinity) {
    const slot=epic?.slots.find(s=>s.slot===key)
    const wagon=slot?.wagons?.find(w=>w.wave===wave)
    if (!slot || epic.pausedAt || epic.status==="closed" || !planFile || !epic.decomposition) throw Error("Нет активной задачи Flash")
    const task=bindTask(epic,wave,slot,wagon,true)
    checkNodeMajor(root,task.environment.node)
    const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8",timeout:5000}).trim()
    if (git("branch","--show-current")!==slot.branch) throw Error("Ветка слота сменилась")
    const head=git("rev-parse","HEAD")
    if (task.imported) {
        const dir=path.join(fs.realpathSync(epic.orch.path),".claude","plans","waves")
        if (fs.realpathSync(planFile)!==path.join(dir,path.basename(planFile))) throw Error("Сменилась папка планов")
        planFile=fs.realpathSync(planFile)
    }
    const planStat=fs.lstatSync(planFile)
    if (!planStat.isFile() || planStat.size>192000 || planStat.nlink!==1 || fs.realpathSync(planFile)!==planFile)
        throw Error("Нужен обычный файл плана")
    const plan=fs.readFileSync(planFile,"utf8")
    const rec=wagon || slot
    waveChecks(plan,wave,project.tasks,rec.presets,task.area,rec.after,true)
    const scope=readScope(plan,wave)
    if (!scope || JSON.stringify(scope.allowed)!==JSON.stringify(task.scope || task.files) ||
        !plan.includes(taskPlan(task).join("\n").trim()))
        throw Error("Сверьте план с границами задачи и окружением")
    const policy=slotPolicy({...slot,area:task.area},project)
    const deny=[...project.deny.edit,...policy.editDeny,...project.deny.read,...project.protected]
    scopeCheck(plan,wave,task.files,deny)
    const ignored=spawnSync("git",["check-ignore","--",...task.files,...task.read],{cwd:root,timeout:5000,stdio:"ignore"})
    if (ignored.status!==1) throw Error("Проверьте игнорируемые файлы в задаче")
    const originals=new Map()
    const linkedGuards=new Set((project.scopeDependencies || []).filter(r=>r.guard &&
        task.files.some(f=>r.when.includes(f) || matchAny(f,r.when))).map(r=>r.add))
    const inputFile=(file,required)=>{
        const text=source(root,file,required,task)
        originals.set(file,text)
        return [file,excerpt(file,text,task,linkedGuards.has(file),context.get(file))]
    }
    // Путь из вывода проверки не даёт прав. Для гарда оставляем ещё явно
    // связанные файлы из плана, с теми же ограничениями на фрагменты.
    const guard=focus?.guard
    const targets=guard ? focus.files : [focus]
    const focused=kind==="results" && targets.length>0 && targets.every(f=>task.files.includes(f) && (guard || !task.windows?.[f]))
    const links=focused && guard ? (project.scopeDependencies || []).filter(rule=>
        (!rule.guard || rule.guard===guard) && task.files.includes(rule.add) &&
        targets.some(file=>rule.when.includes(file) || matchAny(file,rule.when))) : []
    let editable=focused ? [...new Set([...targets,...links.map(r=>r.add)])] : task.files
    const context=flashReviewContext(kind==="results" && focus?.review ? focus.cards : undefined,editable,reviewCase)
    if (links.length) message=[message,...links.filter(r=>!plan.includes(r.reason)).map(r=>r.add+" — "+r.reason)].join("\n")
    const files=Object.fromEntries(editable.map(f=>inputFile(f,false)))
    const read=Object.fromEntries((focused ? [] : task.read).map(f=>inputFile(f,true)))
    const edit=["fresh","msg","results","resume","owner","user"].includes(kind)
    const dispute=kind==="results" && reviewCase ? {items:reviewCase.items,checks:reviewCase.checks,sources:reviewCase.sources} : undefined
    const requiredIds=kind==="results" && focus?.review ? focus.requiredIds : undefined
    // Задание целиком остаётся в плане. Старый список ID из него не повторяем
    // как цель нового хода, текущие пункты приходят вместе с сообщением ревью.
    const result=requiredIds?.length ? undefined : task.result
    const render=()=>{
        const packet=JSON.stringify({result,plan:mask(plan),files,read,message:mask(message),requiredIds,dispute})
        return edit ? prompt("flash-task",{packet}) : prompt("flash-read",{packet})
    }
    let input=render()
    // Если не помещаемся в остаток бюджета, экономим на необязательных
    // справках. За весь фактический запрос отвечает резерв до отправки.
    if (input.length>room && kind==="results" && focus?.review===true) {
        const required=message+"\n"+JSON.stringify(dispute || {})
        const optional=Object.keys(read).filter(f=>!required.includes(f))
        optional.sort((a,b)=>JSON.stringify(read[b]).length-JSON.stringify(read[a]).length)
        for (const f of optional) {
            delete read[f]
            input=render()
            if (input.length<=room) break
        }
        // Если проверка кода не затрагивает вспомогательный реестр гарда,
        // можно исключить его вместе с правом редактирования на этот ход.
        if (input.length>room) {
            for (const f of editable) {
                if (!linkedGuards.has(f) || context.has(f) || required.includes(path.basename(f)) || editable.length<=1) continue
                editable=editable.filter(file=>file!==f)
                delete files[f]
                input=render()
                if (input.length<=room) break
            }
        }
    }
    let written=[]
    return {input,head,task,edit,get written(){return written},apply(response,onlyReport=false) {
        if (!edit) return mask(response)
        let parsed
        try { parsed=JSON.parse(response) } catch { throw new FlashFormatError("Flash вернул некорректный JSON") }
        if (!parsed || typeof parsed!=="object") throw new FlashFormatError("Нужен объект ответа")
        if (typeof parsed.owner==="string" && parsed.owner.trim()) throw new FlashBlocked("Блокер Flash — "+mask(parsed.owner))
        if (requiredIds?.length && typeof parsed.report==="string") {
            const blocked=parsed.report.split("\n").find(line=>requiredIds.includes(scopeRefusal(line)))
            if (blocked) throw new FlashBlocked("Нужно уточнить доступ к файлам. Ничего не записано. "+mask(blocked))
        }
        if (dispute && Array.isArray(parsed.edits) && !parsed.edits.length && !parsed.owner) {
            let claim
            try { claim=disputeReply(reviewCase,parsed.report) }
            catch (e) { throw new FlashFormatError(e.message,parsed.report) }
            return {claim,text:["```text",wave+" (слот "+key+")",claim.report,"```","ДАЛЬШЕ: ПЕРЕПРОГОН"].join("\n")}
        }
        if (onlyReport) throw new FlashFormatError("Разрешён только отчёт с пустым edits")
        if (!Array.isArray(parsed.edits) || !parsed.edits.length) throw new FlashFormatError("Нет замен в пределах задачи Flash")
        if (!parsed.edits.every(e=>editable.includes(e?.file))) throw Error("Нет замен в пределах задачи Flash")
        if (!parsed.edits.every(e=>typeof e.before==="string" && typeof e.after==="string") || typeof parsed.report!=="string" || !parsed.report.trim())
            throw new FlashFormatError("Нужны строки before, after и непустой report")
        for (const e of parsed.edits) if (Array.isArray(files[e.file]) && (!e.before || !files[e.file].some(part=>part.includes(e.before))))
            throw new FlashFormatError("Замена вне показанных фрагментов "+e.file+". Ничего не записано. Нужен точный before из одного видимого фрагмента")
        let patch
        try {
            patch=preparePatch({root,exact:editable,snapshot:root,planFile,plan,expanded:{text:plan,added:[]},wave,deny,issue:{jobs:[],cards:[]},checks:[]},response)
        } catch (e) {
            if (!(e instanceof PatchMatchError)) throw e
            throw new FlashFormatError(e.message+". Ничего не записано. Верни все замены заново. Скопируй уникальный before дословно с соседними строками и учти порядок замен")
        }
        // Краткая сводка правки может обрезать последний ответ или дубликат ID.
        // Сверяем и передаём один и тот же доклад целиком в пределах ответа Flash.
        const reply=requiredIds?.length ? mask(parsed.report) : patch.reply
        const report=reply.replaceAll("```","").replace(/ДАЛЬШЕ:/gi,"")
        if (requiredIds?.length) {
            const missing=missingAnswerIds(requiredIds,report)
            if (missing.length) throw new FlashFormatError("Нет ответа по "+missing.join(", ")+". Ничего не записано. Верни все замены и ответы по requiredIds")
        }
        for (const [file,text] of originals)
            if (source(root,file,task.read.includes(file),task)!==text) throw Error("Контекст задачи изменился")
        patch.apply()
        written=patch.files
        return ["```text",wave+" (слот "+key+")",report,"Файлы — "+patch.files.join(", "),"```","ДАЛЬШЕ: ПЕРЕПРОГОН"].join("\n")
    }}
}

// У задачи нет общей истории с соседями. Повторно сверяем границы и текущее дерево после ответа.
export function flashSlot({context,active,emit,run=flash,renew,room}) {
    let current,abort,closed=false
    const interrupt=()=>abort?.abort()
    return {
        sessionReady:async()=>{},
        interrupt,
        kill(){ if (!closed) { closed=true; interrupt(); emit({type:"exit",code:0}) } },
        setModel(m){ if (m!==FLASH) throw Error("Исполнитель закреплён за Flash") },
        prepare(kind,message,focus,reviewCase,recovery) {
            if (closed || abort) throw Error("Flash занят или остановлен")
            // Если новый пакет не соберётся, прежний уже нельзя отправлять.
            current=null
            // Повторная сверка после резервирования должна собрать тот же запрос.
            const ctx=context(), available=kind==="results" && focus?.review ? room?.(ctx) : undefined
            const packet=prepareFlash(ctx,kind,message,focus,reviewCase,available)
            preflight(packet.task.environment,ctx.project.machines.local)
            if (run===flash) flashCLI()
            let input=packet.input
            if (recovery) {
                const item=reviewCase?.items.find(i=>i.id===recovery.card)
                const patch=recovery.kind==="patch" && message.split("\n").some(l=>l.startsWith(recovery.card+" "))
                if (kind!=="results" || !patch && (!item || reviewCase.screen!==recovery.screen)) throw Error("Нет исходного замечания для повтора")
                const hint=patch ? "Ничего не записано. Скопируй каждый before дословно с уникальными соседними строками, учти порядок замен" :
                    "Исправь ссылку по "+item.id+". Допустимые ссылки "+item.refs.map(id=>"["+id+"]").join(" или ")
                input=formatInput(input,new FlashFormatError(hint),1,reviewCase)
            }
            current={ctx,packet,kind,message,focus,reviewCase,recovery,input,available}
            return input.length
        },
        async send() {
            if (!current || closed || abort) throw Error("Нет подготовленной задачи")
            const {ctx,packet,kind,message,focus,reviewCase,recovery,input,available}=current
            current=null
            abort=new AbortController()
            const {signal}=abort
            let usage,end
            try {
                emit({type:"session",id:randomUUID(),model:FLASH,replaced:true})
                const check=()=>{
                    if (closed || signal.aborted || !active(ctx.wave)) throw Error("Операция Flash остановлена")
                    const fresh=context()
                    if (fresh.wave!==ctx.wave || fresh.planFile!==ctx.planFile || fresh.epic?.id!==ctx.epic.id) throw Error("Задача сменилась")
                    const p=prepareFlash(fresh,kind,message,focus,reviewCase,available)
                    if (packet.head!==p.head || packet.input!==p.input) throw Error("Изменились ветка, план или входные файлы")
                }
                const id=await liveId(ctx.root)
                check()
                let request=input,answer,onlyReport=false,transport=false,round=recovery ? 1 : 0
                for (;;) {
                    const result=await flashRetry(()=>run(request,signal),signal,renew && !round && !transport && (async error=>{
                        if (id!==await liveId(ctx.root)) throw Error("Рабочее дерево изменилось до повтора")
                        check()
                        transport=true
                        renew(request.length,error)
                    }))
                    usage=result.usage
                    if (id!==await liveId(ctx.root)) throw Error("Рабочее дерево изменилось")
                    check()
                    try {
                        answer=packet.apply(result.text,onlyReport)
                        break
                    } catch (e) {
                        if (!(e instanceof FlashFormatError) || !renew || !usage || round>=FORMAT_RETRIES) throw e
                        onlyReport ||= !!e.report
                        request=formatInput(packet.input,e,++round,reviewCase,onlyReport)
                        check()
                        try { renew(request.length,e,{round,usage}) }
                        catch (failure) { throw new FlashFormatError(failure.message) }
                        usage=undefined
                        check()
                    }
                }
                if (answer.claim && answer.claim.content!==id) throw Error("Снимок возражения изменился")
                emit({type:"text",msgId:randomUUID(),text:answer.text ?? answer})
                end={ok:true,flashFiles:packet.written,...(answer.claim ? {dispute:answer.claim} : {})}
            } catch (e) {
                end={ok:false,why:mask(e.message).slice(0,240),flashInterrupted:e instanceof FlashTransportError,
                    formatFailed:e instanceof FlashFormatError,flashBlocked:e instanceof FlashBlocked}
            }
            finally { abort=null }
            if (!closed) emit({type:"turn.end",usage,...end})
        }
    }
}
