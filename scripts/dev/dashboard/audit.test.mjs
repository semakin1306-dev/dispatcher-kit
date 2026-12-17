import { test, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { audit, packets } from "./audit.mjs"
import { freezeTree, liveId, quarantine, scopeCheck, verifyCopy } from "./audit-tree.mjs"
import { hints } from "./symbol-index.mjs"
import { codexEnv, quotaHealth } from "../runtime-guards.mjs"

const data = fs.mkdtempSync(path.join(os.tmpdir(),"audit-"))
after(() => fs.rmSync(data,{recursive:true,force:true,maxRetries:5,retryDelay:150}))
const parts = [{file:"src/a.js",block:"a".repeat(22000)}]
const answer = (input, vote="ЗА") => {
  const [,id,marks] = /ОЦЕНКИ (\w+) (\++)/.exec(input)
  return {ok:true,text:"ВЕРДИКТ: "+vote+"\nОЦЕНКИ "+id+" "+(vote === "ЗА" ? marks : "-"+marks.slice(1))+"\n- a.js:4 — замечание"}
}
test("обрыв второго фрагмента, новый процесс, другой голос и порча контрольной точки", async () => {
  assert.equal(packets(parts).length,3)
  const opts = {data,identity:"A",snapshot:"1",parts,risky:true,render:s => s,progress:() => {},cancelled:() => false}
  let count = 0
  const stop = await audit({...opts,run:s => ++count === 2 ? {ok:false,err:"обрыв"} : answer(s)})
  assert.equal(stop.ok,false)
  const progress = []
  const again = (await import("./audit.mjs?restart")).audit
  const result = await again({...opts,progress:x => progress.push(x),run:s => answer(s,++count === 3 ? "ВОПРОСЫ" : "ЗА")})
  assert.match(result.text,/^ВЕРДИКТ: ВОПРОСЫ/)
  assert.deepEqual(progress.map(p => p.reused),[true,false,false])
  assert.equal(progress[0].marks.length,12)
  const dir = path.join(data,"audit","checks")
  fs.writeFileSync(path.join(dir,fs.readdirSync(dir)[0]),"{}")
  for (const [extra,n] of [[{},1],[{identity:"B"},3],[{snapshot:"2"},3],[{force:true},3]]) {
    count = 0
    await again({...opts,...extra,run:s => {count++; return answer(s)}})
    assert.equal(count,n)
  }
  for (const text of ["ВЕРДИКТ: ЗА","ВЕРДИКТ: ЗА\nОЦЕНКИ подмена ++++"]) {
    assert.equal((await again({...opts,force:true,run:() => ({ok:true,text})})).ok,false)
  }
})

test("снимок хранит точный код, индекс обновляется, карантин сохраняет удаление и новый файл", async () => {
  const root = path.join(data,"repo")
  fs.mkdirSync(root)
  const git = (...args) => execFileSync("git",args,{cwd:root})
  git("init","-q")
  const save = (f,text) => fs.writeFileSync(path.join(root,f),text)
  save("first.js","function oldName() {}")
  git("add","first.js")
  git("-c","user.name=Test","-c","user.email=test@example.org","commit","-qm","base")
  assert.match(await hints(data,root,"oldName"),/first.js:1 oldName/)
  fs.unlinkSync(path.join(root,"first.js"))
  save(".env","HIDDEN=value")
  save("second.js","export function newName() {}")
  const snap = await freezeTree(data,root,"wave","HEAD")
  assert.deepEqual(fs.readdirSync(snap.dir),["second.js"])
  const dir = await quarantine(data,root,"attempt")
  const row = JSON.parse(fs.readFileSync(path.join(data,"quarantine",dir,"manifest.json")))
  assert.deepEqual(row.files,["first.js","second.js"])
  assert.equal(row.excluded,1)
  save("second.js","function other() {}")
  assert.equal(await hints(data,root,"newName"),"")
  assert.notEqual(await liveId(root),snap.content)
  await verifyCopy(snap)
  fs.writeFileSync(path.join(snap.dir,"extra"),"")
  await assert.rejects(verifyCopy(snap),/изменён/)
})

test("границы учитывают исключения и номер волны", () => {
  const plan = "```dispatcher-scope WV-0001\n[\"src/**\"]\n```"
  scopeCheck(plan,"wv-0001",["src/a"])
  assert.throws(() => scopeCheck(plan,"WV-0002",[]))
  assert.throws(() => scopeCheck(plan,"WV-0001",["tests/a"]))
  assert.throws(() => scopeCheck(plan,"WV-0001",["src/a"],["src/a"]))
})
test("окружение Codex и устаревшие квоты",t => {
  const old = process.env.DASH_RELIABILITY
  t.after(() => { if (old == null) delete process.env.DASH_RELIABILITY; else process.env.DASH_RELIABILITY=old })
  process.env.DASH_RELIABILITY="isolate"
  assert.deepEqual(codexEnv({HOME:"h",GITHUB_TOKEN:"x",CODEX_HOME:"c",NODE_OPTIONS:"x"}),{HOME:"h",CODEX_HOME:"c"})
  assert.equal(quotaHealth({windows:[{left:0}],stale:true}),"данные устарели")
  assert.equal(quotaHealth({windows:[{left:0}]}),"лимит исчерпан")
})

test("адаптер Codex получает фрагменты в режиме чтения и подтверждает маршрут", async t => {
  const {runOnce} = await import("../runtimes/index.mjs")
  const codex = await import("../runtimes/codex.mjs")
  const old = process.env.DASH_RELIABILITY
  t.after(() => { if (old == null) delete process.env.DASH_RELIABILITY; else process.env.DASH_RELIABILITY=old })
  process.env.DASH_RELIABILITY="1"
  const fake = path.join(data,"fake.mjs")
  fs.writeFileSync(fake,`import fs from "node:fs"
    const args = process.argv.slice(2)
    if (!args.includes("read-only") || !args.includes("demo")) process.exit(1)
    const [,id,marks] = /ОЦЕНКИ (\\w+) (\\++)/.exec(fs.readFileSync(0,"utf8"))
    const text = "ВЕРДИКТ: ЗА\\nОЦЕНКИ "+id+" "+marks
    console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}))`)
  const rt = {...codex,onceCommand:o => codex.onceCommand({...o,bin:{cmd:process.execPath,pre:[fake]}})}
  const run = prompt => runOnce({prompt,model:"demo",cwd:data,rt})
  const result = await audit({data,identity:"demo",snapshot:"3",parts,risky:false,fast:false,render:s => s,run,
    progress:p => assert.equal(p.marks.length,8),cancelled:() => false})
  assert.equal(result.text,"ВЕРДИКТ: ЗА")
  const wrong = await runOnce({prompt:"x",model:"wrong",cwd:data,rt:{...rt,onceCommand:o => rt.onceCommand({...o,model:"demo"})}})
  assert.match(wrong.err,/не подтверждает/)
})

test("Индекс сначала читает файлы по теме, исчерпание времени не блокирует старт",async()=>{
  const root = path.join(data,"large")
  fs.mkdirSync(root)
  execFileSync("git",["init","-q"],{cwd:root})
  for(let i=0;i<170;i++)fs.writeFileSync(path.join(root,i+".js"),"const skip = 0")
  fs.writeFileSync(path.join(root,"zebra.js"),"function relevant() {}")
  assert.match(await hints(data,root,"zebra"),/zebra.js:1 relevant/)
  assert.equal(await hints(data,root,"zebra",0),"")
})

test("Codex получает связанный патч целиком и проверяет все 12 направлений", async () => {
  const calls = []
  const result = await audit({data,identity:"C",snapshot:"whole",runtime:"codex",parts,risky:true,render:s => s,
    progress:p => calls.push(p),cancelled:() => false,run:s => { assert.ok(s.includes(parts[0].block)); return answer(s) }})
  assert.equal(result.ok,true)
  assert.equal(calls.length,1)
  assert.equal(calls[0].marks.length,12)
})
