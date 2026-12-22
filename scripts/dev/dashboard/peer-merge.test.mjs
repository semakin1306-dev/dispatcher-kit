import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {independentMerge} from "./peer-merge.mjs"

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
