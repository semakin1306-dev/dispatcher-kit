// Проверки пробного слияния в отдельной копии. Ни подготовка, ни тесты не работают в слоте или в staging.
import fs from "node:fs"
import path from "node:path"
import {factory} from "../factory.mjs"
import {PROJECT} from "../slots.mjs"
import {git} from "./git.mjs"
import {TASKS,stepOfTask} from "./tasks.mjs"
import {localServices} from "./services.mjs"
import {packageReadiness} from "./build-packages.mjs"

// В песочнице нет сети. Если состав зависимостей не менялся, дадим те же установленные
// пакеты, что при проверке слота, только для чтения. Символьные ссылки наружу не монтируем.
export async function dependenciesOf(copy,dir) {
    const manifests=["package.json","pnpm-*.yaml","package-lock.json","npm-shrinkwrap.json","yarn.lock",".npmrc",".yarnrc*",".pnpmfile.*","patches/**"]
    const changes=await git(copy.cwd,["diff","--quiet",copy.source,"HEAD","--",...manifests.flatMap(p=>[p,"**/"+p])])
    if (!changes.ok) return []
    const tracked=await git(copy.cwd,["ls-files","-z","--","package.json","**/package.json"])
    if (!tracked.ok) return []
    const deps=[]
    for (const name of tracked.out.split("\0").filter(Boolean)) {
        const rel=path.join(path.dirname(name),"node_modules")
        const source=path.join(dir,rel),target=path.join(copy.cwd,rel)
        if (!fs.existsSync(source)) continue
        if (!fs.statSync(source).isDirectory() || fs.realpathSync(source)!==source || fs.existsSync(target)) return []
        deps.push({source,target})
    }
    return deps.some(x=>x.source===path.join(dir,"node_modules")) ? deps : []
}

export async function runCompatibility({copy,dir,slotKey,job,write,checks,spawnStep}) {
    const {cwd}=copy
    if (!checks.length) {
        const index=await git(cwd,["write-tree"])
        if (!index.ok || index.out!==copy.tree) throw Error("Содержимое пробного слияния изменилось")
        write("В проекте нет проверок для состава. Сверено дерево Git.\n")
        return
    }
    const prep=PROJECT.slotPrepare.filter(s=>s.when==="always")
    const reuse=factory("sandbox") && prep.length===1 && /^(?:pnpm install|npm ci|yarn install)(?: --[\w-]+)*$/.test(prep[0].run)
    const deps=reuse ? await dependenciesOf(copy,dir) : []
    const service={jobId:job.id,key:slotKey,cwd}
    const services=localServices()
    async function run(task,step) {
        if (job.cancelled) throw Error("Проверка совместимости отменена")
        if (step.js || !step.text && !step.cmd) throw Error("Нет команды проверки совместимости для "+task)
        const record={task,status:"running"}
        job.mergeCandidate.checks.push(record)
        write("\nПроверка совместимости · "+task+"\n$ "+step.show+"\n")
        const code=await spawnStep(job,step,write,{cwd,key:slotKey,task,objects:copy.objects,hidden:copy.hidden,deps})
        record.status=job.cancelled ? "cancelled" : code===0 ? "ok" : "failed"
        if (record.status!=="ok") throw Error("Проверка совместимости «"+task+"» не прошла (код "+code+"). Влив остановлен.")
    }
    try {
        if (job.cancelled || await services.up(service,write)) throw Error("Не удалось подготовить службы для проверки совместимости")
        if (deps.length) write("Установленные зависимости слота доступны только для чтения.\n")
        // Совместная проверка может обращаться к пакетам из других областей проекта.
        // Их собранных файлов нет в чистом дереве Git даже при готовых зависимостях.
        for (const s of PROJECT.slotPrepare) {
            if (deps.length && s.when==="always") continue
            await run(s.when==="build" ? "build" : "slot-up",{text:s.run,show:s.run,cwd})
        }
        const packages=await packageReadiness({dir:cwd})
        if (!packages.ready) throw Error("После подготовки пробной копии не готовы пакеты · "+packages.issues.slice(0,3).join(", "))
        for (const x of checks) await run(x.task,stepOfTask(TASKS[x.task],cwd,x.input))
    } finally {
        await services.release(service,write)
    }
}
