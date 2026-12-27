// Проверка ручного повтора от кнопки до настоящих процессов в изолированном Git.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {EventEmitter} from "node:events"
import {Readable} from "node:stream"
import {setTimeout as delay} from "node:timers/promises"

test("после исчезновения dist ручная проверка типов и гард дожидаются одной досборки пакета",async t=>{
    const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"build-recheck-")))
    const key="slot-demo",epic="demo",branch="dev/wv-0001-demo"
    const data=path.join(dir,"data"),main=path.join(dir,"main"),cwd=path.join(dir,key),pkg="packages/sample"
    let cleanup
    t.after(async()=>{
        await cleanup?.()
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100})
    })
    fs.mkdirSync(path.join(data,"logs"),{recursive:true})
    fs.mkdirSync(path.join(main,pkg,"src"),{recursive:true})
    const write=(file,body)=>fs.writeFileSync(path.join(main,file),body)
    write(".gitignore","dist/\nevents.log\nomit-output\n")
    write("package.json",JSON.stringify({private:true,workspaces:["packages/*"]}))
    write(pkg+"/package.json",JSON.stringify({
        name:"sample",main:"dist/index.js",types:"dist/index.d.ts",scripts:{build:"node ../../build.mjs"}
    }))
    write(pkg+"/src/index.ts","export const x = 1\n")
    // Журнал пишет сама проверка. По нему видны преждевременные запуски и повторная сборка.
    write("build.mjs",[
        'import fs from "node:fs"',
        'fs.appendFileSync("events.log","build\\n")',
        'await new Promise(resolve=>setTimeout(resolve,150))',
        'if (fs.existsSync("omit-output")) process.exit(Number(fs.readFileSync("omit-output","utf8")))',
        'fs.mkdirSync("packages/sample/dist",{recursive:true})',
        'fs.copyFileSync("packages/sample/src/index.ts","packages/sample/dist/index.js")',
        'fs.writeFileSync("packages/sample/dist/index.d.ts","export declare const x: number")'
    ].join("\n"))
    write("check.mjs",[
        'import fs from "node:fs"',
        'import assert from "node:assert/strict"',
        'fs.appendFileSync("events.log",process.argv[2]+"\\n")',
        'const read=file=>fs.readFileSync("packages/sample/"+file,"utf8")',
        'assert.equal(read("src/index.ts"),read("dist/index.js"))',
        'assert.ok(read("dist/index.d.ts").length)'
    ].join("\n"))
    const git=(...args)=>execFileSync("git",args,{cwd:main})
    git("init","-q","-b","staging")
    git("config","user.name","test")
    git("config","user.email","t@t")
    git("add",".")
    git("commit","-qm","начало")
    git("worktree","add","-qb",branch,cwd)
    const source=path.join(cwd,pkg,"src/index.ts"),types=path.join(cwd,pkg,"dist/index.d.ts")
    fs.writeFileSync(source,"export const x = 2\n")
    const project=JSON.parse(fs.readFileSync(new URL("../../../test/fixtures/project.demo.json",import.meta.url)))
    project.repo.main=main
    project.repo.worktrees=dir
    project.areas={api:{title:"Сервер",paths:["packages/**"],build:true,tasks:["guard"]}}
    project.stations={beforeBuild:["typecheck"],guards:["guard"]}
    project.tasks={
        build:{label:"Сборка",group:"Сборка",run:"node build.mjs"},
        typecheck:{label:"Проверка типов",group:"Проверки",run:"node check.mjs typecheck"},
        guard:{label:"Гард",group:"Гарды",run:"node check.mjs guard",gate:true}
    }
    project.slotPrepare=[{when:"build",run:"node build.mjs"}]
    const config=path.join(dir,"dispatcher.project.json")
    fs.writeFileSync(config,JSON.stringify(project))
    Object.assign(process.env,{DISPATCHER_PROJECT:config,DASH_DATA:data,DISPATCHER_MAIN:main,DISPATCHER_WT:dir,DASH_FACTORY:"proof",DASH_TOKEN_BUDGET:""})
    await import("./wiring.mjs")
    const {S}=await import("./state.mjs")
    const {api}=await import("./http.mjs")
    const {agents}=await import("./agents.mjs")
    const {runTask}=await import("./autochain.mjs")
    const {pumpAll}=await import("./runner.mjs")
    const {TREES}=await import("./trees.mjs")
    const {settings,TOKEN,readLog}=await import("./config.mjs")
    const {jobList,loadJobs}=await import("./jobs.mjs")
    const {loadInbox}=await import("./inbox.mjs")
    const {loadStationMarks,loadSummaries}=await import("./stations.mjs")
    const {rebuildOne,markSyncing}=await import("./snapshot.mjs")
    const {buildStampOf,codeFp,loadBuildStamps,setBuildStamp}=await import("./fingerprint.mjs")
    const {settled}=await import("./store.mjs")
    const {resultQ}=await import("./relay.mjs")
    cleanup=async()=>{
        // Раннер обновляет снимок слота отдельным таймером после завершения команды.
        // Останавливаем чтение удаляемой папки и ждём уже начатый обход.
        markSyncing(key)
        await S.rebuilding
        const until=Date.now()+5000
        while (S.gitActive && Date.now()<until) await delay(20)
        clearTimeout(S.saveTimer)
        for (const q of resultQ.values()) clearTimeout(q.timer)
        resultQ.clear()
        await settled()
    }
    loadJobs([])
    loadInbox()
    loadStationMarks()
    loadSummaries()
    loadBuildStamps()
    S.EPIC={id:epic,slots:[{slot:key,branch,area:"api"}],orch:{path:cwd}}
    S.EPICS=[S.EPIC]
    Object.assign(settings,{autoTrain:false,autoResults:false,autoCommit:false,autoMerge:false})
    TREES.push({key,kind:"slot",tag:"Т1",path:cwd,plannedBranch:branch,epic,area:"api"})
    await rebuildOne(key)
    const submit=async(task,force=false)=>{
        const url=new URL("http://127.0.0.1/api/run")
        const req=Readable.from([JSON.stringify({tree:key,task,manualTypecheck:task==="typecheck",force})])
        Object.assign(req,{method:"POST",url:url.pathname,headers:{"x-dash-token":TOKEN,"x-dash-epic":epic}})
        const res=new EventEmitter()
        res.writeHead=code=>{res.code=code}
        res.end=text=>{res.body=JSON.parse(text);res.emit("finish")}
        await api(req,res,url)
        assert.equal(res.code,200,JSON.stringify(res.body))
        assert.ok(res.body.id,res.body.message || JSON.stringify(res.body))
        return jobList().find(j=>j.id===res.body.id)
    }
    const finished=async j=>{
        assert.ok(j,"ожидается новый прогон")
        const until=Date.now()+15000
        while (["queued","waiting","running"].includes(j.status) && Date.now()<until) await delay(20)
        return j
    }
    const post=async(task,force=false)=>finished(await submit(task,force))
    let seen=0
    const events=()=>{
        const all=fs.readFileSync(path.join(cwd,"events.log"),"utf8").trim().split(/\r?\n/)
        const added=all.slice(seen)
        seen=all.length
        return added
    }
    const green=j=>assert.equal(j.status,"ok",j.summary+"\n"+readLog(j.id))
    // У фикстуры нет внешнего пакетного менеджера. Готовим исходную сборку самим Node.
    const initial=await codeFp(cwd,true)
    execFileSync(process.execPath,["build.mjs"],{cwd})
    setBuildStamp(key,{fp:initial,at:Date.now(),job:"j0"})
    assert.ok(initial)
    assert.equal(buildStampOf(key,cwd)?.fp,initial)
    green(await post("typecheck"))
    assert.deepEqual(events(),["build","typecheck"])
    // Удаление игнорируемой декларации не меняет отпечаток кода. Ручной повтор
    // должен пройти и при наличии прежнего зелёного результата в журнале.
    fs.unlinkSync(types)
    assert.equal(await codeFp(cwd,true),initial)
    // Удерживаем обе проверки в очереди до завершения хода агента.
    agents.set(key,{key,busy:true,pending:new Map()})
    const pair=[await submit("typecheck"),await submit("guard")]
    assert.ok(pair.every(j=>j.status==="queued"))
    agents.delete(key)
    pumpAll()
    for (const result of await Promise.all(pair.map(finished))) green(result)
    const [first,...checks]=events()
    assert.equal(first,"build")
    assert.deepEqual(checks.sort(),["guard","typecheck"])
    // Явная перепроверка после зелёной на том же коде проходит без досборки.
    green(await post("typecheck",true))
    assert.deepEqual(events(),["typecheck"])
    // Потеря общей сборки при готовых пакетах. Ждать и повторно нажимать гард вручную не нужно.
    setBuildStamp(key,null)
    const guarded=await post("guard")
    green(guarded)
    const built=jobList().find(j=>j.id===guarded.requiresBuild)
    assert.equal(built?.task,"build")
    assert.equal(built.status,"ok")
    assert.equal(buildStampOf(key,cwd)?.job,built.id)
    assert.deepEqual(events(),["build","guard"])
    fs.writeFileSync(types,"")
    green(await post("typecheck"))
    assert.deepEqual(events(),["build","typecheck"])
    fs.unlinkSync(types)
    const auto=await finished(await runTask(key,"typecheck","","автопоезд"))
    green(auto)
    assert.ok(auto.auto)
    assert.deepEqual(events(),["build","typecheck"])
    fs.writeFileSync(source,"export const x = 3\n")
    const old=new Date(Date.now()-60000)
    fs.utimesSync(path.join(cwd,pkg,"dist/index.js"),old,old)
    green(await post("typecheck"))
    assert.deepEqual(events(),["build","typecheck"])
    fs.unlinkSync(types)
    for (const code of [0,1]) {
        fs.writeFileSync(path.join(cwd,"omit-output"),String(code))
        const failed=await post("typecheck")
        assert.equal(failed.status,"fail")
        assert.equal(failed.envFail,"build")
        assert.deepEqual(events(),["build"],"отсутствие результата после досборки должно остановить проверку")
    }
})
