import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {independentMerge,mergeCandidate,withMergeCandidate,classifyMerge} from "./peer-merge.mjs"

test("сосед без пересечений не сбрасывает проверки, сдвиг закреплённого staging запрещает влив",async ctx=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"peer-merge-"))
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim()
  git("init","-b","staging")
  git("config","user.name","Test")
  git("config","user.email","test@example.org")
  const commit=(f,v)=>{
    fs.writeFileSync(path.join(dir,f),v)
    git("add",".");git("commit","-m","wave");return git("rev-parse","HEAD")
  }
  commit("common.ts","a\nb\nc\nd\ne\nf\ng\n")
  git("switch","-c","slot")
  const source=commit("common.ts","z\nb\nc\nd\ne\nf\ng\n")
  const jobs=[]
  const land=(branch,f,v)=>{
    git("switch","staging");git("switch","-c",branch);commit(f,v)
    git("switch","staging");git("merge","--no-ff","--no-edit",branch)
    const sha=git("rev-parse","HEAD")
    git("switch","slot")
    jobs.push({task:"merge",auto:true,status:"ok",code:0,mergeSha:{[branch]:sha}})
    return sha
  }
  const base=land("peer","other.ts","test")
  assert.equal(await independentMerge(dir,[]),false)
  assert.equal(await independentMerge(dir,jobs,{source,base}),true)
  land("peer2","second.ts","test")
  assert.equal(await independentMerge(dir,jobs,{source,base}),false)
  assert.equal(await independentMerge(dir,jobs),true)
  land("peer3","common.ts","a\nb\nc\nd\ne\nf\nx\n")
  assert.equal(await independentMerge(dir,jobs),false)
})

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"candidate-check-"))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const call=(cwd,...args)=>execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim()
  const git=(...args)=>call(dir,...args)
  const commit=(file,text)=>{
    fs.writeFileSync(path.join(dir,file),text)
    git("add","--",file)
    git("commit","-qm","test")
    return git("rev-parse","HEAD")
  }
  git("init","-b","staging")
  git("config","user.name","Test")
  git("config","user.email","test@example.org")
  commit(".env","скрытый пример\n")
  const common=commit("common","a\nb\nc\nd\ne\nf\ng\n")
  git("switch","-c","slot")
  const source=commit("input","new\n")
  git("switch","staging")
  const base=commit("allowed","old\n")
  git("switch","slot")
  return {dir,call,git,commit,pin:{source,base,branch:"slot",common}}
}

test("обычный коммит в staging — совместимость проверяется на точном дереве, исходные ссылки и объекты не меняются",async t=>{
  const {dir,git,call,pin,commit}=fixture(t)
  assert.equal(await classifyMerge(dir),"independent")
  assert.equal(await independentMerge(dir,[]),false)
  const proposal=await mergeCandidate(dir,[],pin)
  assert.equal(proposal.requiresChecks,true)
  const refs=git("show-ref")
  assert.throws(()=>git("cat-file","-e",proposal.tree))
  let pathChecked
  const verify=({cwd,objects,hidden,tree,source,base})=>{
    pathChecked=cwd
    assert.notEqual(cwd,dir)
    // Как и fs.promises.realpath в проверке слияния, раскрываем короткий путь Windows (8.3).
    assert.equal(objects,fs.realpathSync.native(path.join(dir,".git","objects")))
    assert.deepEqual(hidden,[])
    assert.equal(fs.existsSync(path.join(cwd,".env")),false)
    assert.equal(call(cwd,"rev-parse","HEAD^{tree}"),tree)
    assert.equal(call(cwd,"show","-s","--format=%P","HEAD"),base+" "+source)
    assert.equal(call(cwd,"diff","--name-only","staging","HEAD"),"input")
    assert.equal(call(cwd,"ls-files"),".env\nallowed\ncommon\ninput")
    assert.equal(call(cwd,"remote"),"")
    const read=f=>fs.readFileSync(path.join(cwd,f),"utf8").trim()
    return read("allowed").split("\n").includes(read("input"))
  }
  await assert.rejects(withMergeCandidate(dir,[],proposal,verify),/не прошли/)
  assert.equal(fs.existsSync(pathChecked),false)
  assert.equal(git("show-ref"),refs)
  assert.throws(()=>git("cat-file","-e",proposal.tree))
  assert.equal(git("status","--porcelain"),"")
  git("switch","staging")
  const base=commit("allowed","old\nnew\n")
  git("switch","slot")
  assert.equal(await mergeCandidate(dir,[],proposal),null)
  const next=await mergeCandidate(dir,[],{...pin,base})
  assert.notEqual(next.tree,proposal.tree)
  assert.deepEqual(await withMergeCandidate(dir,[],next,verify),next)
  assert.equal(fs.existsSync(pathChecked),false)
  assert.equal(git("rev-parse","HEAD"),pin.source)
  assert.equal(git("rev-parse","staging"),base)
  assert.equal(fs.existsSync(path.join(dir,"allowed")),false)
})

test("проверка отклоняет подмену содержимого, появление исключённого файла и смену staging",async t=>{
  const {dir,git,pin}=fixture(t)
  const candidate=await mergeCandidate(dir,[],pin)
  await assert.rejects(withMergeCandidate(dir,[],{...candidate,tree:pin.source},()=>true),/Дерево кандидата/)
  for (const f of ["input",".env","unexpected"]) {
    await assert.rejects(withMergeCandidate(dir,[],candidate,({cwd})=>{
      fs.writeFileSync(path.join(cwd,f),"другое содержимое")
      return true
    }),/изменились файлы|исключённый файл/)
  }
  await assert.rejects(withMergeCandidate(dir,[],candidate,()=>{
    git("update-ref","refs/heads/staging",pin.common,pin.base)
    return true
  }),/Сменилась/)
  assert.equal(await classifyMerge(dir,[],pin),"unknown")
})

test("незаконченный Git, смена рабочей ветки и новый коммит источника отменяют доказательство",async t=>{
  const {dir,git,commit,pin}=fixture(t)
  const candidate=await mergeCandidate(dir,[],pin)
  const lock=path.join(dir,".git","index.lock")
  fs.writeFileSync(lock,"")
  assert.equal(await classifyMerge(dir,[],pin),"unknown")
  fs.unlinkSync(lock)
  assert.equal(await mergeCandidate(dir,[],{...candidate,requiresChecks:false}),null)
  await assert.rejects(withMergeCandidate(dir,[],candidate,()=>{
    git("switch","-c","another")
    return true
  }),/Сменилась/)
  git("switch","slot")
  await assert.rejects(withMergeCandidate(dir,[],candidate,()=>{
    commit("input","изменения после начала проверки")
    return true
  }),/Сменилась/)
  assert.equal(await mergeCandidate(dir,[],pin),null)
})

test("ручное слияние в staging допускает только отдельную проверку кандидата",async t=>{
  const {dir,git,commit}=fixture(t)
  git("switch","-c","manual","staging")
  commit("manual","новая строка")
  git("switch","staging")
  git("merge","--no-ff","--no-edit","manual")
  git("switch","slot")
  const proposal=await mergeCandidate(dir,[])
  assert.equal(proposal.requiresChecks,true)
  assert.equal(await independentMerge(dir,[]),false)
  assert.equal((await withMergeCandidate(dir,[],proposal,({cwd})=>fs.existsSync(path.join(cwd,"manual")))).tree,proposal.tree)
})

test("неизменный шаблон передаётся только для штатной изоляции",async t=>{
  const {dir,pin}=fixture(t)
  const old=process.env.DASH_FACTORY
  t.after(()=>{if(old===undefined) delete process.env.DASH_FACTORY; else process.env.DASH_FACTORY=old})
  process.env.DASH_FACTORY=""
  await assert.rejects(withMergeCandidate(dir,[],pin,()=>true,{hidden:true}),/изоляции/)
  process.env.DASH_FACTORY="sandbox"
  await withMergeCandidate(dir,[],pin,({cwd,hidden})=>{
    assert.deepEqual(hidden,[".env"])
    assert.equal(fs.existsSync(path.join(cwd,".env")),true)
    return true
  },{hidden:true})
})

test("реальное пересечение, конфликт Git, закрытый путь и незаписанная правка различаются",async t=>{
  const {dir,git,commit}=fixture(t)
  fs.writeFileSync(path.join(dir,"input"),"ещё не сохранено")
  assert.equal(await classifyMerge(dir),"unknown")
  git("restore","input")
  commit("common","z\nb\nc\nd\ne\nf\ng\n")
  git("switch","staging")
  commit("common","a\nb\nc\nd\ne\nf\nx\n")
  git("switch","slot")
  assert.equal(await classifyMerge(dir),"overlap")
  assert.equal(await mergeCandidate(dir,[]),null)
  git("switch","staging")
  commit("common","y\nb\nc\nd\ne\nf\nx\n")
  git("switch","slot")
  assert.equal(await classifyMerge(dir),"unknown")
  git("switch","staging")
  commit("common","a\nb\nc\nd\ne\nf\ng\n")
  commit(".env","изменённый закрытый файл")
  git("switch","slot")
  assert.equal(await classifyMerge(dir),"unknown")
  assert.equal(await mergeCandidate(dir,[]),null)
})
