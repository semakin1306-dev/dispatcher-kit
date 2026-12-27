// Адреса ревью выбирают участки внутри уже выданных файлов. Сам список
// файлов задаёт план. Путь или ссылка из текста замечания прав не дают.
import {mask} from "../factory.mjs"

const address=a=>typeof a?.file==="string" && a.file && !/[\\:\x00-\x1f]/.test(a.file) &&
    a.file.split("/").every(p=>p && p!=="." && p!=="..") && Number.isSafeInteger(a.line) && a.line>0

// Доказательства собраны и проверены в disputeCase до подготовки пакета.
function canDispute(cards,dispute) {
    return cards.every(card=>dispute?.items?.some(item=>item.id===card.id &&
        item.refs?.some(ref=>dispute.sources?.some(s=>s.id===ref && s.file===card.file))))
}

export function flashReviewContext(cards=[],editable=[],dispute) {
    const open=cards.filter(c=>c.severity==="blocking" && c.status==="open")
    const context=new Map()
    for (const card of open) {
        for (const point of [card,...(card.related || [])]) {
            if (!address(point) || !editable.includes(point.file)) continue
            const {file,line,lineEnd}=point
            const list=context.get(file) || []
            list.push({line,lineEnd:Number.isSafeInteger(lineEnd) && lineEnd>=line ? lineEnd : line})
            context.set(file,list)
        }
    }
    if (open.length && !context.size && open.every(address) && !canDispute(open,dispute)) {
        const missing=open.map(c=>c.id+" "+c.file+":"+c.line).join(", ")
        const reason="Файлы всех обязательных замечаний недоступны для правки. Уточните задание Flash. "+mask(missing)
        throw Object.assign(Error(reason),{code:"FLASH_REVIEW_SCOPE"})
    }
    return context
}

// Для длинного диапазона нужны два окна по краям. Близкие окна склеятся.
// Строки считаем с единицы. Устаревший адрес за концом файла пропускаем.
function reviewSpans(text,issues) {
    const targets=new Set()
    for (const {line,lineEnd} of issues) {
        if (!Number.isSafeInteger(line) || line<=0) continue
        targets.add(line)
        if (Number.isSafeInteger(lineEnd) && lineEnd>line) targets.add(lineEnd)
    }
    const spans=[]
    let n=1,start=0
    for (const target of [...targets].sort((a,b)=>a-b)) {
        while (n<target && start<text.length) {
            const end=text.indexOf("\n",start)
            start=end<0 ? text.length : end+1
            n++
        }
        if (start>=text.length) break
        const end=text.indexOf("\n",start)
        spans.push({start,end:end<0 ? text.length : end})
    }
    return spans
}

export function excerpt(file,text,task,linkedGuard,issues=[]) {
    if (text===null) return null
    const anchors=task.windows?.[file]
    if (!anchors) {
        if (mask(text)!==text) throw Error("Уточните безопасные фрагменты "+file)
        return text
    }
    const spans=anchors.map(a=>{
        const start=text.indexOf(a)
        if (start<0) throw Error("Не найден ориентир фрагмента "+file)
        return {start,end:start+a.length}
    })
    spans.push(...reviewSpans(text,issues))
    // В связанной записи гарда нужны сам ориентир и ближайшие примеры.
    // Оставляем больше контекста в обычных исходниках.
    const before=linkedGuard ? 360 : 1900, after=linkedGuard ? 720 : 2200
    const ranges=spans.map(span=>{
        const start=text.lastIndexOf("\n",Math.max(0,span.start-before))+1
        const end=text.indexOf("\n",span.end+after)
        return {start,end:end<0 ? text.length : end}
    }).sort((a,b)=>a.start-b.start)
    // Соседние ориентиры часто показывают один и тот же участок файла.
    const parts=[]
    for (const range of ranges) {
        const last=parts.at(-1)
        if (last && last.end+1>=range.start) last.end=Math.max(last.end,range.end)
        else parts.push(range)
    }
    // Если начало многострочного секрета осталось вне окна, маска одного
    // фрагмента не распознает его. Проверяем и по маске полного текста.
    const safe=mask(text)
    return parts.map(({start,end})=>{
        const fragment=mask(text.slice(start,end))
        if (safe!==text && !safe.includes(fragment)) throw Error("Уточните безопасные фрагменты "+file)
        return fragment
    })
}
