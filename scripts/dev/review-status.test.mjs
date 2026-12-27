import {test} from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {fileURLToPath} from "node:url"
import {execFileSync} from "node:child_process"

test("ожидание перезапуска не засчитывается как завершённое ревью или повтор", t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"review-status-"))
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    const now=Date.now()
    const rows=[
        {id:"j1",status:"interrupted",endedAt:now-60000},
        {id:"j2",status:"fail",startedAt:now-60000,endedAt:now,review:{verdict:"ВОПРОСЫ"}},
        {id:"j3",status:"queued"},
    ].map(j=>JSON.stringify({...j,task:"review",tree:"slot",queuedAt:now-600000}))
    fs.writeFileSync(path.join(dir,"runs.jsonl"),rows.join("\n")+"\n")
    const run=(...args)=>execFileSync(process.execPath,[fileURLToPath(new URL("./review-status.mjs",import.meta.url)),...args],
        {encoding:"utf8",env:{...process.env,DASH_DATA:dir,DASH_URL:"http://127.0.0.1:1"}})
    const report=JSON.parse(run("--json"))
    assert.equal(report.summary.done,1)
    assert.equal(report.summary.noVerdict,0)
    assert.equal(report.summary.reworkTrees,0)
    assert.equal(report.summary.maxMin,1)
    assert.deepEqual(report.notStarted.map(x=>x.id),["j1"])
    assert.equal(report.current[0].status,"queued")
    assert.match(run(),/j3 slot · в очереди/)
})
