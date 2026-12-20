import {test} from "node:test"
import assert from "node:assert/strict"
import {createOrchStart} from "./orch-start.mjs"

const epic = () => ({id:"demo",slots:[{tag:"Т1",slot:"slot1",wagons:[{wave:"WV-0001"}]}]})
function fixture(list,overrides={}) {
  const calls=[], events=[]
  const scan=createOrchStart({list:()=>list,ensure:async id=>({id}),blocked:()=>false,send:(a,text)=>calls.push([a.id,text]),log:(name,row)=>events.push([name,row]),...overrides})
  return {scan,calls,events}
}
test("Открытые эпики при загрузке, просмотр и изменения названия не расходуют ход",async()=>{
  const e=epic(), f=fixture([e])
  await f.scan();e.title="Изменение";await f.scan()
  assert.equal(f.calls.length,0)
})
test("Первый слот нового эпика запускает один раз и передаёт пути планов",async()=>{
  const list=[],f=fixture(list)
  list.push({id:"demo",slots:[]});await f.scan()
  assert.equal(f.calls.length,0)
  list[0]=epic()
  await Promise.all([f.scan(),f.scan()])
  assert.equal(f.calls.length,1)
  for(const name of ["MASTER-demo.md","_EPIC-demo.md","Т1","WV-0001"])assert(f.calls[0][1].includes(name))
})
test("Снятие паузы даёт один ход, занятый оркестратор получает его после освобождения",async()=>{
  const e=epic(),agent={busy:true},f=fixture([e],{ensure:async()=>agent})
  e.pausedAt="now";await f.scan();delete e.pausedAt;await f.scan()
  assert.equal(f.calls.length,0)
  agent.busy=false;await f.scan();await f.scan()
  assert.equal(f.calls.length,1)
  assert.equal(f.events[0][1].reason,"resume")
})
test("Пауза и закрытие во время запуска отменяют выдачу",async()=>{
  for(const close of [false,true]){
    const list=[],f=fixture(list,{ensure:async()=>{if(close) list.pop();else list[0].pausedAt="now";return {}}})
    list.push(epic());await f.scan();await f.scan()
    assert.equal(f.calls.length,0)
  }
})
test("Во время перезапуска запуск отложен, при ошибке повтор не чаще раза в минуту",async()=>{
  const list=[];let fail=true,block=true,t=0
  const f=fixture(list,{now:()=>t,blocked:()=>block,ensure:async()=>{if(fail)throw Error("недоступно");return {}}})
  list.push(epic());await f.scan();assert.equal(f.events.length,0)
  block=false;await f.scan();fail=false;await f.scan()
  assert.equal(f.calls.length,0);assert.equal(f.events.length,1)
  t=60000;await f.scan();assert.equal(f.calls.length,1)
})
test("массовый запуск делит подготовку по эпику, не делает ход и допускает восстановление",async()=>{
  const {prepareSessions}=await import("./orch-start.mjs")
  const opened=[], events=[]
  let paused=true, fail=true
  const prepare=prepareSessions({blocked:()=>paused,log:name=>events.push(name),ensure:async key=>{
    opened.push(key)
    return {rt:{sessionReady:async()=>{if(fail)throw Error("нет связи")},send:()=>assert.fail("лишний ход")}}
  }})
  await prepare("a")
  assert.equal(opened.length,0)
  paused=false
  await Promise.all([prepare("a"),prepare("a")])
  fail=false
  await Promise.all([prepare("a"),prepare("b"),prepare("a")])
  assert.deepEqual(opened,["a","a","b"])
  assert.deepEqual(events,["orch.prepare.failed","orch.prepared","orch.prepared"])
})
