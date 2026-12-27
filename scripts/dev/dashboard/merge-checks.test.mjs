import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {dependenciesOf} from "./merge-checks.mjs"

test("копия использует установленные пакеты только при совпадении зависимостей и безопасных путях",async t=>{
    const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"check-deps-")))
    t.after(()=>fs.rmSync(temp,{recursive:true,force:true,maxRetries:5}))
    const dir=path.join(temp,"slot"),cwd=path.join(temp,"candidate")
    const git=(...args)=>execFileSync("git",args,{cwd,encoding:"utf8"}).trim()
    for (const rel of ["","packages/lib"]) {
        fs.mkdirSync(path.join(dir,rel,"node_modules"),{recursive:true})
        fs.mkdirSync(path.join(cwd,rel),{recursive:true})
        fs.writeFileSync(path.join(cwd,rel,"package.json"),"{}")
    }
    git("init","-q","-b","staging")
    git("config","user.name","test")
    git("config","user.email","t@t")
    git("add",".")
    git("commit","-qm","База слота")
    const copy={cwd,source:git("rev-parse","HEAD")}
    assert.deepEqual((await dependenciesOf(copy,dir)).map(x=>path.relative(cwd,x.target).split(path.sep).join("/")),["node_modules","packages/lib/node_modules"])
    const target=path.join(cwd,"node_modules")
    fs.mkdirSync(target)
    assert.deepEqual(await dependenciesOf(copy,dir),[])
    fs.rmdirSync(target)
    fs.writeFileSync(path.join(cwd,"packages/lib/package.json"),'{"dependencies":{"lib":"1"}}')
    git("commit","-qam","Поменялись зависимости вложенного пакета")
    assert.deepEqual(await dependenciesOf(copy,dir),[])
    copy.source=git("rev-parse","HEAD")
    fs.writeFileSync(path.join(cwd,"pnpm-lock.yaml"),"lockfileVersion: 9")
    git("add",".")
    git("commit","-qm","Появился lock-файл")
    assert.deepEqual(await dependenciesOf(copy,dir),[])
})
