import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

test("пульт загружается с открытым вопросом и показывает причину остановки",async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"completion-http-"))
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    process.env.DASH_DATA=dir
    process.env.DASH_DRY="1"
    await import("./wiring.mjs")
    const {api}=await import("./http.mjs")
    const {settings}=await import("./config.mjs")
    const {S}=await import("./state.mjs")
    const slot={kind:"slot",tag:"Т1",key:"slot-a",wave:"wv-0001",hasCode:true,exists:true,stages:[],verdict:{},path:dir}
    const {TREES}=await import("./trees.mjs")
    TREES.push(slot)
    S.jobs=[]
    Object.assign(S,{testReqs:{},relaySent:[],agentSessions:{},summaries:{},trains:{},manual:{},mergeWait:{waits:{}},buildStamps:{}})
    S.snap={trees:[slot],pl:{},at:Date.now()}
    S.inbox=[{id:"q",kind:"ownerq",tree:slot.key,wave:"WV-0001",text:"Вопрос",at:Date.now()}]
    settings.stagingSlots=[slot.key]
    let body
    await api({method:"GET",headers:{}},{writeHead:code=>assert.equal(code,200),end:data=>{body=JSON.parse(data)}},new URL("http://localhost/api/state"))
    assert.equal(body.trees[0].completion.action,"owner")
    assert.match(body.trees[0].next.text,/ответ владельца/)
})
