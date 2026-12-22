import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {freezeTree,liveId} from "./audit-tree.mjs"
import {reviewScope} from "./review-scope.mjs"
import {syncedReview} from "./synced-review.mjs"

test("после синхронизации переносится только неизменная правка поверх проверенного staging",async ctx=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),"sync-proof-"))
  ctx.after(()=>fs.rmSync(data,{recursive:true,force:true}))
  const dir=path.join(data,"repo"),file=path.join(data,"plan.md")
  fs.mkdirSync(dir)
  const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim()
  git("init","-b","staging")
  git("config","user.name","Test")
  git("config","user.email","test@example.org")
  const write=(f,v)=>fs.writeFileSync(path.join(dir,f),v)
  const commit=()=>{git("add",".");git("commit","-m","wave");return git("rev-parse","HEAD")}
  write("common.ts","base")
  const base=commit()
  git("switch","-c","slot")
  write("slot.ts","reviewed")
  fs.writeFileSync(file,"plan")
  const t={key:"slot",path:dir,wave:"WV-0001",epic:"demo"}
  const scope=await reviewScope(t,file)
  const snap=await freezeTree(data,dir,scope,base)
  const review={id:"r",tree:t.key,task:"review",reviewWave:t.wave,reviewScope:scope,status:"ok",
    fpStart:"fp",fpEnd:"fp",audit:{base,strict:true,complete:true,content:snap.content},review:{verdict:"ЗА"}}
  commit()
  const jobs=[]
  const run=()=>syncedReview({data,t,file,review,jobs})
  const sync=(f,v)=>{
    git("switch","staging")
    write(f,v)
    const sha=commit()
    git("switch","slot")
    git("merge","--no-edit","staging")
    jobs.push({task:"merge",auto:true,status:"ok",code:0,mergeSha:{peer:sha}})
  }
  sync("peer.ts","first")
  assert.equal((await run())?.content,await liveId(dir))
  jobs[0].auto=false
  assert.equal(await run(),null)
  jobs[0].auto=true
  fs.writeFileSync(file,"changed")
  assert.equal(await run(),null)
  fs.writeFileSync(file,"plan")
  write("slot.ts","other")
  assert.equal(await run(),null)
  write("slot.ts","reviewed")
  sync("common.ts","second")
  assert.equal((await run())?.content,await liveId(dir))
  write("slot.ts","unreviewed")
  git("commit","-am","amended","--amend")
  assert.equal(await run(),null)
})
