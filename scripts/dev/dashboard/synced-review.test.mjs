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

test("после зелёного ревью и нового коммита staging доступен новый аудит без переноса одобрения",async ctx=>{
  const {advancedReviewBase,reviewDiff}=await import("./review.mjs")
  const {reviewDeltas}=await import("./flash-review.mjs")
  const {preparationRecovery}=await import("./review-scope.mjs")
  const {FLASH,ASTRA}=await import("./flash.mjs")
  const data=fs.mkdtempSync(path.join(os.tmpdir(),"review-base-"))
  ctx.after(()=>fs.rmSync(data,{recursive:true,force:true}))
  const dir=path.join(data,"repo"),file=path.join(data,"plan.md")
  fs.mkdirSync(dir)
  const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim()
  git("init","-b","staging")
  git("config","user.name","Test")
  git("config","user.email","test@example.org")
  git("commit","--allow-empty","-m","base")
  const base=git("rev-parse","HEAD")
  git("switch","-c","slot")
  fs.writeFileSync(file,"plan")
  const t={key:"slot",epic:"demo",path:dir,wagon:"WV-0001",train:true}
  fs.writeFileSync(path.join(dir,"source.js"),"export const value = 42\n")
  const scope=await reviewScope(t,file),snap=await freezeTree(data,dir,scope,base)
  const vote={role:"A",model:ASTRA,runtime:"codex",done:1,total:1,allPassed:true,marks:"+".repeat(12)}
  const job={id:"j1",task:"review",reviewWave:t.wagon,tree:t.key,epic:t.epic,fpStart:"old",fpEnd:"old",status:"ok",
    requiresFlash:true,reviewScope:scope,review:{verdict:"ЗА"},reviewPlan:{required:["A"]},
    flashGate:{status:"green",model:FLASH,scope,snapshot:snap.id},audit:{base,id:snap.id,content:snap.content,complete:true,strict:true,votes:[vote]}}
  git("add",".")
  git("commit","-m","Исправление","-m","Wave: "+t.wagon)
  git("switch","staging")
  fs.writeFileSync(path.join(dir,"peer.js"),"export const peer = 1\n")
  git("add",".")
  git("commit","-m","Независимая правка")
  git("switch","slot")
  git("merge","--no-edit","staging")
  const diff=await reviewDiff(dir,{wave:t.wagon})
  assert.notEqual(diff.base,base)
  assert.equal(await syncedReview({data,t,file,review:job,jobs:[]}),null)
  const opts={base:diff.base,scope:await reviewScope(t,file),newBase:j=>advancedReviewBase(dir,diff,j)}
  const history=[job,...Array.from({length:5},(_,i)=>({id:"j"+(i+2),status:"fail",requiresFlash:true}))]
  assert.deepEqual(await reviewDeltas(history,opts),{newBaseAfter:"j1",flash:null,astra:null})
  assert.match(diff.parts[0].file,/source.js/)
  assert.equal(diff.parts.length,1)
  for (const patch of [{status:"fail",review:{verdict:"ВОПРОСЫ"}},{audit:{...job.audit,votes:[]}},{fpEnd:"other"},{force:true}]) {
    await assert.rejects(reviewDeltas([{...job,...patch}],opts),e=>e.reviewBaseError==="j1")
  }
  assert.equal(await advancedReviewBase(dir,{base,common:base},job),false)
  assert.equal(await advancedReviewBase(dir,{base:git("rev-parse","HEAD"),common:diff.base},job),false)
  const current={...t,fp:"new",reviewScope:opts.scope,reviewDocs:"docs"}
  const fail={...job,auto:true,status:"fail",review:null,reviewPreflight:true,preflightScope:opts.scope,fpStart:"new",fpEnd:"new",endedAt:1,reviewDocs:"docs",reviewBaseError:"j1"}
  assert.match(preparationRecovery(fail,current).preflightBlock,/база ревью j1/)
  assert.deepEqual(preparationRecovery(fail,{...current,fp:"another"}),{})
})
