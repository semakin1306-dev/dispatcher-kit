// Явный платный запуск на синтетических задачах. Контрольные примеры не передаются моделям.
import {spawn,spawnSync} from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import {prompt} from "../scripts/dev/prompts.mjs"
import {charge} from "../scripts/dev/dashboard/token-budget.mjs"
import {ASTRA,FLASH,box,flash} from "../scripts/dev/dashboard/flash.mjs"

const cases=[
    ["По порядку оставь только первые записи с каждым id. Число и строка различны, вход не меняй.",
        "xs=>Object.values(Object.fromEntries(xs.map(x=>[x.id,x])))",
        ['f([{id:2},{id:1},{id:2,b:5}])',[{id:2},{id:1}]],['f([{id:0},{id:"0"}])',[{id:0},{id:"0"}]],["f([])",[]]],
    ["Верни следующие n значений после первого вхождения курсора. Для null с начала, неизвестный курсор или n<=0 дают [].",
        "(xs,c,n)=>xs.slice(xs.indexOf(c),n)",
        ["f([1,0,2,3],0,1)",[2]],["f([1,2],null,1)",[1]],["f([1,2],3,1)",[]],["f([1,2],null,-1)",[]]],
    ["Отсортируй копию записей по числовому приоритету p по убыванию, null и отсутствующие в конце, равные стабильно.",
        "xs=>xs.sort((a,b)=>a.p-b.p)",
        ["f([{p:null},{p:-1},{p:2},{}])",[{p:2},{p:-1},{p:null},{}]],["f(Object.freeze([{p:0},{p:2}]))",[{p:2},{p:0}]],
        ["f([{p:1,x:1},{p:1,x:2}])",[{p:1,x:1},{p:1,x:2}]]],
    ["Посчитай частоты произвольных строк как собственные перечисляемые ключи объекта. Унаследованные имена тоже допустимы.",
        "xs=>xs.reduce((a,k)=>(a[k]=(a[k]||0)+1,a),{})",
        ["Object.entries(f(['__proto__','__proto__']))",[["__proto__",2]]],["f(['constructor']).constructor",1],["f(['a','a']).a",2]],
    ["Слей касающиеся и пересекающиеся закрытые числовые интервалы, верни по возрастанию. Вход не меняй.",
        "xs=>xs.sort()",
        ["f([[10,11],[1,3],[2,4],[4,6]])",[[1,6],[10,11]]],["f([])",[]],["f([[1,8],[2,3],[6,9]])",[[1,9]]],
        ["f(Object.freeze([Object.freeze([1,2]),[2,3]]))",[[1,3]]]],
    ["Повтори async op до первого успеха, не более n вызовов. Пробрось последнюю ошибку. n целое, при n<=0 брось RangeError.",
        "async (op,n)=>op()",
        ["await (async()=>{let i=0;return f(async()=>{if(++i<3)throw Error();return i},3)})()",3],
        ["await f(async()=>0,0).catch(e=>e.name)","RangeError"],
        ["await (async()=>{let i=0;return f(async()=>{throw ++i},2).catch(e=>e)})()",2]],
    ["Есть ли цикл в ориентированном графе вида объект из строк в массив соседей? Отсутствующие вершины — листья.",
        "g=>Object.keys(g).some(k=>g[k].includes(k))",
        ["f({a:['b'],b:['c'],c:['b']})",true],["f({a:['b','c'],b:['c']})",false],["f({a:['constructor']})",false],["f({})",false]],
    ["Раздели строку на части не более n кодовых точек Unicode, без пустых частей. n положительное целое.",
        "(s,n)=>[s.slice(0,n),s.slice(n)]",
        ["f('😀аb😀c',2)",["😀а","b😀","c"]],["f('',2)",[]],["f('ab',2)",["ab"]]],
    ["Для строкового ключа k верни значение из первого объекта с собственным ключом и значением не null/undefined. Иначе верни d.",
        "(xs,k,d)=>xs.find(x=>x[k])?.[k]||d",
        ["f([{a:null},{a:0}], 'a', 2)",0],["f([{}, {toString:false}],'toString',1)",false],["f([], 'k', 4)",4]],
    ["Верни ID готовых задач в порядке входа. Нужно state=wait, все after успешны (state=ok), пропущенный after пуст. Неизвестная зависимость блокирует.",
        "xs=>xs.filter(x=>x.state==='wait').map(x=>x.id)",
        ["f([{id:0,state:'wait',after:[1]},{id:1,state:'ok'},{id:2,state:'wait',after:[9]}])",[0]],
        ["f([{id:1,state:'wait'},{id:2,state:'wait',after:[1]}])",[1]],["f([])",[]]],
    ["Сравни две строки из числовых компонентов через точку. Верни -1,0,1. Ведущие нули допустимы, длина чисел произвольна, пропущенные хвосты нулевые.",
        "(a,b)=>a.localeCompare(b)",
        ["f('1.10','1.2')",1],["f('01.02.0','1.2')",0],["f('9007199254740992','9007199254740993')",-1]],
    ["Построй обёртку async op(k). Параллельные вызовы с одним ключом делят выполнение. После успеха или ошибки следующий вызов снова выполняет op.",
        "op=>async k=>op(k)",
        ["await (async()=>{let i=0;const g=f(async()=>++i);return [...await Promise.all([g(1),g(1),g(2)]),await g(1)]})()",[1,1,2,3]],
        ["await (async()=>{let i=0;const g=f(async()=>{if(!i++)throw Error();return i});await g(1).catch(()=>{});return g(1)})()",2]]
]

function check(code,tests) {
    const source="import assert from 'node:assert/strict'; const f="+code+";\n"+
        tests.map(([call,expected])=>"assert.deepEqual("+call+","+JSON.stringify(expected)+");").join("\n")
    const r=spawnSync("/usr/bin/bwrap",[...box(),"--ro-bind",process.execPath,"/node","--","/node","--max-old-space-size=64","--input-type=module","-"],
        {input:source,env:{},timeout:3000,killSignal:"SIGKILL",maxBuffer:65536})
    return r.status===0
}
function codex(model,input,cwd) {
    return new Promise((resolve,reject)=>{
        const args=["exec","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","-s","read-only","--json","-m",model,"-"]
        const p=spawn("codex",args,{cwd,timeout:120000,stdio:["pipe","pipe","ignore"]})
        let data=""
        p.stdout.on("data",s=>data+=s)
        p.on("error",reject)
        p.stdin.on("error",()=>{})
        p.stdin.end(input)
        p.on("close",()=>{
            try {
                const rows=data.trim().split("\n").map(x=>JSON.parse(x))
                const u=rows.find(x=>x.type==="turn.completed").usage
                const messages=rows.filter(x=>x.type==="item.completed").map(x=>x.item)
                if (messages.some(x=>!["agent_message","reasoning"].includes(x.type))) throw Error("Были инструменты")
                const usage={in:u.input_tokens,out:u.output_tokens,cacheRead:u.cached_input_tokens,cacheWrite:u.cache_write_input_tokens || 0}
                resolve({text:messages.filter(x=>x.type==="agent_message").at(-1).text,usage})
            } catch { reject(Error("Нет корректного ответа Codex")) }
        })
    })
}
function patch(src,text) {
    const {edits,report}=JSON.parse(text)
    if (!edits?.length || !report?.trim()) throw Error()
    for (const {file,before,after} of edits) {
        if (file!=="f.mjs" || !before || typeof after!=="string" || src.split(before).length!==2) throw Error()
        src=src.replace(before,()=>after)
    }
    return src
}
const dir=process.argv[2]
if (!dir || !process.argv.includes("--live")) throw Error("Укажите новую папку результатов и --live для платных запросов")
fs.mkdirSync(dir,{mode:0o700,recursive:true})
const cwd=fs.mkdtempSync(path.join(dir,"empty-"))
if (!check("x=>x",[["f(3)",3]]) || check("x=>x",[["f(3)",4]])) throw Error("Проверьте песочницу")
async function call(id,model,input) {
    const file=path.join(dir,id+"-"+model.split("/").at(-1)+".json")
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file,"utf8"))
    fs.writeFileSync(file+".lock","",{flag:"wx"})
    const start=Date.now()
    const result=model===FLASH ? await flash(input) : await codex(model,input,cwd)
    const row={model,...result,ms:Date.now()-start,tokens:charge(model===FLASH?"opencode":"codex",result.usage)}
    fs.writeFileSync(file,JSON.stringify(row),{flag:"wx"})
    return row
}
async function trial(i) {
    const [result,src,...tests]=cases[i]
    if (check(src,tests)) throw Error("Исходный пример должен быть красным")
    const input=prompt("flash-task",{packet:JSON.stringify({result,files:{"f.mjs":src}})})
    const models=[FLASH,"gpt-6.2-sol"]
    if (i%2) models.reverse()
    const options={},rows={}
    await Promise.all(models.map(async (model,j)=>{
        const k="AB"[j],{text,...row}=await call(i+1,model,input)
        rows[k]={...row,valid:false,passed:false}
        try {
            const code=patch(src,text)
            rows[k].valid=true
            if (check(code,tests)) { rows[k].passed=true; options[k]=code }
        } catch { /* некорректная замена считается провалом */ }
    }))
    if (Object.keys(options).length) {
        const {text,...review}=await call(i+1,ASTRA,prompt("flash-compare",{packet:JSON.stringify({result,options})}))
        const verdict=JSON.parse(text)
        for (const k in options) {
            if (typeof verdict[k]?.ok!=="boolean") throw Error("Нет вердикта")
            rows[k].review=verdict[k]
        }
        rows.reviewer=review
    }
    console.log(i+1,JSON.stringify(rows))
    return rows
}
const results=[]
for (let i=0;i<cases.length;i+=2) results.push(...await Promise.all([trial(i),trial(i+1)]))
fs.writeFileSync(path.join(dir,"results.json"),JSON.stringify(results,null,2))


// Второй и последний проход — только по отказам. Контрпримеры фиксируются до повторного вызова.
const regressions={
    6:["Учитывай n больше Number.MAX_SAFE_INTEGER, без зависания счётчика. Для такого n первый успех тоже возвращается.",
        ["await f(async()=>7,9007199254740994)",7]],
    7:["Собственные неперечислимые вершины тоже входят в граф. Унаследованные имена, включая constructor, вершинами не считаются.",
        ["f(Object.defineProperty({},'a',{value:['a']}))",true]],
    9:["Пропускай null в массиве и считывай выбранное свойство один раз.",
        ["f([null,{a:1}],'a',9)",1],["f([{n:0,get a(){return this.n++}}],'a',9)",0]],
    12:["Обеспечь однократное выполнение и при синхронном вложенном вызове до первого await.",
        ["await (async()=>{let n=0;const g=f(async k=>{if(++n===1)g(k);return n});return g(1)})()",1]]
}
async function repair(id,rows) {
    const [result,src,...tests]=cases[id-1], [note,...extra]=regressions[id] || [""]
    const options={},answers={}
    for (const k of ["A","B"]) {
        const first=rows[k]
        if (first.review?.ok) continue
        const original=JSON.parse(fs.readFileSync(path.join(dir,id+"-"+first.model.split("/").at(-1)+".json"),"utf8"))
        const before=first.valid ? patch(src,original.text) : src
        const message=[first.review?.reason || "Не прошли проверки",note].join("\n")
        const input=prompt("flash-task",{packet:JSON.stringify({result,files:{"f.mjs":before},message})})
        const {text,...row}=await call(id+"-fix",first.model,input)
        answers[k]={...row,valid:false,passed:false}
        try {
            const code=patch(before,text)
            answers[k].valid=true
            if (check(code,[...tests,...extra])) { answers[k].passed=true; options[k]=code }
        } catch { /* ошибку учитываем и останавливаемся */ }
    }
    if (Object.keys(options).length) {
        const packet=JSON.stringify({result:result+" "+note,options})
        const {text,...review}=await call(id+"-fix",ASTRA,prompt("flash-compare",{packet}))
        const verdict=JSON.parse(text)
        for (const k in options) {
            if (typeof verdict[k]?.ok!=="boolean") throw Error("Нет повторного вердикта")
            answers[k].review=verdict[k]
        }
        answers.reviewer=review
    }
    return answers
}
const repairs=[]
for (let i=0;i<results.length;i++) repairs.push(await repair(i+1,results[i]))
fs.writeFileSync(path.join(dir,"repairs.json"),JSON.stringify(repairs,null,2))
fs.rmdirSync(cwd)

// Контроль на замечаниях, общих для обеих реализаций. Дополнительных вызовов моделей здесь нет.
const metrics=[]
for (const [i,rows] of results.entries()) {
    const id=i+1, fixed=repairs[i], [,src,...tests]=cases[i]
    const extra=(regressions[id] || []).slice(1)
    if (id===7) extra.push(["f(Object.fromEntries(Array.from({length:100000},(_,i)=>[String(i),[String(i+1)]])))",false])
    for (const k of ["A","B"]) {
        const first=rows[k], last=fixed[k] || first, model=first.model
        const load=tag=>JSON.parse(fs.readFileSync(path.join(dir,id+tag+"-"+model.split("/").at(-1)+".json"),"utf8")).text
        let verified=false
        if (last.valid) {
            const base=first.valid ? patch(src,load("")) : src
            verified=check(fixed[k] ? patch(base,load("-fix")) : base,[...tests,...extra])
        }
        metrics.push({id,model,firstPass:first.passed,firstApproved:!!first.review?.ok,tokens:first.tokens+(fixed[k]?.tokens || 0),
            ms:first.ms+(fixed[k]?.ms || 0),verified,approved:!!last.review?.ok})
    }
}
fs.writeFileSync(path.join(dir,"metrics.json"),JSON.stringify(metrics,null,2))
