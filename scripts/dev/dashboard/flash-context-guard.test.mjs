import test from "node:test"
import assert from "node:assert/strict"
import {flashReviewContext,excerpt} from "./flash-context-guard.mjs"

const file="src/a.js", other="src/b.js", task={windows:{[file]:["начало"]}}
const card=(fields={})=>({id:"rc-j1-0",severity:"blocking",status:"open",file,line:80,...fields})
const line=n=>"строка "+n+" "+".".repeat(80)
const rows=n=>Array.from({length:n},(_,i)=>line(i+1))

test("недоступный исходник останавливает выдачу до вызова, заметка в разрешённом файле не подменяет блокер",()=>{
    const cards=[card(),card({id:"rc-j1-1",file:other,severity:"note"})]
    assert.throws(()=>flashReviewContext(cards,[other]),{code:"FLASH_REVIEW_SCOPE",message:/rc-j1-0 src\/a\.js:80/})
    assert.equal(flashReviewContext([cards[1],card({status:"closed"})],[file]).size,0)
    assert.equal(flashReviewContext().size,0)
})

test("неполный адрес и смешанное ревью не останавливают полезную работу",()=>{
    for (const fields of [{line:0},{line:undefined},{line:-1},{file:""},{file:"../src/b.js"}])
        assert.equal(flashReviewContext([card(),card(fields)],[other]).size,0)
    const result=flashReviewContext([card(),card({file:other,line:12,lineEnd:14,id:"rc-j1-1"})],[other])
    assert.deepEqual([...result],[[other,[{line:12,lineEnd:14}]]])
})

test("ссылки прежнего замечания помогают найти место только в уже выданном файле",()=>{
    const related=[{file:other,line:24},{file:"невидимый.js",line:7}]
    const c=card({related})
    assert.deepEqual([...flashReviewContext([c],[other])],[[other,[{line:24,lineEnd:24}]]])
    assert.throws(()=>flashReviewContext([c],["тест.js"]),{code:"FLASH_REVIEW_SCOPE"})
    assert.equal(flashReviewContext([card({severity:"note",related})],[other]).size,0)
})

test("арбитраж с доказательствами для всех замечаний доступен без правки исходников",()=>{
    const dispute={items:[{id:"rc-j1-0",refs:["rule"]}],sources:[{id:"rule",file,text:"правило"}],checks:[{task:"test"}]}
    assert.equal(flashReviewContext([card()],[other],dispute).size,0)
    for (const bad of [{},{...dispute,sources:[]},{...dispute,sources:[{id:"rule",file:other}]}])
        assert.throws(()=>flashReviewContext([card()],[other],bad),{code:"FLASH_REVIEW_SCOPE"})
    assert.throws(()=>flashReviewContext([card(),card({id:"rc-j1-2"})],[other],dispute),{code:"FLASH_REVIEW_SCOPE"})
})

test("план сохраняет исходный ориентир, замечание открывает недостающие строки вместе с соседями",()=>{
    const src=rows(160)
    src[0]="начало"
    src[79]="const token = 'скрыто'"
    const text=src.join("\r\n")
    const issues=flashReviewContext([card({lineEnd:86}),card({line:81})],[file]).get(file)
    const original=excerpt(file,text,task,false)
    assert.equal(original.length,1)
    const parts=excerpt(file,text,task,false,issues)
    assert.equal(parts.length,2)
    assert.equal(parts[0],original[0])
    assert.ok(parts[1].includes([line(79),"const token = ***",line(81)].join("\r\n")))
    assert.ok(parts[1].includes(line(87)))
    assert.doesNotMatch(parts.join(""),/скрыто|строка 145 /)
    assert.throws(()=>excerpt(file,text,{},false,issues),/безопасные фрагменты/)
    assert.throws(()=>excerpt(file,text,{windows:{[file]:["потерянный"]}},false,issues),/ориентир/)
    assert.equal(excerpt(file,null,task,false,issues),null)
})

test("длинный диапазон даёт окна на обеих границах без передачи всего файла",()=>{
    const src=rows(5000)
    src[0]="начало"
    const text=src.join("\n")
    const spans=[{line:1,lineEnd:5000},{line:1},{line:5001},{line:Number.MAX_SAFE_INTEGER}]
    const parts=excerpt(file,text,task,false,spans)
    assert.equal(parts.length,2)
    assert.match(parts[0],/^начало/)
    assert.ok(parts[1].endsWith(line(5000)))
    assert.ok(parts.join("").length<text.length/10)
    const short=excerpt(file,text,task,true,spans)
    assert.ok(short[0].length<parts[0].length)
    assert.ok(short[1].length<parts[1].length)
})

test("часть секрета с началом вне нового окна не попадает в пакет",()=>{
    const src=rows(160)
    src[0]="начало"
    src[49]="-----BEGIN "+"PRIVATE KEY-----"
    src[105]="-----END PRIVATE KEY-----"
    assert.throws(()=>excerpt(file,src.join("\n"),task,false,[{line:80}]),/безопасные фрагменты/)
})
