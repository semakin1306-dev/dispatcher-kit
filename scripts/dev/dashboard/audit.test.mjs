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

test("пробел между группами оценок сохраняет отказ, но не даёт допуска", async () => {
  const check = (vote,marks) => audit({data,identity:"axes",snapshot:"bad-spacing",parts:[{block:"x"}],risky:true,
    render:s => s,progress:()=>{},cancelled:()=>false,force:true,run:s=>{
      const id=/ОЦЕНКИ (\w+)/.exec(s)[1]
      return {ok:true,text:"ВЕРДИКТ: "+vote+"\nОЦЕНКИ "+id+" "+marks+"\n- a.js:4 — пропущены строки"}
    }})
  const result = await check("ВОПРОСЫ","+-+++ -++?+?-")
  assert.equal(result.ok,true)
  assert.match(result.text,/^ВЕРДИКТ: ВОПРОСЫ[\s\S]*пропущены строки/)
  for (const [vote,marks] of [["ВОПРОСЫ","+-+++ -++?+?"],["ПРОТИВ","+-+++ -++?+?x"],["ПРОТИВ","++++++ ++++++"],["ЗА","++++++ ++++++"],["ЗА","+-+++ -++?+?-"]])
    assert.equal((await check(vote,marks)).ok,false)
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
  if (process.platform==="linux") assert.ok(fs.existsSync(path.join(data,"audit",".trackerignore")))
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

test("аудит Codex продолжает свой сеанс с новым заданием и проверяет все 12 оценок", async () => {
  const calls = [], remembered = []
  const opts = {data,identity:"slot-A",snapshot:"first",runtime:"codex",parts,risky:true,
    render:s => "Полный снимок "+s, cancelled:()=>false,progress:()=>{},
    run:async (s,id) => {calls.push({s,id});return {...answer(s),sessionId:"thread-A"}},
    remember:(id,stats)=>remembered.push({id,...stats})}
  assert.ok((await audit(opts)).ok)
  const next = {...opts,snapshot:"second",previous:{id:remembered[0].id},delta:async()=>"Изменения и замечания"}
  assert.ok((await audit(next)).ok)
  assert.equal(calls[1].id,"thread-A")
  assert.match(calls[1].s,/^Изменения и замечания/)
  assert.doesNotMatch(calls[1].s,/Полный снимок/)
  assert.match(calls[1].s,/ОЦЕНКИ \w+ \+{12}/)
  assert.equal(remembered[1].continued,true)
  await audit(next)
  assert.equal(calls.length,2)
  assert.equal((await audit({...next,snapshot:"third",run:async()=>({...answer(calls[1].s),sessionId:"thread-A"})})).ok,false)
  assert.equal(remembered.length,2)
  await audit({...next,snapshot:"fourth",delta:async()=>null})
  assert.equal(calls.at(-1).id,undefined)
  assert.match(calls.at(-1).s,/Полный снимок/)
})

test("разница снимков охватывает незакоммиченные добавления, удаления, правки и не доверяет испорченной базе", async () => {
  const {snapshotDelta} = await import("./audit-delta.mjs")
  const dir = fs.mkdtempSync(path.join(data,"delta-"))
  execFileSync("git",["init","-q"],{cwd:dir})
  const save = (f,s)=>fs.writeFileSync(path.join(dir,f),s)
  save("same.js","untouched")
  save("old.js","old")
  save("edited.js","before")
  const a = await freezeTree(data,dir,"scope","base")
  fs.unlinkSync(path.join(dir,"old.js"))
  save("new.js","added")
  save("edited.js","after")
  const b = await freezeTree(data,dir,"scope","base")
  const diff = await snapshotDelta(b,a.content)
  for(const key of ["-old","+added","-before","+after"]) assert.ok(diff.includes(key))
  assert.doesNotMatch(diff,/untouched/)
  fs.chmodSync(path.join(a.dir,"old.js"),0o600)
  fs.writeFileSync(path.join(a.dir,"old.js"),"stale")
  assert.equal(await snapshotDelta(b,a.content),null)
})

test("смена журнала сохраняет профиль аудита, новая база, модель или роль изолируют его", async () => {
  const {auditSession,digest,sessionKey} = await import("./review-session.mjs")
  const t = {epic:"demo",key:"slot",wave:"WV-0001",path:"repo"}, rv = {name:"A",rt:{name:"codex"}}
  const key = sessionKey(t,"branch",digest(JSON.stringify(["plan","old",true,"base"])),rv,"model")
  const prior = {reviewDocs:"old",reviewSessions:{A:{id:"thread-A",key}}}
  const match = (prev,plan="plan",base="base",role=rv,model="model")=>auditSession(t,"branch",plan,true,base,role,model,prev)
  const first = match(prior)
  assert.equal(first.candidate.id,"thread-A")
  const next = {reviewDocs:"changed",reviewSessions:{A:{id:"thread-A",key:first.key,profile:first.profile}}}
  assert.equal(match(next).profile,key)
  assert.equal(match(next).candidate.id,"thread-A")
  assert.equal(match(next,"other").candidate,null)
  const updated = match({...next,reviewScope:"plan",audit:{base:"base"}},"updated")
  assert.equal(updated.replan,true)
  assert.equal(updated.candidate.id,"thread-A")
  assert.equal(updated.profile,key)
  assert.notEqual(updated.key,first.key)
  assert.equal(match(next,"plan","other").candidate,null)
  assert.equal(match(next,"plan","base",{...rv,name:"B"}).candidate,null)
  assert.equal(match(next,"plan","base",rv,"other").candidate,null)
})

test("при дорогом продолжении ревьюер получает только новое задание без длинной истории", async () => {
  const {expensiveResume} = await import("./review-session.mjs")
  const who = {tree:"slot",wave:"wv-1111",role:"A",model:"m",jobId:"now"}
  const full = {type:"agent.service",runtime:"codex",key:"slot",wave:who.wave,purpose:"review-A",model:"m",ok:true,measured:true,continued:false,jobId:"before",in:120,cr:20}
  const recent = {...full,continued:true,jobId:"now",in:300,cr:180}
  assert.equal(expensiveResume([full,recent],who),true)
  assert.equal(expensiveResume([full,{...recent,cr:220}],who),false)
  assert.equal(expensiveResume([full,{...recent,measured:false}],who),false)
  assert.equal(expensiveResume([full,recent],{...who,role:"B"}),false)
  let stats
  const result = await audit({data,identity:"review",snapshot:"next",runtime:"codex",parts,risky:true,clean:true,
    previous:{id:"old-thread"},render:s=>"Полный снимок "+s,delta:async()=>"Прошлый вердикт и дифф",
    cancelled:()=>false,progress:()=>{},remember:(id,s)=>{stats=s},
    run:async (s,id)=>{
      assert.equal(id,undefined)
      assert.match(s,/^Прошлый вердикт и дифф/)
      assert.doesNotMatch(s,/Полный снимок/)
      assert.match(s,/ОЦЕНКИ \w+ \+{12}/)
      return {...answer(s),sessionId:"new-thread"}
    }})
  assert.equal(result.ok,true)
  assert.equal(stats.clean,true)
  assert.ok(stats.sentChars<stats.fullChars)
})

test("правила и план образуют общий префикс полного ревью и проверки правок",async()=>{
  const {reviewPrompt}=await import("./prompt.mjs")
  const common={br:"demo",references:"общие нормы проекта",plan:"план поставки"}
  const first=reviewPrompt({...common,prev:"история",diff:{patch:"первый"}})
  const next=reviewPrompt({...common,phase:"проверка правок",diff:{patch:"второй"}})
  assert.ok(first.includes(common.references))
  assert.ok(next.startsWith(first.slice(0,first.indexOf(common.plan)+common.plan.length)))
  assert.ok(next.includes("проверка правок"))
})

test("после раздельного аудита небольшой дифф получает один чистый контекст, без чужих сессий", async () => {
  const calls = [], saved = []
  const opts = {data,identity:"large-A",snapshot:"large",runtime:"codex",risky:true,
    parts:[{file:"large",block:"a".repeat(197000)}],render:s => s,progress:()=>{},cancelled:()=>false,
    run:async (s,id,isolated) => { calls.push({s,id,isolated});return {...answer(s),sessionId:"new"} },
    remember:(id,stats) => saved.push({id,...stats})}
  assert.ok((await audit(opts)).ok)
  assert.equal(calls.length,2)
  assert.equal(saved[0].segmented,true)
  assert.equal(saved[0].id,null)
  const next = {...opts,snapshot:"large-fix",previous:saved[0],clean:true,delta:async()=>"Прошлый вердикт и полный дифф"}
  assert.ok((await audit(next)).ok)
  assert.equal(calls.length,3)
  assert.equal(calls.at(-1).isolated,true)
  assert.equal(calls.at(-1).id,undefined)
  assert.match(calls.at(-1).s,/^Прошлый вердикт и полный дифф/)
  assert.match(calls.at(-1).s,/ОЦЕНКИ \w+ \+{12}/)
  assert.equal(saved.at(-1).id,"new")
  for (const [snapshot,delta] of [["lost",async()=>null],["big",async()=>"x".repeat(192001)]]) {
    const n=calls.length
    assert.ok((await audit({...next,snapshot,delta})).ok)
    assert.equal(calls.length,n+2)
    assert.ok(calls.slice(n).every(c => !c.id && !c.isolated))
  }
})

test("после чистого пакета продолжаем общую сессию даже для большого исходного снимка",async()=>{
  const {expensiveResume}=await import("./review-session.mjs")
  const who={tree:"p1",wave:"wv-0002",role:"A",model:"m",jobId:"fix"}
  const base={type:"agent.service",runtime:"codex",key:who.tree,wave:who.wave,purpose:"review-A",model:"m",
    ok:true,measured:true,continued:false,clean:true,jobId:"initial",in:120,cr:20}
  const fix={...base,jobId:"fix",continued:true,clean:false,in:300,cr:250}
  assert.equal(expensiveResume([base,fix],who),false)
  assert.equal(expensiveResume([base,{...fix,cr:160}],who),true)
  const sent=[]
  const opts={data,identity:"resume-A",snapshot:"fix",runtime:"codex",risky:true,
    parts:[{file:"large",block:"a".repeat(197000)}],render:s=>s,progress:()=>{},cancelled:()=>false,
    previous:{id:"fresh",clean:true},delta:async()=>"Только исправления",
    run:async(s,id)=>{sent.push({s,id});return {...answer(s),sessionId:id}}}
  assert.equal((await audit(opts)).ok,true)
  assert.equal(sent.length,1)
  assert.equal(sent[0].id,"fresh")
  assert.match(sent[0].s,/^Только исправления/)
  assert.match(sent[0].s,/ОЦЕНКИ \w+ \+{12}/)
  let attempts=0
  const lost=await audit({...opts,snapshot:"lost-thread",run:async()=>{attempts++;return {ok:false,err:"thread missing"}}})
  assert.equal(lost.ok,false)
  assert.equal(attempts,1)
})

test("старые перерасходы не лишают новую сессию возможности использовать кэш",async()=>{
    const {expensiveResume}=await import("./review-session.mjs");
    const a={type:"agent.service",runtime:"codex",key:"k",purpose:"review-A",wave:"w",model:"m",ok:true,measured:true,continued:false,in:120,cr:20,jobId:"1"};
    const b={...a,continued:true,in:150,jobId:"2"}, c={...a,clean:true,jobId:"3"};
    const d={...b,jobId:"4"}, e={...c,jobId:"5"};
    const who={tree:"k",role:"A",model:"m",wave:"w",jobId:"5"};
    assert.equal(expensiveResume([a,b,c,d,e],who),false);
    assert.equal(expensiveResume([a,b,c,d],{...who,jobId:"4"}),true);
    assert.equal(expensiveResume([a,b,c,{...d,wave:"z"},e],who),false);
    assert.equal(expensiveResume([a,b,c,{...d,cr:60},e],who),false);
});

test("прогноз выбирает чистую разницу до вызова, не пробуя длинный сеанс",async()=>{
    let calls=0, stats, ready=false
    const result=await audit({data,identity:"forecast",snapshot:"cold",runtime:"codex",parts,risky:true,
        previous:{id:"old"},render:s=>"Полный снимок "+s,
        delta:async()=>{ready=true;return "Вердикт, ответ автора и разница"},
        preferClean:()=>ready,progress:()=>{},cancelled:()=>false,remember:(id,s)=>{stats=s},
        run:async(s,id,clean)=>{
            calls++
            assert.equal(id,undefined)
            assert.equal(clean,true)
            assert.match(s,/Вердикт, ответ автора и разница/)
            assert.doesNotMatch(s,/Полный снимок/)
            return {...answer(s),sessionId:"new"}
        }})
    assert.equal(result.ok,true)
    assert.equal(calls,1)
    assert.equal(stats.clean,true)
})

test("Astra получает только повтор без прежней сессии даже для большого исходного пакета",async()=>{
  const opts={data,identity:"repeat-A",snapshot:"v2",parts:[{file:"x",block:"прежнее".repeat(50000)}],
    risky:true,singleCall:true,runtime:"codex",cancelled:()=>false,render:s=>s,progress:()=>{},
    previous:{id:"old"},delta:assert.fail,repeat:{text:"два изменения rc-j1-0"}}
  let count=0
  const run=async (input,resume,isolated)=>{
    count++
    assert.equal(resume,undefined)
    assert.equal(isolated,true)
    assert.match(input,/два изменения rc-j1-0/)
    assert.doesNotMatch(input,/прежнее/)
    return {...answer(input),sessionId:"new"}
  }
  let stats
  assert.ok((await audit({...opts,run,remember:(_,s)=>{stats=s}})).ok)
  assert.ok(stats.fullChars>stats.sentChars && stats.clean && !stats.continued)
  await assert.rejects(audit({...opts,run,repeat:{text:""}}),/пакета/)
  await assert.rejects(audit({...opts,run,parts:[{file:"x",block:"x"}]}),/не короче/)
  const interrupted=await audit({...opts,snapshot:"v3",run:async (...args)=>{
    await run(...args)
    return {ok:false,err:"обрыв"}
  }})
  assert.equal(interrupted.ok,false)
  assert.equal(count,2)
})

test("аудит повторяет только чтение Git по тайм-ауту и отбрасывает частичный вывод",async()=>{
  const {filesOf}=await import("./audit-tree.mjs")
  const {_gitExec,_setGitExec}=await import("./git.mjs")
  const prev=_gitExec()
  try {
    let calls=0
    const timeout=Object.assign(Error("время"),{killed:true})
    _setGitExec((cmd,args,opts,done)=>{
      calls++
      queueMicrotask(()=>calls===2 ? done(null,"полный\0","") : done(timeout,"часть\0",""))
    })
    assert.deepEqual(await filesOf(data),["полный"])
    assert.equal(calls,2)
    await assert.rejects(filesOf(data),/дважды/)
    assert.equal(calls,4)
    _setGitExec((cmd,args,opts,done)=>{
      calls++
      queueMicrotask(()=>done(Error("нет репозитория"),"",""))
    })
    await assert.rejects(filesOf(data),/ошибка Git/)
    assert.equal(calls,5)
  } finally { _setGitExec(prev) }
})

test("повтор проверяет оба снимка и показывает причину отказа до вызова модели",async()=>{
    const {snapshotDelta}=await import("./audit-delta.mjs")
    const dir=fs.mkdtempSync(path.join(data,"delta-check-"))
    execFileSync("git",["init","-q"],{cwd:dir})
    fs.writeFileSync(path.join(dir,"a.js"),"1")
    const a=await freezeTree(data,dir,"scope","base")
    fs.writeFileSync(path.join(dir,"a.js"),"2")
    const b=await freezeTree(data,dir,"scope","base")
    await assert.rejects(snapshotDelta(b,b.content,{strict:true}),/не изменилось/)
    fs.chmodSync(path.join(b.dir,"a.js"),0o600)
    fs.writeFileSync(path.join(b.dir,"a.js"),"3")
    await assert.rejects(snapshotDelta(b,a.content,{strict:true}),/Снимок изменён/)
})
