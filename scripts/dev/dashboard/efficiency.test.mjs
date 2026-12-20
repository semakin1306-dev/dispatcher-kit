import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {buildDecision,priority,history,slowJobs,recentFailure,scenario,summarize} from "./efficiency.mjs"
import {scenarioCards,scenarioState,collect,reports,saveReports} from "./efficiency-store.mjs"
function dir(t){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),"economy-"))
 t.after(()=>fs.rmSync(d,{recursive:true,force:true}))
 return d
}
test("Один снимок требует одну актуальную сборку",()=>{
 const tree={key:"a",buildNeeded:true}
 const check=j=>buildDecision(tree,"a",{fp:"b"},j?[{tree:"a",task:"build",...j}]:[])
 assert.equal(check(),"build")
 for(const status of ["queued","waiting","running"]) assert.equal(check({status}),"pending")
 assert.equal(check({status:"fail",fpStart:"a"}),"failed")
 assert.equal(check({status:"fail",fpStart:"c"}),"build")
 assert.equal(buildDecision(tree,"a",{fp:"a"},[]),"ready")
 assert.equal(buildDecision({buildNeeded:false},"a",null,[]),"ready")
})
test("Объединение инфраструктурного отказа учитывает код, ввод и срок",()=>{
 const j={tree:"t",task:"x",input:"a",fpStart:"c",fpEnd:"c",status:"fail",endedAt:10,envFail:"disk"}
 const get=(i,f,n)=>recentFailure([j],"t","x",i,f,n)
 assert.equal(get("a","c",100),j)
 assert.equal(get("a","new",100),null)
 assert.equal(get("b","c",100),null)
 assert.equal(get("a","c",60010),null)
 j.envFail=null
 assert.equal(get("a","c",100),null)
})
test("Старая длинная задача перестаёт уступать коротким. Молчание не отменяет задачу",()=>{
 const a={status:"queued",queuedAt:1,input:"a|b|c"},b={status:"running",startedAt:1,lastOutAt:2}
 assert(priority(a,61000)<priority({...a,queuedAt:60000,input:"x"},61000))
 assert.equal(slowJobs([a,b],61000).length,1)
 assert.equal(slowJobs([a,b],310000).length,2)
 assert.equal(b.status,"running")
})
test("Сценарий волны читается из плана без записи и подтверждения",t=>{
 const d=dir(t),file=path.join(d,"plan"),tree={kind:"slot",key:"p",epic:"demo-proof"}
 const value={actor:"Гость",input:"Файл",action:"Импорт",result:"Две строки"}
 const set=()=>fs.writeFileSync(file,"```dispatcher-scenario\n"+JSON.stringify(value)+"\n```")
 const state=()=>scenarioState(tree,"WV-0001",file)
 set()
 assert.equal(scenario("ошибка"),null)
 assert.deepEqual(state(),{key:tree.key,epic:tree.epic,wave:"WV-0001",body:value})
 value.result="Три строки";set()
 assert.equal(state().body.result,value.result)
 assert.equal(scenarioState(tree,"WV-0001",null).body,null)
 assert.equal(fs.existsSync(path.join(d,"scenarios")),false)
})
test("Память ревью не выдаёт открытый дефект за исправленный",()=>{
 const f={file:"a",defect:"повтор",confirmed:true}
 const j={id:"j1",review:{rechecked:[f]}}
 assert.equal(history([j,j],[]).length,1)
 assert.equal(history([j],[f]).length,0)
})
test("Учитываем кеш один раз, повторы и очередь. Отклонённая волна не засчитывается",async t=>{
 const d=dir(t),id="demo"
 const events=[{type:"job.start",at:1},
   {at:2,type:"agent.turn",runtime:"codex",in:10,cr:7,out:2,sec:3},
   {at:3,type:"agent.service",runtime:"codex",in:4},
   {at:4,type:"accept.verdict",wave:"a",verdict:"accepted"},
   {at:5,type:"accept.verdict",wave:"a",verdict:"rejected"},
   {at:6,type:"efficiency.dist",decision:"pending"}]
 const lines=a=>a.map(e=>JSON.stringify({...e,epic:id})).join("\n")
 fs.writeFileSync(path.join(d,"events.jsonl"),lines(events))
 const j={id:"j",status:"ok",queuedAt:1,startedAt:3}
 fs.writeFileSync(path.join(d,"runs.jsonl"),lines([j,j]))
 const [r]=await collect(d,[{id}])
 assert.deepEqual([r.turns,r.service,r.tokens,r.fresh,r.waves,r.queued,r.coalesced],[1,1,16,9,0,1,1])
 saveReports(d,[r]);assert.equal(reports(d)[0].tokens,16)
 assert.equal(summarize(id,events,[],0,2).tokens,12)
})
test("Поезд до выдачи показывает планы только для чтения, после выдачи доступен один сценарий",()=>{
 const tree={train:true,wagons:[{wave:"WV-1380"},{wave:"WV-1381"}]}
 const read=wave=>({wave})
 const preview=scenarioCards(tree,read(""),read,true)
 assert.equal(preview.length,2)
 assert(preview.every(s=>s.preview&&s.paused&&s.wave))
 const cards=scenarioCards(tree,read("WV-1381"),read,false)
 assert.deepEqual(cards.filter(s=>!s.preview),[{wave:"WV-1381",paused:false}])
 assert.deepEqual(scenarioCards(tree,null,read,false),[])
})
test("проверка с обязательной сборкой ждёт её даже без флага buildNeeded",()=>{
 const tree={key:"a",buildNeeded:false,proofChecks:[{task:"build",state:"none"}]}
 assert.equal(buildDecision(tree,"a",null,[]),"build")
 assert.equal(buildDecision(tree,"a",null,[{tree:"a",task:"build",status:"running"}]),"pending")
})
