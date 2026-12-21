// Лимит на новые входные токены, запись кеша и выход. Резерв списывается до отправки.
// Владелец журнала — один сервер диспетчерской. Чтение кеша уже учтено в прежних ходах.
import fs from "node:fs"
import { randomUUID } from "node:crypto"
import { writeAtomicSync } from "./store.mjs"
import { tokenParts } from "./token-stats.mjs"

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

export function createBudget(file, policy, notify = () => {}) {
    for (const p of [policy,...Object.values(policy.epics || {})])
        for (const k of ["wave","epic","turn","review","orch","turns","orchLimit"])
            check(number(p[k] ?? policy[k]) && (p[k] ?? policy[k]) > 0, "неверный предел " + k)
    for (const p of Object.values(policy.epics || {})) {
        if (p.finishWaves) check(Array.isArray(p.finishWaves) && p.finishWaves.every(w=>/^WV-\d+$/.test(w)), "неверный список резервов")
        for (const [wave,n] of Object.entries(p.waveLimits || {}))
            check(/^WV-\d+$/.test(wave) && number(n) && n > 0,"неверный предел волны")
        for (const [wave,id] of Object.entries(p.reviewAfter || {}))
            check(/^WV-\d+$/i.test(wave) && /^j\d+$/.test(id),"неверная точка продолжения ревью")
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
    function reviewNeed(p,rows,epic,wave,delta=true) {
        const paid=rows.filter(r=>r.epic===epic && r.wave===wave && r.kind==="review" && r.state==="paid").slice(-3)
        const full=Math.max(p.review,...paid.map(r=>Math.ceil(r.amount*1.1)))
        const last=paid.at(-1)
        if (!delta || !p.reviewAfter?.[wave] || !last?.amount || !(last.correction || last.verifiedDelta)) return full
        return Math.min(full,Math.max(8192,last.amount*2))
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
            turns:scope.filter(r=>r.kind==="turn").length,maxTurns:p.turns}
        if (wave) {
            const w=wave.toUpperCase(), at=p.reviewAfter?.[w]
            const used=scope.filter(r=>r.kind==="review" && r.resumed===at)
            const protectedOther=reserveLeft(p,rows,epic,w,"review").other
            const available=Math.max(0,Math.min(result.wave.remaining,result.epic.remaining-protectedOther))
            const need=reviewNeed(p,rows,epic,w)
            const capped=at ? used.length>0 : !!p.finishWaves?.includes(w) && used.length>=2
            result.review={need,available,protectedOther,capped,blocked:!!(capped || result.epic.unknown || available<need)}
        }
        return result
    }
    // Считаем резерв из журнала под той же блокировкой, что и выдачу хода.
    function reserveLeft(p,rows,epic,wave,kind) {
        const waves=new Set([...Object.keys(p.reviewAfter || {}),...(p.finishWaves || [])])
        let own=0, other=0
        for (const w of waves) {
            if (kind==="review" && w===wave) continue
            const checkpoint=p.reviewAfter?.[w]
            const used=rows.filter(r=>r.epic===epic && r.wave===w && r.kind==="review" && r.resumed===checkpoint)
            if (used.length >= (checkpoint ? 1 : 2) || used.some(r=>r.accepted)) continue
            const need=checkpoint ? reviewNeed(p,rows,epic,w) : Math.max(p.review,...used.map(r=>Math.ceil(r.amount*1.1)))
            if (w===wave) own=need
            else other+=need
        }
        return {own,other}
    }
    function reserve({epic,wave="",key,kind="turn",chars=0,context=0,delta=false}) {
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
            protectedReview=left.own
            protectedEpic=left.own+left.other
            if (kind==="review" && !resumed && p.finishWaves?.includes(wave))
                check(rows.filter(r=>r.epic===epic && r.wave===wave && r.kind==="review").length<2,"два вызова ревью использованы")
            const recent=rows.filter(r=>r.epic===epic && r.key===key && r.kind===kind && r.state==="paid").slice(-3)
            const estimate=kind==="review" ? reviewNeed(p,rows,epic,wave,delta) : Math.max(floor,...recent.map(r=>Math.ceil(r.amount*1.1)))
            const amount=Math.max(estimate,coldStart(context,chars))
            for (const [label,b] of [["эпик",s.epic],["волна",s.wave],["оркестратор",kind==="orch" && s.orch]]) {
                if (!b) continue
                check(!b.unknown,label+" ждёт сверки расхода незавершённого вызова")
                const available=b.remaining-(b === s.wave ? protectedReview : b === s.epic ? protectedEpic : 0)
                check(amount<=available,label+" — доступно "+Math.max(0,available)+", для вызова нужно "+amount)
            }
            check(kind!=="turn" || !wave || s.turns<p.turns,"исчерпан предел ходов волны")
            const r={id,epic,wave,key,kind,resumed,at:Date.now(),state:"held",amount}
            rows.push(r)
            return r
        })
        let done=false
        const report = () => {
            const s=status(epic,wave)
            if (s.epic.warn || s.wave?.warn || kind==="orch" && s.orch.warn || s.epic.unknown) notify("budget.warning",{key,epic,wave,...s})
        }
        report()
        return {
            id,amount:row.amount,
            progress(runtime,usage) {
                const n=charge(runtime,usage)
                const margin=Math.min(8192,Math.ceil(floor/5))
                if (done || n===null || n+margin<row.amount) return false
                const stop=change(rows=>{
                    const r=rows.find(x=>x.id===id)
                    const s=status(epic,wave,rows)
                    const current=reserveLeft(p,rows,epic,wave,kind)
                    const left=s.wave ? s.wave.remaining-current.own : Infinity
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
                    if (delta && kind==="review" && runtime==="codex" && accounting?.basis==="turn" && n>0) r.verifiedDelta=true
                })
                done=true
                report()
            }
        }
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
            row.amount=after
            return true
        })
    }
    return {reserve,status,config,accepted,reconcileReview,snapshot() {
        const {rows}=read()
        return (epic,wave) => status(epic,wave,rows)
    }}
}
