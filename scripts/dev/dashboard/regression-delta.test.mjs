import test from "node:test"
import {createHash} from "node:crypto"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"regression-delta-"))
process.env.DASH_DATA=tmp
process.env.DASH_DRY="1"
test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
const {provenSpecs,packetSources,previousSnapshots}=await import("./regression-delta.mjs")
const {verifiedChanges,liveId}=await import("./audit-tree.mjs")
const item={task:"jest",input:"a,b"}
const review={reviewWave:"WV-0001",treeSha:"tree",fpStart:"first",startedAt:10,audit:{content:"frozen"}}
const j={...item,id:"j1",factoryWave:review.reviewWave,treeSha:"tree",factoryStart:"frozen",factoryEnd:"frozen",fpStart:"first",fpEnd:"first",auto:true,status:"ok",code:0,endedAt:8}
const impact={tasks:["jest"],affected:[{task:"jest",input:"d"}]}
const parse=(_,s)=>s ? s.split(",") : null
const run=(jobs,what=impact,confirm=()=>true)=>packetSources(["a","b"],provenSpecs("jest",jobs,review,what,parse,confirm))?.join(", ") || null
test("сохраняем только целый зелёный пакет на проверенном снимке",()=>{
    assert.equal(run([j]),"j1")
    for (const change of [{treeSha:"other"},{factoryWave:"WV-0002"},{factoryStart:"different"},{fpEnd:"new"},
        {status:"fail"},{code:1},{cancelled:true},{dry:true},{force:true},{infra:true},{skipped:true},{auto:false},{endedAt:15}])
        assert.equal(run([{...j,...change}]),null)
    assert.equal(run([j],impact,()=>false),null)
    assert.equal(run([j],{tasks:[],affected:[]}),null)
    assert.equal(run([j],{...impact,affected:[{task:"jest",input:"b,c"}]}),null)
    assert.equal(run([j],{...impact,affected:[{task:"jest",input:""}]}),null)
    assert.equal(run([j,{...j,input:"a",status:"fail",endedAt:12}]),null)
})
test("сравниваются байты обоих снимков, включая неотслеживаемые пути и удаления",async()=>{
    const root=path.join(tmp,"live"),dir=path.join(tmp,"prior")
    fs.mkdirSync(root)
    fs.mkdirSync(dir)
    execFileSync("git",["init","-q"],{cwd:root})
    const write=(d,n,v)=>fs.writeFileSync(path.join(d,n),v)
    for (const d of [dir,root]) {write(d,"same.ts","x");write(d,"change.ts","1");write(d,"gone.ts","y")}
    const previous={dir,content:await liveId(root)}
    write(root,"change.ts","2")
    write(root,"new.ts","3")
    fs.unlinkSync(path.join(root,"gone.ts"))
    const current=await liveId(root)
    const changes=await verifiedChanges(previous,root,current)
    assert.deepEqual(changes.map(c=>c.file).sort(),["change.ts","gone.ts","new.ts"])
    const hash = s => createHash("sha256").update(s).digest("hex")
    const updated = changes.find(c=>c.file==="change.ts")
    assert.equal(updated.beforeHash,hash("1"))
    assert.equal(updated.afterHash,hash("2"))
    assert.equal(changes.find(c=>c.added).beforeHash,null)
    assert.equal(changes.find(c=>c.removed).afterHash,null)
    assert.ok(changes.find(c=>c.file==="gone.ts").removed)
    assert.ok(changes.find(c=>c.file==="new.ts").added)
    await assert.rejects(verifiedChanges(previous,root,"wrong"))
    write(dir,"same.ts","changed")
    await assert.rejects(verifiedChanges(previous,root,current))
})
test("новый вердикт сохраняет источник зелёных пакетов и не подменяет его",()=>{
    const r={...review,task:"review",review:{verdict:"ВОПРОСЫ"}}
    const newer={...r,fpStart:"second"}
    const jobs=[r,newer,{...newer,reviewWave:"WV-0002",fpStart:"other"}]
    assert.deepEqual(previousSnapshots(jobs,r.reviewWave,"second"),[r])
    assert.deepEqual(previousSnapshots(jobs,r.reviewWave,"third"),[newer,r])
})
test("сдвиг границы пакета сохраняет покрытие только при наличии всех доказательств",()=>{
    const a={...j,input:"x,a"}, b={...j,id:"j2",input:"b,c"}
    assert.equal(run([a,b]),"j1, j2")
    assert.equal(run([a]),null)
    assert.equal(run([a,{...b,factoryEnd:"other"}]),null)
    assert.equal(run([a,b],impact,(_,source)=>!source.includes("x")),null)
    assert.equal(run([a,b,{...j,status:"fail",input:"b",endedAt:12}]),null)
})

test("правка затронула один тест в пакете, второй остаётся зелёным",()=>{
    const index=provenSpecs("jest",[j],review,{...impact,affected:[{task:"jest",input:"a"}]},parse,()=>true)
    assert.deepEqual([...index],[["b","j1"]])
    assert.equal(packetSources(["a","b"],index),null)
    assert.deepEqual(packetSources(["b"],index),["j1"])
})
test("падение соседнего файла не аннулирует доказанный PASS, неполный отчёт не засчитывается",()=>{
    const failed={...j,status:"fail",code:1}
    const result=(props,proof)=>provenSpecs("jest",[{...failed,...props}],review,impact,parse,()=>proof)
    assert.deepEqual([...result({},new Set(["a"]))],[["a","j1"]])
    assert.equal(result({},false).size,0)
    assert.equal(result({envFail:"spawn"},new Set(["a"])).size,0)
    assert.equal(result({code:255},new Set(["a"])).size,0)
})

test("новые файлы проверяются по новому графу, удалённые по старому, изменённые по обоим",async()=>{
    const {affectedSpecs}=await import("./impact-worker.mjs")
    const plan=(paths,root)=>[root+":"+paths.join(",")]
    const changes=[{file:"a",added:true},{file:"b",removed:true},{file:"c"}]
    assert.deepEqual(affectedSpecs(changes,"old","new",plan),["old:b,c","new:a,c"])
    assert.deepEqual(affectedSpecs(changes.slice(0,1),"old","new",plan),["new:a"])
})
