// В exec resume «turn.completed» может содержать счётчик всей беседы.
// Принимаем разность только при совпадении с суммой отдельных ответов Codex.
import fs from "node:fs/promises"
import path from "node:path"

const fields = ["in","cr","out"]
const valid = n => Number.isSafeInteger(n) && n >= 0
const equal = (a,b) => a && b && fields.every(k=>a[k]===b[k])
const counts = u => u && {in:u.input_tokens, cr:u.cached_input_tokens, out:u.output_tokens}
const safe = v => v && fields.every(k=>valid(v[k])) && v.cr<=v.in

export function verifiedTurn(lines, {session, usage, prompt, at, fresh=false}) {
    if (!session || !safe(usage) || usage.cw || !Number.isFinite(at)) return null
    let meta=false, total, turn, match
    for (const line of lines) {
        if (!line) continue
        const {type,payload:p,timestamp} = JSON.parse(line)
        if (type==="session_meta") {
            if (meta || p.id!==session) return null
            meta=true
        }
        if (!meta) return null
        if (type==="response_item" && turn && p.type==="message" && p.role==="user") {
            if (p.content?.some(c=>c.type==="input_text" && c.text===prompt)) turn.prompt=true
        }
        if (type!=="event_msg") continue
        if (p.type==="task_started") {
            turn={base:total ?? (fresh ? {in:0,cr:0,out:0} : undefined), sum:{in:0,cr:0,out:0},calls:0, id:p.turn_id}
        }
        if (p.type==="token_count" && p.info) {
            const next=counts(p.info.total_token_usage)
            if (!safe(next)) return null
            if (turn && !equal(next,total)) {
                const last=counts(p.info.last_token_usage)
                if (!safe(last)) return null
                for (const k of fields) turn.sum[k]+=last[k]
                turn.context=last.in+last.out
                turn.calls++
            }
            total=next
        }
        if (p.type==="task_complete" && turn) {
            const {base,sum,calls,id}=turn
            const time=Date.parse(timestamp)
            if (id && id===p.turn_id && calls && base && safe(sum) && Math.abs(time-at)<60000 &&
                (prompt===undefined || turn.prompt) && equal(total,usage) &&
                fields.every(k=>total[k]-base[k]===sum[k])) {
                if (match) return null
                match={usage:{...sum,cw:0}, calls, base, turnId:id, context:turn.context}
            }
            turn=null
        }
    }
    return match || null
}

export async function resumedUsage(home, opts) {
    const {session}=opts
    if (!home || !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(session)) return null
    try { home=await fs.realpath(home) } catch { return null }
    const started=parseInt(session.replace("-","").slice(0,12),16)
    // Путь журнала строится по местной дате создания UUIDv7, включая границу суток.
    for (const offset of [0,-1,1]) {
        const date=new Date(started+offset*86400000).toISOString().slice(0,10)
        const dir=path.resolve(home,"sessions",...date.split("-"))
        try {
            const names=(await fs.readdir(dir)).filter(n=>n.startsWith("rollout-") && n.endsWith("-"+session+".jsonl"))
            if (!names.length) continue
            if (names.length!==1) return null
            const file=path.join(dir,names[0])
            if (await fs.realpath(file)!==file) return null
            const st=await fs.stat(file)
            if (!st.isFile() || st.size>32*1024*1024) return null
            return verifiedTurn((await fs.readFile(file,"utf8")).split("\n"),opts)
        } catch(e) { if(e.code!=="ENOENT") return null }
    }
    return null
}
