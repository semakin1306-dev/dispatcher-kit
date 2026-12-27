import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {freezeTree} from "./audit-tree.mjs"
import {snapshotDelta} from "./audit-delta.mjs"
import {FLASH} from "./flash.mjs"
import {reviewDeltas,screenPacket} from "./flash-review.mjs"

async function snapshots(t) {
    const data=fs.mkdtempSync(path.join(os.tmpdir(),"flash-surround-")),root=path.join(data,"src")
    t.after(()=>fs.rmSync(data,{recursive:true,force:true}))
    fs.mkdirSync(root)
    execFileSync("git",["init","-q"],{cwd:root})
    const write=(file,body)=>fs.writeFileSync(path.join(root,file),body)
    const file="check.spec.ts",other="earlier.ts",files=[file,other]
    const rows=Array.from({length:590},(_,i)=>"const field"+(i+1)+" = true")
    rows[524]="expect(save(disabled)).toBeNull()"
    rows[534]="expect(save(enabled)).toBeUndefined()"
    write(file,rows.join("\n"))
    write(other,"const unchanged = true\n")
    write("outside.ts","за пределами проверки")
    const scope="scope",base="base",old=await freezeTree(data,root,scope,base)
    rows[534]="expect(save(enabled)).toBe(true)"
    write(file,rows.join("\n"))
    const frozen=await freezeTree(data,root,scope,base)
    write(file,"изменено после заморозки")
    const previous={id:"j1",status:"fail",requiresFlash:true,flashOnly:true,reviewScope:scope,fpStart:"one",fpEnd:"one",
        review:{verdict:"ВОПРОСЫ",votes:[{name:"F",model:FLASH}]},flashGate:{model:FLASH,scope,snapshot:old.id,status:"red"},
        audit:{id:old.id,strict:true,base,content:old.content}}
    const reviewCards=[other,"outside.ts","../outside.ts"].map(file=>({file,line:1,status:"open",severity:"blocking"}))
    const {flash}=await reviewDeltas([previous],{frozen,base,scope,files,reviewCards})
    return {frozen,old,root,request:{files,plan:"план",packets:[{block:rows.join("\n")}],repeat:flash,reviewCards}}
}

test("повтор Flash показывает отрицательный тест за пределами диффа и прежнее место только из проверенной копии",async t=>{
    const {request}=await snapshots(t)
    const {input,fullChars}=screenPacket(request)
    const packet=JSON.parse(input.split("\n").at(-1))
    assert.match(packet.changes[0],/save\(enabled\)/)
    assert.doesNotMatch(packet.changes[0],/save\(disabled\)/)
    const region=packet.nearby.find(p=>p.file==="check.spec.ts" && p.from<=525 && p.to>=525)
    assert.equal(region.text.split("\n")[525-region.from],"expect(save(disabled)).toBeNull()")
    assert.match(JSON.stringify(packet.nearby),/const unchanged = true/)
    assert.doesNotMatch(JSON.stringify(packet.nearby),/save\(enabled\)|изменено после|за пределами|field490/)
    assert.ok(input.length<fullChars)
})

test("при нехватке места остаётся целый патч, даже когда предыдущий запрос был короче полного на один знак",async t=>{
    const {request}=await snapshots(t)
    const short={...request,repeat:{...request.repeat,nearby:[]}}
    const base=screenPacket(short)
    const gap=base.fullChars-base.input.length-1
    const narrow={...request,packets:[{block:"x".repeat(JSON.stringify(request.packets[0].block).length-2-gap)}]}
    const packet=screenPacket(narrow)
    assert.equal(packet.fullChars,base.input.length+1)
    assert.equal(packet.input,base.input)
})

test("подмена неизменённого файла между проверкой и чтением контекста останавливает пакет",async t=>{
    const {old,frozen}=await snapshots(t)
    const file="earlier.ts",src=path.join(frozen.dir,file)
    await assert.rejects(snapshotDelta(frozen,old.content,{strict:true,inspect:async(patch,read)=>{
        fs.chmodSync(src,0o600)
        fs.writeFileSync(src,"изменено после проверки")
        await read(file,1000)
    }}),/Снимок изменился/)
})

test("маска действует до нарезки, а бинарные, закрытые и посторонние пути не попадают в запрос",async()=>{
    const {flashContext}=await import("./flash-context.mjs")
    const key="PRIVATE"+" KEY-----"
    const rows=["-----BEGIN DEMO "+key,...Array(39).fill("содержимое закрытого блока"),"-----END DEMO "+key,
        'const password = "скрываемый пароль"',"проверка после закрытого блока"]
    const files=["unit.ts","binary.ts","bad.ts","../pass.ts","/pass.ts","a/../pass.ts",".env","c:\\pass.ts",".git/config"]
    const cards=[...files,"unlisted.ts"].map(file=>({file,line:42,status:"open",severity:"blocking"}))
    const read=[]
    const nearby=await flashContext("",files,cards,file=>{
        read.push(file)
        if (file==="binary.ts") return Buffer.from("двоичный\x00")
        if (file==="bad.ts") return Buffer.from([255,254,1])
        return Buffer.from(rows.join("\r\n"))
    })
    assert.deepEqual(read,["unit.ts","binary.ts","bad.ts"])
    assert.equal(nearby.length,1)
    const [region]=nearby
    assert.ok(region.from>1)
    assert.equal(region.text.split("\n")[43-region.from],rows[42])
    assert.doesNotMatch(region.text,/содержимое|скрываемый|двоичный/)
})

test("симлинк вместо соседнего файла после проверки манифеста останавливает повтор",{skip:process.platform==="win32"},async t=>{
    const {old,frozen,root}=await snapshots(t)
    const file="earlier.ts",src=path.join(frozen.dir,file)
    await assert.rejects(snapshotDelta(frozen,old.content,{strict:true,inspect:async(patch,read)=>{
        fs.unlinkSync(src)
        fs.symlinkSync(path.join(root,file),src)
        await read(file,1000)
    }}),/Снимок изменился/)
})

test("даже с экранированным текстом и сотнями фрагментов выдержки занимают не более 16 384 знаков",()=>{
    const text='значение "\\перенос"\n'.repeat(10)
    const nearby=Array.from({length:400},(_,i)=>({file:"x.ts",from:i*10+1,to:i*10+10,text}))
    const req={plan:"волна",files:["x.ts"],packets:[{block:"x".repeat(90000)}]}
    const patch="diff --git a/x.ts b/x.ts\n+новая строка"
    const base=screenPacket({...req,repeat:{patch}})
    assert.equal(screenPacket({...req,files:["y.ts"],repeat:{patch,nearby}}).input,screenPacket({...req,files:["y.ts"],repeat:{patch}}).input)
    const full=screenPacket({...req,repeat:{patch,nearby}})
    const added=full.input.length-base.input.length
    assert.ok(added>0 && added<=16384)
    const large={...req,plan:"x".repeat(359000-base.input.length)}
    const limited=screenPacket({...large,repeat:{patch,nearby}})
    assert.ok(limited.input.length<=360000 && limited.input.length<limited.fullChars)
    assert.equal(JSON.parse(limited.input.split("\n").at(-1)).changes[0],patch)
})
