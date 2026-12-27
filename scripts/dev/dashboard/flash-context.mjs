// Дополняем короткий патч соседними строками текущего снимка. Список путей
// утверждён для ревью до сравнения. Ни заголовки Git, ни карточки его не расширяют.
import {mask} from "../factory.mjs"
import {privateFile} from "./audit-tree.mjs"

const allowed=file=>file && !/[\\:\x00-\x1f]/.test(file) && !file.split("/").some(x=>!x || x==="." || x===".." || x===".git") && !privateFile(file)

function rowsOf(data) {
    if (!data) return []
    const text=data.toString("utf8")
    if (/[\x00-\x08\x0b\x0e-\x1f\ufffd]/.test(text)) return []
    // Маскируем до нарезки. Ключ может начаться задолго до первой строки
    // фрагмента. Его удаление не должно сдвигать номера последующих строк.
    const safe=text.replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/g,
        key=>key.replace(/[^\r\n]+/g,"[скрыто]"))
    const masked=mask(safe)
    const rows=masked.split(/\r?\n/)
    if (rows.at(-1)==="") rows.pop()
    return rows
}

export async function flashContext(patch,files,cards,read) {
    const names=new Set(files.filter(allowed))
    const headers=new Map([...names].map(f=>["diff --git a/"+f+" b/"+f,f]))
    const areas=new Map()
    const area=file=>{
        if (!areas.has(file)) areas.set(file,{hunks:[],points:[]})
        return areas.get(file)
    }
    let file
    for (const line of patch.split("\n")) {
        if (line.startsWith("diff --git ")) file=headers.get(line)
        if (!file) continue
        const m=/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
        if (!m) continue
        const from=Number(m[1]),count=Number(m[2] ?? 1)
        if (count) area(file).hunks.push([from,from+count-1])
    }
    for (const f of cards) {
        if (f.status!=="open" || f.severity!=="blocking") continue
        for (const p of [f,...(f.related || [])]) {
            if (names.has(p.file) && Number.isSafeInteger(p.line) && p.line>0) area(p.file).points.push(p.line)
        }
    }

    const groups=[[],[],[]]
    for (const [file,{hunks,points}] of [...areas].slice(0,32)) {
        const rows=rowsOf(await read(file,1024*1024))
        if (!rows.length) continue
        const shown=new Uint8Array(rows.length+1)
        for (const [from,to] of hunks) shown.fill(1,from,to+1)
        const add=(priority,first,last)=>{
            let i=Math.max(1,first)
            const end=Math.min(rows.length,last)
            while (i<=end) {
                if (shown[i]) { i++; continue }
                const from=i
                while (i<=end && !shown[i]) shown[i++]=1
                const text=rows.slice(from-1,i-1).join("\n")
                if (text.trim()) groups[priority].push({file,from,to:i-1,text})
            }
        }
        // У Git уже четыре строки контекста. Сначала дополняем каждый край
        // до двенадцати, затем прежние адреса и оставшиеся строки до 24.
        for (const [from,to] of hunks) { add(0,from-8,from-1); add(0,to+1,to+8) }
        for (const point of points) add(1,point-24,point+24)
        for (const [from,to] of hunks) { add(2,from-20,from-9); add(2,to+9,to+20) }
    }
    return groups.flat()
}

// Считаем длину сериализованных данных, включая экранирование. Если места
// нет, запрос остаётся прежним. Ради соседних строк патч не сокращаем.
export function fitContext(nearby,room) {
    let free=Math.min(room,16384)-',"nearby":[]'.length
    const kept=[]
    for (const part of nearby || []) {
        const size=JSON.stringify(part).length+(kept.length ? 1 : 0)
        if (size>free) continue
        kept.push(part)
        free-=size
    }
    return kept.sort((a,b)=>a.file<b.file ? -1 : a.file>b.file ? 1 : a.from-b.from)
}
