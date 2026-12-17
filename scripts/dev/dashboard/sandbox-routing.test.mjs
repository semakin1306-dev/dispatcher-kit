import test from "node:test"
import assert from "node:assert/strict"
import {TREES} from "./trees.mjs"
import {TASKS} from "./tasks.mjs"
import {enqueue,placeOpts} from "./runner.mjs"
test("Изолированный слот не ждёт удалённой машины, а обычная очередь сохраняет настройки", t=>{
 const prev=process.env.DASH_FACTORY
 const slot={kind:"slot",key:"lab-test-only"}
 TREES.push(slot)
 t.after(()=>{TREES.splice(TREES.indexOf(slot),1);if(prev===undefined)delete process.env.DASH_FACTORY;else process.env.DASH_FACTORY=prev})
 const row={tree:slot.key,task:Object.keys(TASKS)[0],lane:"main"}
 process.env.DASH_FACTORY="1"
 assert.deepEqual(placeOpts(row).only,["local"])
 assert.throws(()=>enqueue({treeKey:row.tree,taskId:row.task,extra:{targetMachine:"away"}}),/локально/)
 assert.throws(()=>enqueue({treeKey:row.tree,taskId:row.task,extra:{only:["away"]}}),/локально/)
 assert.equal(placeOpts({...row,tree:"orchestrator-staging"}).only,null)
 process.env.DASH_FACTORY=""
 assert.equal(placeOpts(row).only,null)
})
