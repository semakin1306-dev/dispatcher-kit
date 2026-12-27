// Лимит на новые входные токены, запись кеша и выход. Резерв списывается до отправки.
// Владелец журнала — один сервер диспетчерской. Чтение кеша уже учтено в прежних ходах.
import { FORMAT_RETRIES } from "./flash-format.mjs"
import { ASTRA, FLASH } from "./flash.mjs"
import fs from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { writeAtomicSync } from "./store.mjs"
import { tokenParts } from "./token-stats.mjs"

// Идентификатор сессии не дублируем в реестре расходов.
const sessionTag = (key,model,session) => model && session ?
    createHash("sha256").update(JSON.stringify([key,model,session])).digest("hex") : ""
const number = n => Number.isSafeInteger(n) && n >= 0
const check = (v, message) => { if (!v) throw Error("Бюджет токенов — " + message) }
// Попытки ограничивают число вызовов даже при положительном остатке токенов.
const reviewLimit = (ok, message) => { if (!ok) throw Error("Лимит ревью — " + message) }
function attemptsUsed(shots,role) {
    const key=role==="Astra" ? "astra" : "flash"
    const limit=shots?.[key+"Limit"]
    const count=limit ? " ("+shots[key].length+"/"+limit+")" : ""
    return "слот остановлен, исчерпаны попытки "+role+count
}
// Незачтённый ответ хранится вместе с оплатой в закрытом журнале (0600).
// В снимок пульта и в события не передаём ни запрос, ни содержимое ответа.
const screenTTL=30*60000
const screenHash=(r,c)=>createHash("sha256").update(JSON.stringify([
    r.id,r.key,r.epic,r.wave,r.amount,c.job,c.subject,c.at,c.result
])).digest("hex")
function validScreen(r) {
    const c=r?.screenCheck
    return !!(c && r.kind==="screen" && r.flash && r.state==="paid" && r.amount>0 && !r.estimated && !r.unverified &&
        !r.accepted && !r.verdict && c.at<=Date.now() && c.at+screenTTL>Date.now() && c.hash===screenHash(r,c))
}
function clearScreen(r) {
    // После очистки остаётся только отпечаток оплаченной, но незавершённой операции.
    // Истечение срока не разрешает второе списание за тот же пакет.
    r.uncheckedScreen=r.screenCheck.subject
    delete r.screenCheck
}
const firstExpiry=rows=>rows.reduce((at,r)=>r.screenCheck ? Math.min(at,r.screenCheck.at+screenTTL) : at,Infinity)
export function charge(runtime, usage) {
    if (!usage || !number(usage.in) || !number(usage.out)) return null
    const cr = usage.cacheRead ?? usage.cr ?? 0, cw = usage.cacheWrite ?? usage.cw ?? 0
    if (!number(cr) || !number(cw) || (runtime === "codex" && cr + cw > usage.in)) return null
    const parts = tokenParts({runtime,in:usage.in,out:usage.out,cr,cw})
    return parts.in + parts.out + parts.cw
}

// В раздельном режиме верхний уровень — только Codex. Старые записи без метки
// можно отнести к нему только после явной сверки при включении режима.
function account(row,p) {
    if (row.provider) return row.provider
    if (row.flash || row.kind==="screen") return "flash"
    if (row.astra) return "codex"
    return p.legacyProvider
}

function routeAccount(model,runtime) {
    if (model===FLASH && (!runtime || runtime==="opencode")) return "flash"
    if (runtime==="codex" || (!runtime && model===ASTRA)) return "codex"
    return runtime || ""
}

// Планируем первый запрос без предположения о попадании в кэш.
export function coldStart(context,chars) {
    check(number(context) && number(chars),"неизвестен размер контекста")
    return context + Math.ceil(chars/2) + 4096
}

// Сколько текста можно сохранить в запросе на правку. Перед отправкой
// reserve заново сверяет полный запрос с текущими остатками под блокировкой.
export const repairChars = available => available==null ? Infinity : Math.max(0,available-coldStart(0,0))*2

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

// Явно назначенный в конфигурации цикл остаётся отдельной границей.
function reviewRound(rows,p,w) {
    const id=p.reviewRoundAfter?.[w]
    if (!id) return rows
    const i=rows.findIndex(r=>r.id===id && r.kind==="review" && r.astra &&
        r.state==="paid" && r.verdict==="red" && !r.accepted)
    return i<0 ? rows : rows.slice(i+1)
}

// «+» закреплён за одним оплаченным отказом. Все старые попытки
// продолжают учитываться, включая технические сбои без вердикта.
function added(rows,role) {
    return rows.filter(r=>r.extension?.[role]===true && r.state==="paid" && r.verdict==="red" && !r.accepted &&
        (r.kind==="review" && r.astra || r.kind==="screen")).length
}

// В журнале остаются и прерванные попытки. Пустую мишень рисуем только до резерва.
function targets(scope,p,w) {
    const mark=r=>r.state==="held" ? "running" : r.accepted ? "green" : r.verdict || "error"
    const flash=scope.filter(r=>r.kind==="screen").map(mark)
    const astra=scope.filter(r=>r.kind==="review" && r.astra).map(mark)
    // Владелец может возместить один конкретный оплаченный сбой без вердикта.
    // Попытка остаётся в истории и расходах. Красное ревью возмещать нельзя.
    const restored=scope.some(r=>r.kind==="screen" && r.state==="paid" && !r.accepted &&
        !r.verdict && r.id && r.id===p.flash?.restoreScreen?.[w])
    const flashLimit=(restored ? 4 : 3)+added(scope,"flash"), astraLimit=Math.min(2,p.reviewCalls?.[w] ?? 2)+added(scope,"astra")
    const exhausted=astra.length>=astraLimit ? "Astra" : flash.length>=flashLimit ? "Flash" : ""
    return {flash,astra,flashLimit,astraLimit,exhausted}
}

// Одинаковая оценка для панели и выдачи хода. Реальный запрос может потребовать больше.
function predicted(rows,epic,key,wave,kind,provider,p,fix,floor) {
    const recent=rows.filter(r=>r.epic===epic && (!key || r.key===key) && r.kind===kind && r.state==="paid" &&
        !r.unsent && !r.estimated && (!p.flash || account(r,p)===provider) &&
        (!fix || r.repair && r.wave===wave)).slice(-3)
    return Math.max(floor,...recent.map(r=>Math.ceil(r.amount*1.1)))
}
export function repairFunds(provider,available,need) {
    const missing=Math.max(0,need-available)
    const reason=missing ? "Недостаточно бюджета "+provider+" для исправления. Не хватает "+missing+" токенов (доступно "+available+", нужно "+need+")." : ""
    return {provider,available,need,missing,reason}
}

export function createBudget(file, policy, notify = () => {}, trains = () => []) {
    check(policy.flash===undefined,"разделение Flash настраивается для отдельного эпика")
    for (const p of [policy,...Object.values(policy.epics || {})])
        for (const k of ["wave","epic","turn","review","orch","turns","orchLimit"])
            check(number(p[k] ?? policy[k]) && (p[k] ?? policy[k]) > 0, "неверный предел " + k)
    for (const p of Object.values(policy.epics || {})) {
        if (p.flash!==undefined) {
            for (const k of ["epic","wave","turn","screen"])
                check(number(p.flash?.[k]) && p.flash[k]>0,"неверный предел Flash "+k)
            check(p.legacyProvider===undefined || p.legacyProvider==="codex","проверьте источник старых расходов")
            for (const [wave,n] of Object.entries(p.flash.waveLimits || {}))
                check(/^WV-\d+$/.test(wave) && number(n) && n>0,"неверный предел волны Flash")
            for (const [wave,id] of Object.entries(p.flash.restoreScreen || {}))
                check(/^WV-\d+$/.test(wave) && typeof id==="string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id),"неверная попытка Flash")
        }
        if (p.astraWaves) check(Array.isArray(p.astraWaves) && p.astraWaves.every(w=>/^WV-\d{4}$/.test(w)), "неверный список волн Astra")
        for (const [wave,n] of Object.entries(p.waveTurns || {}))
            check(/^WV-\d+$/.test(wave) && number(n) && n>0,"неверный предел ходов волны")
        for (const [wave,n] of Object.entries(p.reviewCalls || {}))
            check(/^WV-\d+$/.test(wave) && Number.isSafeInteger(n) && n>0,"неверный предел вызовов ревью")
        for (const [wave,id] of Object.entries(p.reviewRoundAfter || {}))
            check(/^WV-\d+$/.test(wave) && !p.reviewAfter?.[wave] && typeof id==="string" &&
                /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id),"неверная точка нового цикла ревью")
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
    let nextExpiry=0
    const change = fn => {
        const lock = file + ".lock"
        const fd = fs.openSync(lock,"wx",0o600)
        try {
            const data = read()
            const now=Date.now()
            for (const r of data.rows) if (r.screenCheck && r.screenCheck.at+screenTTL<=now) clearScreen(r)
            const result = fn(data.rows)
            writeAtomicSync(file,JSON.stringify(data),{mode:0o600})
            nextExpiry=firstExpiry(data.rows)
            return result
        } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
    }
    // Реестр читает один сервер. Без новых записей достаточно сравнить часы.
    function expireScreens() {
        if (!nextExpiry) nextExpiry=firstExpiry(read().rows)
        if (nextExpiry<=Date.now()) change(()=>{})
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
    function status(epic,wave,rows=read().rows,decomposed=false) {
        const p = config(epic)
        const ledger=rows.filter(r=>r.epic===epic)
        const all=p.flash ? ledger.filter(r=>account(r,p)==="codex") : ledger
        const waveRows=list=>wave ? list.filter(r=>r.wave===wave.toUpperCase()) : []
        const history=waveRows(ledger)
        const summary = (list,limit) => {
            let spent=0,reserved=0,unknown=0
            for (const r of list) {
                if (r.state === "paid") spent+=r.amount
                else { reserved+=r.amount; if (r.state === "unknown") unknown++ }
            }
            const remaining=Math.max(0,limit-spent-reserved)
            return {spent,reserved,unknown,limit,remaining,warn:remaining<=limit*0.2}
        }
        const scope=waveRows(all)
        const limit = policy.epics?.[epic]?.waveLimits?.[wave?.toUpperCase()] ?? p.wave
        const turns=history.filter(r=>r.kind==="turn" && !r.unsent)
        const result = {epic:summary(all,p.epic),orch:summary(all.filter(r=>r.kind==="orch"),p.orchLimit),wave:wave ? summary(scope,limit) : null,
            turns:turns.length,maxTurns:p.waveTurns?.[wave?.toUpperCase()] ?? p.turns,
            turnStates:turns.map(r=>r.state)}
        if (p.flash) {
            const flash=ledger.filter(r=>account(r,p)==="flash"), f=p.flash
            if (flash.length+all.length!==ledger.length) return {error:true,unassigned:true}
            const balance=list=>list.reduce((n,r)=>n+(r.estimated && r.state==="paid" ? r.amount : 0),0)
            const limit=f.waveLimits?.[wave?.toUpperCase()] ?? f.wave
            const scoped=waveRows(flash)
            result.provider="codex"
            result.flash={turn:f.turn,screen:f.screen,epic:{...summary(flash,f.epic),estimated:balance(flash)},
                wave:wave ? {...summary(scoped,limit),estimated:balance(scoped)} : null}
            result.flash.available=Math.min(result.flash.epic.remaining,result.flash.wave?.remaining ?? Infinity)
            result.flash.blocked=!!result.flash.epic.unknown || result.flash.available<f.screen
            if (wave) {
                const need=predicted(ledger,epic,history.at(-1)?.key,wave.toUpperCase(),"turn","flash",p,true,f.turn)
                result.repairAvailable=Math.max(0,result.flash.available-f.screen)
                result.repair=repairFunds("Flash",result.repairAvailable,need)
            }
        }
        if (wave) {
            const w=wave.toUpperCase(), at=p.reviewAfter?.[w]
            const round=reviewRound(history,p,w)
            const used=reviewRound(scope,p,w).filter(r=>r.kind==="review" && (!p.astraWaves?.includes(w) || r.astra) && r.resumed===at)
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
            const shots=targets(round,p,w), astra=shots.astra.length
            // Последняя оплаченная попытка ещё сверяется локально. Новый
            // платный вызов при этом запрещён внутри reserve под блокировкой.
            const pending=validScreen(round.at(-1))
            if (pending) {
                shots.flash[shots.flash.length-1]="running"
                if (shots.exhausted==="Flash") shots.exhausted=""
            }
            if (round!==history) shots.previous=targets(history.slice(0,history.length-round.length),p,w)
            const isolated=p.flash || decomposed || p.astraWaves?.includes(w) || shots.flash.length
            const explicit=p.finishWaves?.includes(w) || p.reviewCalls?.[w]
            const capped=!!(isolated && shots.exhausted) || astra>=shots.astraLimit ||
                (at ? used.length>0 : !!explicit && used.length>=(p.reviewCalls?.[w] ?? 2)+added(round,"astra"))
            if (shared(p,w)) {
                const due=reserveLeft(p,rows,epic,w,"turn").own
                const usedBudget=result.wave.spent+result.wave.reserved
                const extra=Math.max(0,usedBudget+Math.min(due,available)-limit)
                if (!p.flash && due && !capped && result.turns<result.maxTurns && !result.epic.unknown)
                    result.repairAvailable=Math.max(0,Math.min(waveRoom(p,w,result,"turn",due,true),
                        result.epic.remaining-protectedOther-due))
                result.wave={...summary(scope,limit+extra),repairReserve:result.wave.repairReserve,baseLimit:limit,sharedReview:extra}
            }
            result.review={...(isolated ? {targets:shots} : {}),...(astra ? {astra} : {}),need,fullNeed:reviewNeed(p,rows,epic,w,false),available,protectedOther,...(deferred ? {deferred} : {}),
                ...(pending ? {pendingScreen:true} : {}),
                capped,blocked:!!(capped || result.epic.unknown || (!pending && result.flash?.blocked) || available<need)}
            const last=history.at(-1)
            if (isolated && shots.exhausted && !at && last?.state==="paid" && last.verdict==="red" && !last.accepted &&
                !last.extension && (last.kind==="screen" || last.kind==="review" && last.astra) &&
                !history.some(r=>r.state!=="paid") && !result.epic.unknown && !result.flash?.epic.unknown)
                result.review.renewable=last.id
        }
        return result
    }
    function renewReview({epic,wave,key,id,job,flashLimit,astraLimit}) {
        check(/^WV-\d+$/.test(wave) && /^j\d+$/.test(job) && id && key && epic,"не указан отказ ревью")
        const grants=change(rows=>{
            const last=rows.findLast(r=>r.epic===epic && r.wave===wave)
            const s=status(epic,wave,rows,true)
            check(last?.key===key && last.id===id && s.review?.renewable===id && s.turns<s.maxTurns && !s.repair?.missing && s.review.available>=s.review.need,
                "попытка сменилась, уже продлена или не хватает бюджета")
            const shots=s.review.targets
            check(flashLimit===shots.flashLimit && astraLimit===shots.astraLimit,"число попыток изменилось")
            const grants={flash:shots.flash.length>=flashLimit,astra:shots.astra.length>=astraLimit}
            last.extension={job,at:Date.now(),...grants}
            return grants
        })
        notify("budget.reviewExtension",{epic,wave,key,id,job,...grants})
        return grants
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
            const round=reviewRound(rows.filter(r=>r.epic===epic && r.wave===w),p,w)
            const extra=added(round,"astra")
            if (round.filter(r=>r.kind==="review" && r.astra).length>=2+extra) continue
            const checkpoint=p.reviewAfter?.[w]
            const used=round.filter(r=>r.kind==="review" && (!p.astraWaves?.includes(w) || r.astra) && r.resumed===checkpoint)
            if (used.length >= (checkpoint ? 1 : (p.reviewCalls?.[w] ?? 2)+extra) || used.some(r=>r.accepted)) continue
            if (latest.get(w)?.state==="held") continue
            const need=reviewNeed(p,rows,epic,w)
            if (w===wave) own=need
            else {
                // Соседям оставляем и первый ход. Уже выданный ход учтён в журнале.
                const started=rows.some(r=>r.epic===epic && r.wave===w && r.kind==="turn" && !r.unsent)
                const amount=need+(!p.flash && p.sharedReview && p.finishWaves?.includes(w) && !started ? p.turn : 0)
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
    function reserve({epic,wave="",key,kind="turn",chars=0,context=0,delta=false,model="",session="",repair=false,operationId="",exception=false,issue=false,screenId,runtime="",formatPrevious}) {
        check(epic && key,"не удалось определить эпик")
        wave = wave.toUpperCase()
        const p = config(epic)
        const provider=routeAccount(model,runtime)
        const separate=p.flash && provider==="flash"
        if (p.flash) {
            check(["flash","codex"].includes(provider),"неизвестный провайдер вызова")
            check(!separate || ["turn","screen","service"].includes(kind),"для этого вызова требуется Codex")
            check(kind!=="turn" || separate,"автору нужен Flash")
        }
        const floor=separate ? (kind==="screen" ? p.flash.screen : p.flash.turn) : kind==="review" ? p.review : kind==="orch" ? p.orch : p.turn
        const id=randomUUID()
        let protectedReview=0, protectedEpic=0
        const row=change(rows=>{
            const s=status(epic,wave,rows)
            check(!s.error,"не определён провайдер записей журнала")
            check(!s.review?.pendingScreen,"сначала завершите сверку оплаченного ответа Flash")
            const astra=kind==="review" && model===ASTRA
            if (kind==="review" && p.astraWaves?.includes(wave)) check(astra,"на этой волне разрешена только Astra")
            const shots=s.review?.targets
            if (astra) {
                reviewLimit(wave,"не указана волна для Astra")
                reviewLimit((s.review.astra || 0)<(shots?.astraLimit ?? 2),
                    shots ? attemptsUsed(shots,"Astra") : "исчерпаны попытки Astra ("+(s.review.astra || 0)+"/2)")
            }
            if (kind==="screen") {
                check(wave && model===FLASH,"нужна волна и модель Flash")
                reviewLimit(!s.review.capped,shots?.exhausted ? attemptsUsed(shots,shots.exhausted) : "попытки ревью исчерпаны")
            }
            if (shots?.exhausted && !astra) reviewLimit(false,attemptsUsed(shots,shots.exhausted))
            const history=reviewRound(rows.filter(r=>r.epic===epic && r.wave===wave),p,wave)
            const last=history.at(-1)
            const paidTurn=r=>r?.kind==="turn" && r.key===key && r.flash && r.state==="paid" && r.amount>0 && !r.estimated && !r.unverified
            if (formatPrevious) {
                check(kind==="turn" && model===FLASH && paidTurn(last) && last.id===formatPrevious && !!last.repair===!!repair,
                    "попытка исправления формата сменилась")
                check((last.formatRound || 0)<FORMAT_RETRIES,"исчерпаны повторы формата")
            }
            if (kind==="review" && (shots || screenId)) {
                const green=last?.kind==="screen" && last.key===key && last.id===screenId && last.verdict==="green"
                const red=typeof screenId==="object" && screenId && rows.findLast(r=>r.epic===epic && r.wave===wave && r.kind==="screen")
                // Только непрерывная цепочка оплаченных исправлений формата той же доставки.
                let first=last,index=history.length-1
                while (first?.formatPrevious && index>0 && history.length-index<=FORMAT_RETRIES) {
                    const prior=history[--index]
                    if (first.formatPrevious!==prior.id || !paidTurn(prior) || !prior.repair) { first=null; break }
                    first=prior
                }
                const disputed=red && red.key===key && red.id===screenId.screen && red.verdict==="red" && red.state==="paid" &&
                    paidTurn(last) && last.repair && last.id===screenId.repair && !shots?.exhausted &&
                    first && !first.formatPrevious && history[index-1]===red
                check(astra && (green || disputed),"нужно зелёное ревью Flash или подтверждённое возражение для этого вызова Astra")
                reviewLimit(shots?.exhausted!=="Astra",attemptsUsed(shots,"Astra"))
            }
            const resumed=p.reviewAfter?.[wave]
            const used=rows.some(r=>r.epic===epic && r.wave===wave && r.kind==="review" && r.resumed===resumed)
            if (resumed && kind==="review") reviewLimit(!used,
                "повтор после контрольной точки уже использован")
            // У назначенной перепроверки должен остаться резерв даже после длинного хода автора.
            const left=separate ? {own:kind==="turn" && wave ? p.flash.screen : 0,other:0} : reserveLeft(p,rows,epic,wave,kind)
            // Повторная проверка под блокировкой учитывает реальный запрос,
            // текущий контекст и расход соседей за время подготовки выдачи.
            if (issue && kind==="turn" && wave) {
                reviewLimit(!s.review.capped,"нет разрешённого вызова ревью")
                if (separate) check(!s.epic.unknown && s.review.available>=s.review.need,"Codex — нет резерва ревью")
                else left.own=Math.max(left.own,s.review.need)
            }
            protectedReview=left.own
            protectedEpic=left.own+left.other
            if (kind==="review" && !resumed && (p.finishWaves?.includes(wave) || p.reviewCalls?.[wave]))
                reviewLimit(history.filter(r=>r.kind==="review" && (!p.astraWaves?.includes(wave) || r.astra)).length<(p.reviewCalls?.[wave] ?? 2)+added(history,"astra"),
                    p.reviewCalls?.[wave] ? "лимит вызовов ревью исчерпан" : "два вызова ревью использованы")
            // Первый обход репозитория не предсказывает стоимость адресной правки.
            // Размер сессии и запроса всё равно проверяется целиком ниже.
            const fix=kind==="turn" && repair && !!wave
            const operation=!separate && fix && shared(p,wave) && operationId && protectedReview && s.wave.repairReserve
                ? createHash("sha256").update(String(operationId)).digest("hex") : ""
            if (operation) {
                check(!rows.some(r=>r.epic===epic && r.wave===wave && r.operation===operation && !r.unsent),
                    "эта правка уже получила резерв")
                check(!rows.some(r=>r.epic===epic && r.wave===wave && r.state==="held"),
                    "дождитесь расхода текущего хода волны")
            }
            const estimate=kind==="review" ? reviewNeed(p,rows,epic,wave,delta,sessionTag(key,model,session)) : predicted(rows,epic,key,wave,kind,provider,p,fix,floor)
            // Разовый разбор всегда начинает чистую сессию. Автоматического увеличения резерва нет.
            const amount=Math.max(exception ? floor : estimate,coldStart(context,chars))
            if (exception) check(kind==="orch" && amount<=p.orch,"запрос превышает лимит разбора")
            const funds=separate ? s.flash : s
            const prefix=separate ? "Flash · " : p.flash ? "Codex · " : ""
            for (const [label,b] of [["эпик",funds.epic],["волна",funds.wave],["оркестратор",kind==="orch" && s.orch]]) {
                if (!b) continue
                check(!b.unknown,prefix+label+" ждёт сверки расхода незавершённого вызова")
                const available=separate ? b.remaining-protectedReview : b===s.wave ? waveRoom(p,wave,s,kind,protectedReview,!!operation) : b.remaining-(b===s.epic ? protectedEpic : 0)
                if (separate && fix && amount>available) check(false,repairFunds("Flash",Math.max(0,available),amount).reason)
                check(amount<=available,prefix+label+" — доступно "+Math.max(0,available)+", для вызова нужно "+amount)
            }
            if (kind==="turn" && wave && s.turns>=s.maxTurns)
                throw Error("Лимит автора — исчерпан предел ходов волны ("+s.turns+"/"+s.maxTurns+")")
            const r={id,epic,wave,key,kind,resumed,at:Date.now(),state:"held",amount}
            if (formatPrevious) Object.assign(r,{formatPrevious,formatRound:(last.formatRound || 0)+1})
            if (provider) r.provider=provider
            if (model===FLASH && (kind==="turn" || kind==="screen")) r.flash=true
            if (astra) {
                r.astra=true
                if (screenId && typeof screenId==="object") r.arbitration={screen:screenId.screen,repair:screenId.repair}
            }
            if (exception) r.exception=true
            if (operation) r.operation=operation
            if (fix) r.repair=true
            rows.push(r)
            return r
        })
        let done=false
        const report = () => {
            const s=status(epic,wave)
            const funds=separate ? s.flash : s
            if (funds?.epic?.warn || funds?.wave?.warn || kind==="orch" && s.orch?.warn || funds?.epic?.unknown)
                notify("budget.warning",{key,epic,wave,...s,account:provider})
        }
        report()
        if (!separate && shared(p,wave) && (kind==="turn" || kind==="review")) {
            const extra=status(epic,wave).wave.sharedReview
            if (extra) notify("budget.sharedReview",{epic,wave,key,kind,extra})
        }
        return {
            id,get amount() { return row.amount },
            progress(runtime,usage) {
                const n=p.flash && runtime!==(separate ? "opencode" : "codex") ? null : charge(runtime,usage)
                const margin=Math.min(8192,Math.ceil(floor/5))
                if (done || n===null || n+margin<row.amount) return false
                if (exception) return true
                const stop=change(rows=>{
                    const r=rows.find(x=>x.id===id)
                    const s=status(epic,wave,rows)
                    if (separate) {
                        const available=r.amount+s.flash.available-protectedReview
                        r.amount=Math.max(r.amount,n,Math.min(available,n+Math.max(4096,Math.ceil(floor/4))))
                        row.amount=r.amount
                        return n+margin>=available
                    }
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
            finish(runtime,usage,accounting,receipt) {
                if (done) return
                const n=p.flash && runtime!==(separate ? "opencode" : "codex") ? null : charge(runtime,usage)
                change(rows=>{
                    const r=rows.find(x=>x.id===id)
                    check(r?.state==="held","резерв не найден")
                    // При обрыве Flash списываем весь резерв. Не выдаём оценку за показания провайдера.
                    if (r.flash && n===null && accounting?.basis==="flash-interrupted") {
                        r.state="paid"
                        r.estimated=true
                        r.unverified=true
                        return
                    }
                    r.state=n===null ? "unknown" : "paid"
                    if (n!==null) r.amount=n
                    if (kind==="turn" && n===0 && accounting?.basis==="unsent") r.unsent=true
                    if (accounting?.basis==="unverified") r.unverified=true
                    if (kind==="screen" && n>0 && receipt && r.flash && !r.unverified) {
                        const {job,subject,result}=receipt
                        const c={job,subject,result,at:Date.now()}
                        r.screenCheck={...c,hash:screenHash(r,c)}
                    }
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
    function screenReceipt(epic,wave,key,subject) {
        const r=read().rows.findLast(x=>x.epic===epic && x.wave===wave.toUpperCase())
        check(!r?.uncheckedScreen || r.uncheckedScreen!==subject,"для этого пакета нет подтверждённого ответа Flash")
        if (!r?.screenCheck) return
        check(r.key===key && validScreen(r),"повреждён или устарел сохранённый ответ Flash")
        return {id:r.id,...r.screenCheck}
    }
    function discardScreen(epic,wave,id,hash) {
        change(rows=>{
            const r=rows.find(x=>x.id===id && x.epic===epic && x.wave===wave.toUpperCase())
            if (hash && r?.screenCheck?.hash===hash) clearScreen(r)
        })
    }
    function verdict(epic,wave,id,value,hash) {
        change(rows=>{
            const r=rows.find(x=>x.id===id && x.epic===epic && x.wave===wave.toUpperCase())
            check(r?.state==="paid" && (r.kind==="screen" || r.astra) && !r.accepted,"нет оплаченной попытки")
            if (hash || r.screenCheck) {
                check(validScreen(r) && r.screenCheck.hash===hash && r.screenCheck.result.status===value &&
                    r===rows.findLast(x=>x.epic===epic && x.wave===r.wave),"изменилась сверка ответа Flash")
                delete r.screenCheck
            }
            check((value==="red" || value==="green" && r.kind==="screen") && (!r.verdict || r.verdict===value),"некорректный результат ревью")
            r.verdict=value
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
    return {reserve,status,config,renewReview,screenReceipt,discardScreen,expireScreens,verdict,accepted,followUp,reconcileReview,snapshot() {
        const {rows}=read()
        return (epic,wave,decomposed) => status(epic,wave,rows,decomposed)
    }}
}
