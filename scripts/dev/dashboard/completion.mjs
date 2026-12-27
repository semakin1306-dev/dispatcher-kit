// Решение о следующем действии не заменяет проверку кода, резервирование или вердикт.
const fence = /^(?: {0,3})(`{3,}|~{3,})(.*)$/
const answer = /^rc-[\w-]+-\d+\s+(?:ИСПРАВЛЕНО|ВОЗРАЖЕНИЕ|ОТКРЫТО)\s*[:—-]\s*\S.*$/u

// При неоднозначной разметке ничего не исключаем. Содержимое плана по-прежнему
// читается целиком при проверке критериев, разрешений, ID и перед самой записью.
export function completionPlan(text) {
    if (!text.includes("dispatcher-reply")) return text
    const lines=text.match(/[^\n]*\n|[^\n]+$/g) || [], remove=new Set(), jobs=new Set()
    let open=null
    for (let i=0;i<lines.length;i++) {
        const line=lines[i].replace(/\r?\n$/,"")
        const m=fence.exec(line)
        if (!m) continue
        if (!open) {
            open={start:i,marker:m[1],id:/^```dispatcher-reply[ \t]+(j\d+)[ \t]*$/.exec(line)?.[1]}
            continue
        }
        if (!m[1].startsWith(open.marker) || m[2].trim()) continue
        if (open.id) {
            const rows=lines.slice(open.start+1,i).map(x=>x.trim())
            if (jobs.has(open.id) || !/^```[ \t]*$/.test(line) || !rows.length || !rows.every(x=>answer.test(x))) return text
            jobs.add(open.id)
            let start=open.start
            if (start>0 && /^\r?\n$/.test(lines[start-1])) start--
            for (let j=start;j<=i;j++) remove.add(j)
        }
        open=null
    }
    return open ? text : lines.filter((_,i)=>!remove.has(i)).join("")
}

const waveOf=s=>String(s || "").split("@")[0].toUpperCase()
export function dependencyCycle(t,trees,proofNeeds=[]) {
    const start=waveOf(t.wagon || t.wave), edges=new Map()
    if (!start) return []
    for (const tree of trees || []) {
        if (tree.epic!==t.epic || tree.archived) continue
        let prior=""
        for (const w of tree.wagons || []) {
            if (w.state==="staging") continue
            const key=waveOf(w.wave)
            const deps=[...new Set([...(w.waitFor || []),...(w.after || [])].map(waveOf))]
            if (prior) deps.push(prior)
            edges.set(key,deps)
            prior=key
        }
    }
    if (!edges.has(start)) return []
    edges.get(start).push(...proofNeeds.map(waveOf))
    const seen=new Set()
    function visit(w,path) {
        if (w===start && path.length) return [...path,w]
        if (seen.has(w)) return
        seen.add(w)
        for (const dep of edges.get(w) || []) {
            const cycle=visit(dep,[...path,w])
            if (cycle) return cycle
        }
    }
    return visit(start,[]) || []
}

export function issueBarrier(s,turn) {
    if (!s) return ""
    if (s.error || s.epic?.unknown || s.wave?.unknown) return "Необходимо сверить расход до выдачи"
    if (s.turns>=s.maxTurns) return "Исчерпан предел ходов автора"
    if (s.review?.capped) return "Нет разрешённого вызова ревью"
    const need=s.review?.need || 0
    if (s.flash) {
        if (s.flash.epic.unknown) return "Необходимо сверить расход Flash до выдачи"
        if (s.flash.available<s.flash.turn+s.flash.screen) return "Не хватает резерва Flash на ход автора и первое ревью"
        if (s.review?.available<need) return "Не хватает резерва Codex на финальное ревью"
        return ""
    }
    if (s.review?.blocked || s.review?.available<need+turn || s.epic?.remaining<need+turn || s.wave?.remaining<need+turn)
        return "До выдачи нужен резерв на ход автора и ревью — "+turn+" + "+need
    return ""
}

export function verifyEditedSlot(t,balance) {
    return !!(balance?.review?.capped && !balance.review.targets?.exhausted && !balance.error && !balance.epic?.unknown && !balance.wave?.unknown &&
        t.review?.fresh===false && t.review.jobId && ["ПРОТИВ","ВОПРОСЫ"].includes(t.review.verdict) &&
        !t.review.pendingFeedback && !t.review.preflightBlock && !t.readOnly && !t.verdict?.merged &&
        t.stages?.some(s=>!s.done && ["lint","typecheck","build","guards","tests"].includes(s.id)))
}

export function completionDecision({t,stop="",balance,question,wait,engineer,cycle=[]}) {
    if (cycle.length) return {action:"cycle",reason:"Цикл зависимостей "+cycle.join(" → ")+". Выделите общую проверку до влива."}
    if (question) return {action:"owner",reason:"Нужен ответ владельца по "+(t.wagon || t.wave || t.tag)}
    if (engineer) return {action:"engineer",reason:engineer}
    if (t.planError && !t.verdict?.merged) return {action:"plan",reason:t.planError}
    if (wait) return {action:"wait",reason:wait}
    if (stop && verifyEditedSlot(t,balance)) return {action:"checks",reason:"Проверяем правки. "+stop}
    if (stop) return {action:"hold",reason:stop}
    return {action:"continue",reason:""}
}

// Прогон по истории возвращает лишь адресата. Положительный ответ здесь не даёт прав на влив.
export function replayRoute(previous,current) {
    if (!current?.verdict) return current?.reserved ? "verify" : "preflight"
    if (current.verdict==="ЗА") return current.ids.length ? "engineer" : "positive"
    if (!previous || previous.verdict==="ЗА") return "author"
    if (!current.arbitration && current.snapshot && current.snapshot===previous.snapshot && current.scope && current.scope===previous.scope) return "duplicate"
    return current.ids.some(id=>previous.ids.includes(id)) ? "engineer" : "author"
}

// Красный пакет мог быть перепроверен отдельными тестами. Очередь или
// неполный список не снимают отказ. Итоговый допуск по-прежнему проверяют станции.
export function suiteRecovered(t,j,jobs) {
    if (!j.factoryEnd || !j.endedAt || j.fpEnd!==t.fp || j.tree!==t.key) return false
    const suite=t.suites?.find(s=>s.task===j.task && s.input===j.input && s.state==="ok")
    if (!suite?.total || suite.list?.length!==suite.total || !suite.list.every(x=>x.st==="ok")) return false
    // Перенесённые успехи уже прошли provenSpecs. Эта функция исключает
    // перенос для любого упавшего файла до подтверждённого нового прогона.
    const next=new Set(suite.list.filter(x=>!x.reused).map(x=>x.job))
    next.delete(j.id)
    if (!next.size) return false
    for (const k of jobs) {
        if (next.has(k.id) && k.tree===j.tree && k.task===j.task && k.factoryWave===j.factoryWave &&
            k.fpStart===t.fp && k.fpEnd===t.fp && k.factoryStart===j.factoryEnd && k.factoryEnd===j.factoryEnd &&
            k.startedAt>=j.endedAt && k.status==="ok" && k.code===0 && k.factoryLog?.hash &&
            !k.infra && !k.envFail && !k.skipped && !k.cancelled && !k.quarantine && !k.force && !k.dry) next.delete(k.id)
    }
    return !next.size
}
