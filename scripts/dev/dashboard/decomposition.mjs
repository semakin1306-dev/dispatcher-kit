// До планов оркестратор выделяет один наблюдаемый результат на волну. Зависимости задаются в порядке выдачи.
import fs from "node:fs"
import path from "node:path"
import { areaPresets, slotPolicy, specDirOf } from "../areas.mjs"
import { mask } from "../factory.mjs"
import { matchAny } from "./path-globs.mjs"
import { expandScope, readScope } from "./plan-scope.mjs"
import { planChecks } from "./accept-rules.mjs"
import { guardedPath } from "./audit-tree.mjs"

const need=(v,why)=>{ if (!v) throw Error(why) }
const line=(v,key)=>{
    need(typeof v==="string" && v.trim() && v.length<=1200 && !/[\x00-\x1f`]/.test(v) && mask(v)===v,"Проверьте "+key)
    return v.trim()
}
const list=(v,key)=>{
    need(Array.isArray(v) && v.length<=32 && new Set(v).size===v.length,"Нужен список без повторов "+key)
    return v.map(x=>line(x,key))
}
const block=(kind,wave,data)=>["```dispatcher-"+kind+" "+wave,JSON.stringify(data,null,2),"```"].join("\n")

export function specialArtifact(file,wave) {
    if (!/^WV-\d{4}$/.test(wave)) return false
    return /^(?:[\w-]+\/)*migrations\/\.snapshot-[\w-]+\.json$/.test(file) ||
        file.startsWith(".claude/execution-logs/"+wave.toLowerCase()+"-") && /^\.claude\/execution-logs\/[\w-]+\.md$/.test(file)
}

export function safeFile(file,wave) {
    if (typeof file==="string" && specialArtifact(file,wave) && !guardedPath(file)) return
    need(typeof file==="string" && !/[\\:*?\x00-\x1f]/.test(file) && !file.split("/").some(s=>!s || s.startsWith(".") ||
        /^(node_modules|AGENTS(?:\.override)?\.md|credentials(?:\..*)?|auth\.json)$/i.test(s)) && !guardedPath(file),"Недоступный путь "+file)
}

// Версию задаёт проект. Сверяем числовой .nvmrc даже при подготовке без живой пробы.
export function checkNodeMajor(root,major) {
    if (!root) return
    const file=path.join(root,".nvmrc")
    const stat=fs.lstatSync(file,{throwIfNoEntry:false})
    if (!stat) return
    need(stat.isFile() && stat.size<=4096,"Проверьте файл .nvmrc")
    const match=/^v?(\d+)(?:\.\d+){0,2}(?:\s+#.*)?$/i.exec(fs.readFileSync(file,"utf8").trim())
    if (match) need(Number(match[1])===major,"Проект требует Node "+match[1]+" по .nvmrc, в окружении указан Node "+major)
}

export function decompose({tasks,environments},project,probe,records) {
    need(Array.isArray(tasks) && tasks.length && tasks.length<=128,"Нужны небольшие задачи эпика")
    const waves={}, trains=new Map(), owners=new Map(), readers=new Map(), ancestors=new Map()
    for (const t of tasks) {
        const {wave,area,train=""}=t
        need(typeof wave==="string" && /^WV-\d{4}$/.test(wave) && wave!=="WV-0000" && !waves[wave],"Проверьте номер волны "+wave)
        need(typeof area==="string" && typeof train==="string" && Object.hasOwn(project.areas,area) &&
            (!train || /^Т[1-9]\d*$/.test(train)),"Проверьте область и поезд "+wave)
        const a=project.areas[area], last=trains.get(train), rec=records?.get(wave)
        need(!last || waves[last].area===area,"У поезда одна область")
        const proofNeeds=list(t.proofNeeds || [],"proofNeeds")
        const after=[...new Set([...list(t.after || [],"after"),...proofNeeds,...(last?[last]:[])])]
        const seen=new Set()
        for (const dep of after) {
            need(Object.hasOwn(waves,dep) && !!waves[dep].train===!!train,"Поставьте зависимость раньше в том же режиме слотов "+dep+" → "+wave)
            seen.add(dep)
            for (const parent of ancestors.get(dep)) seen.add(parent)
        }
        ancestors.set(wave,seen)
        if (train) trains.set(train,wave)
        const read=list(t.read || [],"read"), requested=list(t.files,"files")
        need(requested.length,"Нет файлов "+wave)
        const expanded=rec ? {text:block("scope",wave,requested)} : expandScope(block("scope",wave,requested),wave,project,area)
        const files=readScope(expanded.text,wave).allowed
        need(files.length+read.length<=16,"Разбейте "+wave+" на задачи до 16 файлов каждая")
        const accept=project.accept?.run && project.accept.specGlob
        const ownAcceptance=file=>accept && (file===project.accept.proofMap?.replace("{wave}",wave.toLowerCase()) ||
            file.startsWith(specDirOf(accept)+"/"+wave.toLowerCase()+".") && matchAny(file,[accept]))
        const slotDeny=accept && slotPolicy({area},project).editDeny
        for (const file of [...files,...read]) {
            safeFile(file,wave)
            need(!matchAny(file,[...project.deny.read,...project.protected]),"Путь закрыт "+file)
            need(!owners.has(file) || seen.has(owners.get(file)),"Нужна зависимость от "+owners.get(file)+" для "+file)
        }
        for (const file of read) {
            if (!readers.has(file)) readers.set(file,[])
            readers.get(file).push(wave)
        }
        for (const file of files) {
            for (const reader of readers.get(file) || []) need(seen.has(reader),"Сверьте порядок чтения и записи "+file+" в "+reader+" и "+wave)
            const deny=ownAcceptance(file) ? slotDeny : a.denyEdit
            need(!read.includes(file) && !matchAny(file,rec?.deny || [...project.deny.edit,...deny]),"Файл закрыт для правки "+file)
            owners.set(file,wave)
        }
        const checks=list(t.checks,"checks")
        need(checks.length,"Нужна целевая проверка "+wave)
        const manifest=["```dispatcher-checks "+wave,...checks,"```"].join("\n")
        // Номер волны служит подсказкой для пустой заготовки. В явной задаче фильтры уже заданы.
        const presets=planChecks(manifest,wave,project.tasks,rec ? [] : areaPresets(a,wave,project).filter(p=>!p.input))
        const local=project.machines.local
        const lanes=[...new Set(presets.map(p=>project.tasks[p.task].lane))]
        for (const lane of lanes) need((!local.lanes || local.lanes.includes(lane)) && local.workers>0,"Нет локальной дорожки "+lane)
        const profiles=list(Array.isArray(t.environment) ? t.environment : [t.environment],"environment")
        const candidates=profiles.map(profile=>{
            need(environments && Object.hasOwn(environments,profile),"Нет окружения "+profile)
            const env=environments[profile], services=list(env.services,"services")
            for (const lane of lanes) if (local.ready?.[lane] && !services.includes(lane)) services.push(lane)
            for (const s of services) need(Object.hasOwn(local.ready || {},s),"Нет пробы готовности "+s)
            const capacity=Math.min(local.workers,...lanes.map(l=>{
                const b=local.budget?.[l]
                return Math.min(local.laneMax?.[l] ?? local.workers,b ? Math.floor(b.total/b.per) : local.workers)
            }))
            need(Number.isInteger(env.node) && env.node>=22 && capacity>0,"Проверьте Node и ресурсы "+wave)
            const tools=list(env.tools,"tools")
            need(tools.every(tool=>/^[\w.+-]+$/.test(tool)),"Укажите имена инструментов без аргументов")
            return {profile,node:env.node,tools,services,fixtures:line(env.fixtures,"fixtures"),
                cleanup:line(env.cleanup,"cleanup"),isolation:"bubblewrap",lanes,capacity}
        })
        const failures=[]
        const environment=candidates.find(candidate=>{
            try {
                checkNodeMajor(project.repo?.main,candidate.node)
                if (rec?.root) checkNodeMajor(rec.root,candidate.node)
                probe?.(candidate,local)
                return true
            }
            catch (err) { failures.push(candidate.profile+" — "+err.message); return false }
        })
        need(environment,wave+" нет готового окружения. "+failures.join(". "))
        const negative=line(t.negative,"negative"),control=line(t.control,"control"),exclude=line(t.exclude,"exclude")
        const windows={}
        for (const [file,anchors] of Object.entries(t.windows || {})) {
            need([...files,...read].includes(file),"Фрагмент вне задачи "+file)
            windows[file]=list(anchors,"windows")
            need(windows[file].length>0 && windows[file].length<=8,"Нужно от одного до восьми ориентиров")
        }
        waves[wave]={windows,wave,area,train,title:line(t.title,"title"),result:line(t.result,"result"),negative,control,exclude,files,read,after,proofNeeds,presets,environment}
    }
    return {version:1,waves}
}

export function taskPlan(t) {
    if (!t) return []
    return ["","### Задача и окружение",t.result,
        "Отрицательный пример — "+t.negative,"Контроль — "+t.control,"Вне задачи — "+t.exclude,"",
        t.imported ? "Файлы текущей задачи — "+t.files.join(", ") : block("scope",t.wave,t.files),"",
        block("environment",t.wave,{...t.environment,read:t.read,proofNeeds:t.proofNeeds}),""]
}

export function bindTask(e,wave,slot,wagon,existing=false) {
    if (!e.decomposition) return
    const tasks=e.decomposition.waves, t=tasks[wave], record=wagon || slot
    need(t && (slot.trainArea || slot.area)===t.area && (wagon ? slot.tag : "")===t.train && !slot.readOnly,"Нет подходящей задачи "+wave)
    need((wagon ? wagon.title : slot.title) === (wagon ? t.title : wave+" "+t.title),"Сверьте название задачи "+wave)
    if (t.imported) {
        need(existing && wagon && JSON.stringify(t.queue)===JSON.stringify(slot.wagons.map(x=>x.wave)),"Сменилась очередь "+wave)
        need(JSON.stringify(t.registryAfter)===JSON.stringify(wagon.after || []),"Сменились зависимости "+wave)
        for (const p of t.presets) need(record.presets?.some(x=>x.task===p.task && x.input===p.input),"Пропущена проверка "+p.task)
        return t
    }
    const deps=t.after.map(w=>{
        if (wagon) return w+(tasks[w].train===t.train ? "" : "@"+tasks[w].train)
        const parent=e.slots.find(s=>!s.wagons && s.title?.startsWith(w+" "))
        need(parent,"Сначала добавьте "+w)
        return parent.slot
    })
    if (wagon) {
        const prev=Object.values(tasks).filter(x=>x.train===t.train).map(x=>x.wave)
        need(prev.indexOf(wave)===slot.wagons.indexOf(wagon),"Нарушена очередь "+wave)
        for (const w of t.after) need(e.slots.some(s=>s.tag===tasks[w].train && s.wagons?.some(x=>x.wave===w)),"Сначала добавьте "+w)
    }
    if (existing || record.after?.length) need(JSON.stringify([...(record.after || [])].sort())===JSON.stringify([...deps].sort()),"Проверьте after "+wave)
    if (existing) {
        for (const p of t.presets) need(record.presets?.some(x=>x.task===p.task && x.input===p.input),"Пропущена проверка "+p.task)
    } else {
        record.after=deps
        record.presets=t.presets
    }
    return t
}
