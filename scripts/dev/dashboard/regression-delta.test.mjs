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

test("зелёный регресс без вызова ревью даёт основание для следующих правок",async()=>{
    const {saveRegression,regressionSources}=await import("./regression-checkpoint.mjs")
    const content="b".repeat(64)
    const result={...j,tree:"t",epic:"e",factoryStart:content,factoryEnd:content,factoryLog:{chars:2,hash:"c".repeat(64)}}
    const t={key:"t",epic:"e",wagon:j.factoryWave,fp:j.fpEnd,regress:[{...item,status:"ok"}]}
    let calls=0
    const freeze=async()=>{calls++;fs.mkdirSync(path.join(tmp,"audit","trees",content),{recursive:true});return {content}}
    const save=(tree=t)=>saveRegression(tmp,tree,"base",[result],freeze)
    await save({...t,regress:[{...item,status:"run"}]})
    assert.equal(calls,0)
    await Promise.all([save(),save()])
    await save()
    assert.equal(calls,1)
    const list=(patch={},job=result,base="base")=>regressionSources(tmp,{...t,fp:"second",...patch},base,[job])
    for (const fp of ["second","third"]) {
        const [row]=list({fp})
        assert.equal(row.audit,undefined)
        const proof=provenSpecs("jest",[result],row,{...impact,affected:[{task:"jest",input:"a"}]},parse,()=>true)
        assert.deepEqual([...proof],[["b","j1"]])
    }
    for (const patch of [{key:"other"},{epic:"other"},{wagon:"other"},{fp:t.fp}]) assert.deepEqual(list(patch),[])
    for (const patch of [{factoryEnd:"bad"},{treeSha:"other"},{status:"fail"},{factoryLog:null}])
        assert.deepEqual(list({},{...result,...patch}),[])
    assert.deepEqual(list({},result,"other"),[])
    await assert.rejects(saveRegression(tmp,t,"new",[result],async()=>({content:"changed"})))
    assert.deepEqual(list({},result,"new"),[])
})

test("прогон без фильтра переносится только целиком при явном разрешении и отсутствии влияния",async()=>{
    const {wholeProof}=await import("./regression-delta.mjs")
    const row={...j,input:""}, source={content:j.factoryStart,treeSha:j.treeSha,at:10,fp:j.fpEnd,wave:j.factoryWave}
    const run=(history,affected=[],ok=true)=>wholeProof(j.task,history,source,{tasks:[j.task],affected},()=>ok)
    assert.equal(run([row]),j.id)
    assert.equal(run([j]),undefined)
    assert.equal(run([row],[item]),undefined)
    assert.equal(run([row],[],false),undefined)
    assert.equal(run([row,{...row,status:"fail"}]),undefined)
    assert.equal(run([{...row,fpEnd:"other"}]),undefined)
    assert.equal(wholeProof(j.task,[row],source,{tasks:[],affected:[]},()=>true),undefined)
})

test("одноимённые файлы разных задач не подменяют результаты друг друга",async()=>{
    const {suiteKey}=await import("./regress.mjs")
    const backend=suiteKey("server","api/example.spec.ts")
    const frontend=suiteKey("client","ui/example.spec.ts")
    const ledger=new Map([[backend,false],[frontend,true]])
    assert.equal(ledger.get(suiteKey("server","example.spec.ts")),false)
    assert.equal(ledger.get(suiteKey("client","example.spec.ts")),true)
    assert.equal(ledger.get(suiteKey("other","example.spec.ts")),undefined)
})

test("после падения сохраняем снимок, переносим только подтверждённые незатронутые тесты",async()=>{
    const {saveRegression,regressionSources}=await import("./regression-checkpoint.mjs")
    const content="d".repeat(64)
    const result={...j,tree:"partial",epic:"e",factoryStart:content,factoryEnd:content,
        factoryLog:{chars:2,hash:"c".repeat(64)},status:"fail",code:1,input:"a,b,c"}
    const t={key:"partial",epic:"e",wagon:j.factoryWave,fp:j.fpEnd,regress:[{...item,status:"fail"}]}
    const freeze=async()=>({content})
    const list=()=>regressionSources(tmp,{...t,fp:"next"},"base",[result])
    await saveRegression(tmp,{...t,regress:[...t.regress,{...item,status:"run"}]},"base",[result],freeze)
    assert.equal(list()[0].id,result.id)
    await saveRegression(tmp,t,"base",[result],freeze)
    const [source]=list()
    assert.equal(source.id,result.id)
    const proof=provenSpecs("jest",[result],source,{...impact,paths:["dir/a"]},parse,()=>new Set(["a","b"]))
    assert.deepEqual([...proof],[["b","j1"]])
    assert.equal(provenSpecs("jest",[result],source,impact,parse,()=>false).size,0)
})

test("снимок переживает перезапуск между пакетами, граница следует за завершением, а не очередью",async()=>{
    const {saveRegression,regressionSources}=await import("./regression-checkpoint.mjs")
    const content="f".repeat(64), tree="order", base="base"
    const first={...j,tree,epic:"e",factoryStart:content,factoryEnd:content,
        factoryLog:{chars:2,hash:"c".repeat(64)},endedAt:30}
    const second={...first,id:"j2",endedAt:20}
    const t={key:tree,epic:"e",wagon:j.factoryWave,fp:j.fpEnd,regress:[{...item,status:"ok"},{...item,status:"run"}]}
    let calls=0
    const freeze=async()=>{
        calls++
        fs.mkdirSync(path.join(tmp,"audit","trees",content),{recursive:true})
        return {content}
    }
    const save=jobs=>saveRegression(tmp,t,base,jobs,freeze)
    await Promise.all([save([second]),save([first,second])])
    const list=()=>regressionSources(tmp,{...t,fp:"next"},base,[first,second])
    assert.equal(list()[0].id,first.id)
    await save([first,second])
    assert.equal(calls,1)
    assert.equal(list()[0].at,30)
})

test("раздельный перенос учитывает обе версии, зависимости БД и неизвестные файлы",async()=>{
    const {scopedImpact}=await import("./impact-worker.mjs")
    const changes=["api","db","ui"].map(file=>({file}))
    const scopes={jest:{files:{api:"local",db:"domain",ui:"independent"}},other:{files:{api:"local"}}}
    const plan=(paths,root)=>{
        assert.deepEqual(paths,["api"])
        return [{task:"jest",input:root==="old"?"a":"c"}]
    }
    const domain=root=>[root==="old"?"d":"e"]
    const check=(diff=changes,scan=domain)=>scopedImpact(diff,scopes,"old","new",plan,scan)
    const result=check()
    assert.deepEqual(result.tasks,["jest"])
    assert.deepEqual(result.blocked.jest,["d","e"])
    const proof=provenSpecs("jest",[{...j,input:"a,b,c,d,e"}],review,result,parse,()=>true)
    assert.deepEqual([...proof.keys()],["b"])
    assert.deepEqual(check([...changes,{file:"unknown"}]).tasks,[])
    assert.deepEqual(check(changes,root=>root==="old"?null:["e"]).tasks,[])
})

test("Область БД — признаки сценария не захватывают общие справочники исходников", async () => {
    const {domainMatcher}=await import("./regress.mjs")
    const match=domainMatcher({source:/invoice_row/,tests:/billing|migrate/})
    assert.equal(match("src/jobs.ts","billing",false),false)
    assert.equal(match("src/helper.ts","INSERT INTO invoice_row",false),true)
    assert.equal(match("tests/billing.spec.ts","",true),true)
    assert.equal(match("tests/db.spec.ts","migrate()",true),true)
    assert.equal(match("tests/db.spec.ts","invoice_row",true),true)
    assert.equal(domainMatcher(/billing/)("src/jobs.ts","billing",false),true)
    assert.equal(domainMatcher({source:/a/,tests:/b/g}),null)
    assert.equal(domainMatcher({source:/a/}),null)
})

test("Область БД — проект может добавить связи по коду, неопределённость сохраняет проверку", async () => {
    const {domainMatcher}=await import("./regress.mjs")
    const rule={source:/table_a/,tests:/suite_b/,extra:(_file,text)=>text==="safe"?false:undefined}
    assert.equal(domainMatcher(rule)("src/helper.ts","safe",false),false)
    assert.equal(domainMatcher(rule)("src/helper.ts","unknown",false),true)
    assert.equal(domainMatcher(rule)("suite_b.spec.ts","safe",true),true)
    assert.equal(domainMatcher({...rule,extra:"x"}),null)
})
