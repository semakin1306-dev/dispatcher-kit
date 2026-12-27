// Меняются только планы и настройки эпика. Состояние очереди, ветки, исходники и история расходов остаются на месте.
import {createHash} from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {slotPolicy} from "../areas.mjs"
import {decompose,safeFile,taskPlan} from "./decomposition.mjs"
import {readScope} from "./plan-scope.mjs"
import {scopeCheck} from "./audit-tree.mjs"
import {waveChecks} from "./wave-manifest.mjs"
import {writeAtomicSync} from "./store.mjs"
import {matchAny} from "./path-globs.mjs"
import {FLASH,ASTRA} from "./flash.mjs"

const git=(cwd,...args)=>execFileSync("git",args,{cwd,encoding:"utf8",timeout:20000,maxBuffer:16000000})
const requireState=(ok,msg)=>{if (!ok) throw Error(msg)}

export function wagonState(root,slot) {
    const branch=git(root,"branch","--show-current").trim()
    requireState(branch===slot.branch && !git(root,"ls-files","-u"),"Проверьте ветку и конфликты "+slot.slot)
    const head=git(root,"rev-parse","HEAD").trim()
    const files=[...git(root,"diff","--name-only","-z","HEAD","--").split("\0"),
        ...git(root,"ls-files","--others","--exclude-standard","-z").split("\0")].filter(Boolean).sort()
    const sum=createHash("sha256")
    for (const f of files) {
        const name=path.join(root,f), st=fs.lstatSync(name,{throwIfNoEntry:false})
        if (!st) continue
        requireState(st.isFile() && fs.realpathSync(name)===name,"Проверьте путь "+f)
        sum.update(f).update(fs.readFileSync(name))
    }
    return {branch,head,files,content:sum.digest("hex")}
}

export function prepareMigration({epic,spec,project,main,wt,probe}) {
    requireState(epic.pausedAt && epic.status==="open" && !epic.decomposition,"Нужен прежний открытый эпик на паузе")
    requireState(epic.slots.length && epic.slots.every(s=>Array.isArray(s.wagons) && !s.archived),"Нужен эпик с поездами")
    const orch=fs.realpathSync(epic.orch.path)
    requireState(git(orch,"branch","--show-current").trim()===epic.orch.branch,"Сменилась ветка планов")
    const dir=path.join(orch,".claude","plans","waves")
    requireState(fs.realpathSync(dir)===dir,"Ссылка в пути планов")
    const staging=git(main,"rev-parse","staging").trim()
    const merged=new Set(git(main,"log","--format=%(trailers:key=Wave,valueonly)",staging).toUpperCase().match(/WV-\d{4}/g) || [])
    const records=new Map(), changes=[], slots=[], tasks=[]
    for (const slot of epic.slots) {
        const queue=slot.wagons.filter(w=>!merged.has(w.wave))
        if (!queue.length) continue
        requireState(!slot.readOnly && !slot.model && !slot.runtime,"Проверьте индивидуальные настройки "+slot.slot)
        const root=path.join(wt,slot.slot), state=wagonState(root,slot)
        slots.push({slot,root,state})
        const {editDeny}=slotPolicy({...slot,area:slot.trainArea},project)
        const deny=[...project.deny.read,...project.deny.edit,...project.protected,...editDeny]
        for (const w of queue) {
            requireState(!records.has(w.wave),"Повтор номера "+w.wave)
            records.set(w.wave,{slot,w,root,deny,dirty:w===queue[0] ? state.files : []})
        }
    }
    requireState(records.size>0 && spec.tasks?.length===records.size,"Опишите все незавершённые вагоны")
    for (const item of spec.tasks) {
        const {wave}=item, rec=records.get(wave)
        requireState(rec && !rec.bound,"Нет незавершённого вагона или повтор "+wave)
        const {slot,w,root,dirty,deny}=rec
        rec.bound=true
        const plans=fs.readdirSync(dir).filter(n=>n.startsWith(wave+"-") && n.endsWith(".md"))
        requireState(plans.length===1,"Нужен один план "+wave)
        const file=path.join(dir,plans[0]), stat=fs.lstatSync(file)
        requireState(stat.isFile() && stat.nlink===1,"Недопустимый план "+file)
        const old=fs.readFileSync(file,"utf8")
        requireState(!/^```dispatcher-environment/m.test(old),"Уже есть окружение "+wave)
        const scope=readScope(old,wave)
        requireState(scope,"Нет границ "+wave)
        const add=item.extendScope || []
        requireState(Array.isArray(add) && add.every(f=>item.files.includes(f)),"Расширение вне задачи "+wave)
        for (const f of add) {
            safeFile(f,wave)
            if (!matchAny(f,scope.allowed)) scope.allowed.push(f)
        }
        let text=add.length ? old.slice(0,scope.start)+JSON.stringify(scope.allowed,null,2)+"\n"+old.slice(scope.end) : old
        const after=w.after || []
        text=text.replace(/^(```dispatcher-wave [^\n]*\n)([\s\S]*?)^(?=```)/m,(_,head,body)=>{
            const data=JSON.parse(body)
            return head+(JSON.stringify(data.after)===JSON.stringify(after) ? body : JSON.stringify({...data,after},null,2)+"\n")
        })
        requireState(text.includes("```dispatcher-wave "+wave),"Нет манифеста "+wave)
        const checks=waveChecks(text,wave,project.tasks,w.presets || [],slot.trainArea,after,true)
        scopeCheck(text,wave,[...item.files,...dirty],deny)
        for (const f of item.files) if (f.split("/").at(-1).startsWith(".snapshot-"))
            git(root,"--literal-pathspecs","ls-files","--error-unmatch","--",f)
        const deps=after.map(ref=>{
            const [id,tag]=ref.split("@")
            const parent=epic.slots.find(s=>s.wagons.some(x=>x.wave===id))
            requireState(parent && (tag ? tag===parent.tag : parent===slot),"Неверная зависимость "+ref)
            return id
        })
        requireState((item.proofNeeds || []).every(w=>deps.includes(w)),"Отсутствует зависимость доказательства "+wave)
        tasks.push({...item,area:slot.trainArea,train:slot.tag,title:w.title,after:deps.filter(w=>!merged.has(w)),
            proofNeeds:(item.proofNeeds || []).filter(w=>!merged.has(w)),checks:checks.map(p=>p.task+(p.input?"="+p.input:""))})
        rec.scope=scope.allowed
        changes.push({wave,file,old,text,mode:stat.mode & 0o777})
    }
    const decomposition=decompose({...spec,tasks},project,probe,records)
    for (const change of changes) {
        const t=decomposition.waves[change.wave],{slot,w,scope}=records.get(change.wave)
        const queue=slot.wagons.map(x=>x.wave)
        const expected=queue.filter(x=>records.has(x))
        requireState(JSON.stringify(expected)===JSON.stringify(tasks.filter(x=>x.train===slot.tag).map(x=>x.wave)),"Порядок вагонов "+slot.tag)
        Object.assign(t,{imported:true,queue,registryAfter:w.after || [],scope,presets:w.presets || []})
        change.text+="\n"+taskPlan(t).join("\n")
    }
    const agent={...epic.agent,runtimes:{...epic.agent?.runtimes,slot:"opencode",review:"codex"},
        models:{...epic.agent?.models,slot:FLASH,review:ASTRA,reviewB:""}}
    return {decomposition,agent,changes,slots,write(){
        requireState(fs.realpathSync(epic.orch.path)===orch && git(orch,"branch","--show-current").trim()===epic.orch.branch,"Сменилась папка эпика")
        requireState(git(main,"rev-parse","staging").trim()===staging,"Сменилась база")
        for (const {root,slot,state} of slots)
            requireState(JSON.stringify(wagonState(root,slot))===JSON.stringify(state),"Сменилось состояние "+slot.slot)
        const written=[]
        try {
            for (const c of changes) {
                requireState(fs.readFileSync(c.file,"utf8")===c.old,"План изменился "+c.wave)
                writeAtomicSync(c.file,c.text,{mode:c.mode})
                written.push(c)
            }
        } catch (e) {
            for (const c of written.reverse()) if (fs.readFileSync(c.file,"utf8")===c.text) writeAtomicSync(c.file,c.old,{mode:c.mode})
            throw e
        }
    }}
}
