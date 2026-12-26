// Лимит на новые входные токены, запись кеша и выход. Резерв списывается до отправки.
// Владелец журнала — один сервер диспетчерской. Чтение кеша уже учтено в прежних ходах.
import fs from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { writeAtomicSync } from "./store.mjs"
import { tokenParts } from "./token-stats.mjs"

// Идентификатор сессии не дублируем в реестре расходов.
const sessionTag = (key,model,session) => model && session ?
    createHash("sha256").update(JSON.stringify([key,model,session])).digest("hex") : ""
const number = n => Number.isSafeInteger(n) && n >= 0
const check = (v, message) => { if (!v) throw Error("Бюджет токенов — " + message) }
export function charge(runtime, usage) {
    if (!usage || !number(usage.in) || !number(usage.out)) return null
    const cr = usage.cacheRead ?? usage.cr ?? 0, cw = usage.cacheWrite ?? usage.cw ?? 0
    if (!number(cr) || !number(cw) || (runtime === "codex" && cr + cw > usage.in)) return null
    const parts = tokenParts({runtime,in:usage.in,out:usage.out,cr,cw})
    return parts.in + parts.out + parts.cw
}

// Планируем первый запрос без предположения о попадании в кэш.
export function coldStart(context,chars) {
    check(number(context) && number(chars),"неизвестен размер контекста")
    return context + Math.ceil(chars/2) + 4096
}

// Приоритет получает только текущий вагон. Пока снимок не готов или
// противоречив, считаем все резервы обязательными, как при работе без поездов.
function depotBehindHeads(trees,epic,wave,waiting) {
    const depot=new Set(), protectedWaves=new Set()
    let current=false, working=false
    for (const t of trees || []) {
        if (t.epic!==epic || !t.train || !Array.isArray(t.wagons)) continue
        const head=t.wagons.find(w=>w.state!=="staging")
        const valid=head && head.wave===t.wagon && (!t.issued || t.issued===head.wave) &&
            (head.state==="work" || head.state==="wait")
        if (valid && head.wave===wave) { current=true; working=head.state==="work" }
        if (valid && head.state==="wait" && !t.issued && Array.isArray(head.waitFor) && head.waitFor.length)
            waiting.add(head.wave)
        for (const w of t.wagons) {
            if (valid && w.state==="depot" && w.wave!==head.wave) depot.add(w.wave)
            else protectedWaves.add(w.wave)
        }
    }
    for (const w of protectedWaves) depot.delete(w)
    if (!working) waiting.clear()
    return current ? depot : new Set()
}

export function createBudget(file, policy, notify = () => {}, trains = () => []) {
    for (const p of [policy,...Object.values(policy.epics || {})])
        for (const k of ["wave","epic","turn","review","orch","turns","orchLimit"])
            check(number(p[k] ?? policy[k]) && (p[k] ?? policy[k]) > 0, "неверный предел " + k)
    for (const p of Object.values(policy.epics || {})) {
        for (const [wave,n] of Object.entries(p.waveTurns || {}))
            check(/^WV-\d+$/.test(wave) && number(n) && n>0,"неверный предел ходов волны")
        for (const [wave,n] of Object.entries(p.reviewCalls || {}))
            check(/^WV-\d+$/.test(wave) && Number.isSafeInteger(n) && n>0,"неверный предел вызовов ревью")
        if (p.sharedReview !== undefined) check(typeof p.sharedReview==="boolean","неверный режим общего резерва ревью")
        if (p.finishWaves) check(Array.isArray(p.finishWaves) && p.finishWaves.every(w=>/^WV-\d+$/.test(w)), "неверный список резервов")
        for (const [wave,n] of Object.entries(p.waveLimits || {}))
            check(/^WV-\d+$/.test(wave) && number(n) && n > 0,"неверный предел волны")
        for (const [wave,id] of Object.entries(p.reviewAfter || {}))
            check(/^WV-\d+$/i.test(wave) && /^j\d+$/.test(id),"неверная точка продолжения ревью")
        for (const [wave,id] of Object.entries(p.cleanReviewAfter || {}))
            check(/^WV-\d+$/.test(wave) && p.reviewAfter?.[wave]===id && /^j\d+$/.test(id),"чистая сессия требует той же точки продолжения ревью")
    }
    const read = () => {
        if (!fs.existsSync(file)) return {version:1,rows:[]}
        const data = JSON.parse(fs.readFileSync(file,"utf8"))
        check(data.version === 1 && Array.isArray(data.rows) && data.rows.every(r =>
            r.epic && r.id && number(r.amount) && ["held","paid","unknown"].includes(r.state)), "повреждён журнал")
        return data
    }
    const change = fn => {
        const lock = file + ".lock"
        const fd = fs.openSync(lock,"wx",0o600)
        try {
            const data = read()
            const result = fn(data.rows)
            writeAtomicSync(file,JSON.stringify(data),{mode:0o600})
            return result
        } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
    }
    const config = epic => ({...policy,...(Object.hasOwn(policy.epics || {},epic) ? policy.epics[epic] : {})})
    // Для повторной проверки используем только сверенный расход продолжения.
    // Двойной запас на чтение снимка. Полный запрос проверяется отдельно при выдаче.
    function reviewNeed(p,rows,epic,wave,delta=true,tag=null) {
        const paid=rows.filter(r=>r.epic===epic && r.wave===wave && r.kind==="review" && r.state==="paid").slice(-3)
        const full=Math.max(p.review,...paid.map(r=>Math.ceil(r.amount*1.1)))
        const last=paid.at(-1)
        if (!delta || !last?.amount) return full
        if (last.followUp) {
            if (tag!==null && tag!==last.followUp) return full
            // Первая разница ещё не измерена. Оставляем минимум один ход и половину предыдущего пакета.
            if (!last.verifiedDelta && !last.correction)
                return Math.min(full,Math.max(8192,p.turn,Math.ceil(last.amount/2)))
        } else if (!p.reviewAfter?.[wave] || !(last.correction || last.verifiedDelta)) return full
        // Единичный короткий ответ не должен обнулить запас на чтение кода.
        const recent=paid.filter(r=>r.correction || r.verifiedDelta)
        return Math.min(full,Math.max(8192,...recent.map(r=>r.amount*2)))
    }
    // Общий фонд покрывает только недостающую часть одного разрешённого ревью.
    // Явный предел конкретной волны остаётся жёстким.
    function shared(p,w) {
        return p.sharedReview===true && p.finishWaves?.includes(w) && p.waveLimits?.[w]===undefined
    }
    // После вердикта даём запас на одну правку по её прошлой стоимости.
    // Это суммарная прибавка к пределу волны, она не накапливается по ходам.
    function correctionRoom(p,w,s) {
        return shared(p,w) ? s.wave.repairReserve || 0 : 0
    }
    function waveRoom(p,w,s,kind,own,operation=false,held=0) {
        if (!s.wave) return Infinity
        const base=s.wave.baseLimit ?? s.wave.limit
        const extra=shared(p,w) ? kind==="review" ? p.review : kind==="turn" ? Math.min(own,p.review) : 0 : 0
        const repair=extra ? correctionRoom(p,w,s) : 0
        const left=base+extra+repair-s.wave.spent-s.wave.reserved-own
        // Ранее оплаченные правки уже вычтены из эпика. Для конкретного возврата
        // и следующего разрешённого ревью проверяем свободный остаток заново.
        // В progress собственный резерв уже входит в reserved.
        const pooled=repair && (kind==="review" || (kind==="turn" && operation && own>0))
        return pooled ? Math.max(left,p.review-held) : left
    }
    function status(epic,wave,rows=read().rows) {
        const p = config(epic)
        const all = rows.filter(r=>r.epic===epic)
        const summary = (list,limit) => {
            let spent=0,reserved=0,unknown=0
            for (const r of list) {
                if (r.state === "paid") spent+=r.amount
                else { reserved+=r.amount; if (r.state === "unknown") unknown++ }
            }
            const remaining=Math.max(0,limit-spent-reserved)
            return {spent,reserved,unknown,limit,remaining,warn:remaining<=limit*0.2}
        }
        const scope = wave ? all.filter(r=>r.wave===wave.toUpperCase()) : []
        const limit = policy.epics?.[epic]?.waveLimits?.[wave?.toUpperCase()] ?? p.wave
        const result = {epic:summary(all,p.epic),orch:summary(all.filter(r=>r.kind==="orch"),p.orchLimit),wave:wave ? summary(scope,limit) : null,
            turns:scope.filter(r=>r.kind==="turn" && !r.unsent).length,maxTurns:p.waveTurns?.[wave?.toUpperCase()] ?? p.turns}
        if (wave) {
            const w=wave.toUpperCase(), at=p.reviewAfter?.[w]
            const used=scope.filter(r=>r.kind==="review" && r.resumed===at)
            const {other:protectedOther,deferred}=reserveLeft(p,rows,epic,w,"review")
            if (shared(p,w)) {
                // Фиксируем прогноз на момент вердикта. Последующие ходы не поднимают
                // собственный предел, даже если на правке израсходовали весь резерв.
                const last=scope.findLastIndex(r=>r.kind==="review" && r.state==="paid" && r.amount>0)
                const prior=scope.slice(0,Math.max(0,last)).filter(r=>r.kind==="turn" && r.repair && r.state==="paid" && !r.unsent).slice(-3)
                result.wave.repairReserve=last<0 ? 0 : Math.max(p.turn,Math.min(p.review,
                    Math.max(0,...prior.map(r=>Math.ceil(r.amount*1.1)))))
            }
            const available=Math.max(0,Math.min(waveRoom(p,w,result,"review",0),result.epic.remaining-protectedOther))
            const need=reviewNeed(p,rows,epic,w)
            const capped=at ? used.length>0 : (!!p.finishWaves?.includes(w) || !!p.reviewCalls?.[w]) && used.length>=(p.reviewCalls?.[w] ?? 2)
            if (shared(p,w)) {
                const due=reserveLeft(p,rows,epic,w,"turn").own
                const usedBudget=result.wave.spent+result.wave.reserved
                const extra=Math.max(0,usedBudget+Math.min(due,available)-limit)
                if (due && !capped && result.turns<result.maxTurns && !result.epic.unknown)
                    result.repairAvailable=Math.max(0,Math.min(waveRoom(p,w,result,"turn",due,true),
                        result.epic.remaining-protectedOther-due))
                result.wave={...summary(scope,limit+extra),repairReserve:result.wave.repairReserve,baseLimit:limit,sharedReview:extra}
            }
            result.review={need,fullNeed:reviewNeed(p,rows,epic,w,false),available,protectedOther,...(deferred ? {deferred} : {}),capped,blocked:!!(capped || result.epic.unknown || available<need)}
        }
        return result
    }
    // Считаем резерв из журнала под той же блокировкой, что и выдачу хода.
    function reserveLeft(p,rows,epic,wave,kind) {
        const waves=new Set([...Object.keys(p.reviewAfter || {}),...(p.finishWaves || [])])
        // Даже без ручного finishWaves сохраняем один резерв на ответ по замечаниям.
        const latest=new Map()
        for (const r of rows) if (r.epic===epic && r.kind==="review") latest.set(r.wave,r)
        for (const r of latest.values()) if (r.followUp && !r.accepted) waves.add(r.wave)
        const waiting=new Set()
        const depot=p.sharedReview && wave && (kind==="turn" || kind==="review")
            ? depotBehindHeads(trains(),epic,wave,waiting) : new Set()
        let own=0, other=0, deferred=0
        for (const w of waves) {
            if (kind==="review" && w===wave) continue
            const checkpoint=p.reviewAfter?.[w]
            const used=rows.filter(r=>r.epic===epic && r.wave===w && r.kind==="review" && r.resumed===checkpoint)
            if (used.length >= (checkpoint ? 1 : (p.reviewCalls?.[w] ?? 2)) || used.some(r=>r.accepted)) continue
            if (latest.get(w)?.state==="held") continue
            const need=reviewNeed(p,rows,epic,w)
            if (w===wave) own=need
            else {
                // Соседям оставляем и первый ход. Уже выданный ход учтён в журнале.
                const started=rows.some(r=>r.epic===epic && r.wave===w && r.kind==="turn" && !r.unsent)
                const amount=need+(p.sharedReview && p.finishWaves?.includes(w) && !started ? p.turn : 0)
                // Только прогноз для ещё не выданного вагона. Реальные списания
                // и удержания уже вычтены из эпика и никогда не перераспределяются.
                if (depot.has(w) && !started && !checkpoint && !latest.has(w)) deferred+=amount
                // Пока сосед не может стартовать из-за зависимости, для ревью
                // действующей волны откладываем только прогноз его первого хода.
                else if (kind==="review" && waiting.has(w) && !started && !checkpoint && !latest.has(w)) {
                    deferred+=amount-need
                    other+=need
                } else other+=amount
            }
        }
        return {own,other,deferred}
    }
    function reserve({epic,wave="",key,kind="turn",chars=0,context=0,delta=false,model="",session="",repair=false,operationId="",exception=false,issue=false}) {
        check(epic && key,"не удалось определить эпик")
        wave = wave.toUpperCase()
        const p = config(epic)
        const floor=kind==="review" ? p.review : kind==="orch" ? p.orch : p.turn
        const id=randomUUID()
        let protectedReview=0, protectedEpic=0
        const row=change(rows=>{
            const s=status(epic,wave,rows)
            const resumed=p.reviewAfter?.[wave]
            const used=rows.some(r=>r.epic===epic && r.wave===wave && r.kind==="review" && r.resumed===resumed)
            if (resumed && kind==="review") check(!used,
                "повтор после контрольной точки уже использован")
            // У назначенной перепроверки должен остаться резерв даже после длинного хода автора.
            const left=reserveLeft(p,rows,epic,wave,kind)
            // Повторная проверка под блокировкой учитывает реальный запрос,
            // текущий контекст и расход соседей за время подготовки выдачи.
            if (issue && kind==="turn" && wave) {
                check(!s.review.capped,"нет разрешённого вызова ревью")
                left.own=Math.max(left.own,s.review.need)
            }
            protectedReview=left.own
            protectedEpic=left.own+left.other
            if (kind==="review" && !resumed && (p.finishWaves?.includes(wave) || p.reviewCalls?.[wave]))
                check(rows.filter(r=>r.epic===epic && r.wave===wave && r.kind==="review").length<(p.reviewCalls?.[wave] ?? 2),
                    p.reviewCalls?.[wave] ? "лимит вызовов ревью исчерпан" : "два вызова ревью использованы")
            // Первый обход репозитория не предсказывает стоимость адресной правки.
            // Размер сессии и запроса всё равно проверяется целиком ниже.
            const fix=kind==="turn" && repair && !!wave
            const operation=fix && shared(p,wave) && operationId && protectedReview && s.wave.repairReserve
                ? createHash("sha256").update(String(operationId)).digest("hex") : ""
            if (operation) {
                check(!rows.some(r=>r.epic===epic && r.wave===wave && r.operation===operation && !r.unsent),
                    "эта правка уже получила резерв")
                check(!rows.some(r=>r.epic===epic && r.wave===wave && r.state==="held"),
                    "дождитесь расхода текущего хода волны")
            }
            const recent=rows.filter(r=>r.epic===epic && r.key===key && r.kind===kind && r.state==="paid" && !r.unsent &&
                (!fix || r.repair && r.wave===wave)).slice(-3)
            const estimate=kind==="review" ? reviewNeed(p,rows,epic,wave,delta,sessionTag(key,model,session)) : Math.max(floor,...recent.map(r=>Math.ceil(r.amount*1.1)))
            // Разовый разбор всегда начинает чистую сессию. Автоматического увеличения резерва нет.
            const amount=Math.max(exception ? floor : estimate,coldStart(context,chars))
            if (exception) check(kind==="orch" && amount<=p.orch,"запрос превышает лимит разбора")
            for (const [label,b] of [["эпик",s.epic],["волна",s.wave],["оркестратор",kind==="orch" && s.orch]]) {
                if (!b) continue
                check(!b.unknown,label+" ждёт сверки расхода незавершённого вызова")
                const available=b===s.wave ? waveRoom(p,wave,s,kind,protectedReview,!!operation) : b.remaining-(b===s.epic ? protectedEpic : 0)
                check(amount<=available,label+" — доступно "+Math.max(0,available)+", для вызова нужно "+amount)
            }
            check(kind!=="turn" || !wave || s.turns<s.maxTurns,"исчерпан предел ходов волны")
            const r={id,epic,wave,key,kind,resumed,at:Date.now(),state:"held",amount}
            if (exception) r.exception=true
            if (operation) r.operation=operation
            if (fix) r.repair=true
            rows.push(r)
            return r
        })
        let done=false
        const report = () => {
            const s=status(epic,wave)
            if (s.epic.warn || s.wave?.warn || kind==="orch" && s.orch.warn || s.epic.unknown) notify("budget.warning",{key,epic,wave,...s})
        }
        report()
        if (shared(p,wave) && (kind==="turn" || kind==="review")) {
            const extra=status(epic,wave).wave.sharedReview
            if (extra) notify("budget.sharedReview",{epic,wave,key,kind,extra})
        }
        return {
            id,amount:row.amount,
            progress(runtime,usage) {
                const n=charge(runtime,usage)
                const margin=Math.min(8192,Math.ceil(floor/5))
                if (done || n===null || n+margin<row.amount) return false
                if (exception) return true
                const stop=change(rows=>{
                    const r=rows.find(x=>x.id===id)
                    const s=status(epic,wave,rows)
                    const current=reserveLeft(p,rows,epic,wave,kind)
                    if (issue && kind==="turn" && wave) current.own=Math.max(current.own,s.review.need)
                    const left=waveRoom(p,wave,s,kind,current.own,!!r.operation,r.amount)
                    const available=r.amount+Math.min(s.epic.remaining-current.own-current.other,left,kind==="orch"?s.orch.remaining:Infinity)
                    r.amount=Math.max(r.amount,n,Math.min(available,n+Math.max(4096,Math.ceil(floor/4))))
                    row.amount=r.amount
                    return n+margin>=available
                })
                report()
                return stop
            },
            finish(runtime,usage,accounting) {
                if (done) return
                const n=charge(runtime,usage)
                change(rows=>{
                    const r=rows.find(x=>x.id===id)
                    check(r?.state==="held","резерв не найден")
                    r.state=n===null ? "unknown" : "paid"
                    if (n!==null) r.amount=n
                    if (kind==="turn" && n===0 && accounting?.basis==="unsent") r.unsent=true
                    if (accounting?.basis==="unverified") r.unverified=true
                    if (delta && kind==="review" && runtime==="codex" && accounting?.basis==="turn" && n>0) r.verifiedDelta=true
                })
                done=true
                report()
            }
        }
    }
    function followUp(epic,wave,id,key,model,session) {
        const tag=sessionTag(key,model,session)
        if (!id || !tag || !wave) return false
        return change(rows=>{
            const r=rows.findLast(x=>x.epic===epic && x.wave===wave.toUpperCase() && x.kind==="review")
            if (!r || r.id!==id || r.key!==key || r.accepted || r.state!=="paid" || !r.amount || r.unverified) return false
            if (r.followUp && r.followUp!==tag) return false
            r.followUp=tag
            return true
        })
    }
    function accepted(epic,wave,id) {
        if (!id) return
        change(rows=>{
            const r=rows.find(x=>x.id===id && x.epic===epic && x.wave===wave.toUpperCase() && x.kind==="review")
            if (r?.state==="paid") r.accepted=true
        })
    }
    // Сверка прошлых показаний не снимает ограничение числа ревью и не меняет контрольную точку.
    function reconcileReview({id,epic,key,wave,callId,turnId,total,base,usage}) {
        const before=charge("codex",total), after=charge("codex",usage)
        check(id && callId && turnId && before!==null && after!==null && after>0 && before>after &&
            charge("codex",base)===before-after &&
            ["in","cr","out"].every(k=>total[k]===base[k]+usage[k]),"нет подтверждения расхода")
        return change(rows=>{
            const row=rows.find(r=>r.id===id)
            check(row && row.state==="paid" && row.kind==="review" && row.key===key &&
                row.wave===wave.toUpperCase() && row.epic===epic,"не найдено оплаченное ревью")
            if (row.correction?.callId===callId && row.amount===after) return false
            check(!row.correction && row.amount===before && !rows.some(r=>r.correction?.turnId===turnId),"запись изменилась")
            row.correction={callId,turnId,before,at:Date.now()}
            delete row.unverified
            row.amount=after
            return true
        })
    }
    return {reserve,status,config,accepted,followUp,reconcileReview,snapshot() {
        const {rows}=read()
        return (epic,wave) => status(epic,wave,rows)
    }}
}
