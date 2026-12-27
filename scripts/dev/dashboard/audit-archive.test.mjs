import {test} from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync,spawnSync} from "node:child_process"
import {archivePlan,archiveOne} from "./audit-archive.mjs"
import {freezeTree,verifyCopy} from "./audit-tree.mjs"

const id=n=>String(n).padStart(64,"0")
const epic={id:"e",slots:[{slot:"t"}],pausedAt:1}
const jobs=Array.from({length:8},(_,i)=>({id:"j"+i,epic:"e",tree:"t",reviewWave:"WV-0001",status:"fail",endedAt:i+1,queuedAt:i+1,audit:{content:id(i)}}))
test("защищены активные эпики, три последние копии, база ревью, общие снимки и ожидающие замечания",()=>{
    assert.deepEqual(archivePlan(jobs,[{...epic,pausedAt:null}]),[])
    const list=structuredClone(jobs)
    list[1].reviewPending=true
    list[2].review={verdict:"ВОПРОСЫ"}
    list[3].review={verdict:"ЗА"}
    list[4].review={verdict:"ВОПРОСЫ"}
    list[4].flashOnly=true
    list.push({...list[0],epic:"another",id:"other"})
    assert.deepEqual(archivePlan(list,[epic]),[])
    assert.deepEqual(archivePlan(jobs,[epic]).map(r=>r.hash),[0,1,2,3,4].map(id))
    assert.deepEqual(archivePlan(jobs,[epic],40),[])
})
test("архив сверяется с рабочим снимком, ссылки повторной проверки и отказ перед переносом защищают исходник",{
    skip:process.platform!=="linux" || spawnSync("zstd",["--version"]).status!==0
},async t=>{
    const data=fs.mkdtempSync(path.join(os.tmpdir(),"archive-test-"))
    t.after(()=>fs.rmSync(data,{recursive:true,force:true}))
    const root=path.join(data,"src")
    fs.mkdirSync(root)
    execFileSync("git",["init","-q"],{cwd:root})
    fs.writeFileSync(path.join(root,"example.js"),"abc".repeat(90000))
    const snapshot=await freezeTree(data,root,"spec","base")
    const row={hash:snapshot.content,source:["e","t","WV-0001"]}
    fs.mkdirSync(path.join(data,"proofs"))
    const ref=path.join(data,"proofs","one.json")
    fs.writeFileSync(ref,JSON.stringify(row))
    assert.equal(await archiveOne(data,row,()=>true),undefined)
    fs.unlinkSync(ref)
    let calls=0
    assert.equal(await archiveOne(data,row,()=>++calls<3),undefined)
    assert.ok(fs.existsSync(snapshot.dir))
    const archived=await archiveOne(data,row,()=>true)
    assert.ok(archived.net>0)
    assert.ok(!fs.existsSync(snapshot.dir))
    execFileSync("tar",["--zstd","-C",data,"-xf",path.join(data,"audit","archives",archived.archive)])
    await verifyCopy({content:row.hash,dir:path.join(data,row.hash)})
})
