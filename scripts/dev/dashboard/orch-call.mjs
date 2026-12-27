// Одна чистая сессия без продолжений, резерва модели и разбора команд из ответа.
import { proxyEnv, runtime } from "../runtimes/index.mjs"
import { fenced } from "./sandbox.mjs"
import { spawn } from "./spawner.mjs"
import { charge } from "./token-budget.mjs"
import { claim, progress } from "./attempts.mjs"
import { logEvent } from "./config.mjs"
import { engineerPhase } from "./orch-exception.mjs"

export async function callEngineer({data,t,key,model,id,cwd,readTrees,message,budget,current,apply,rt=runtime("codex"),log=logEvent}) {
    const wave=t.wagon || t.wave
    const hold=budget.reserve({epic:t.epic,key,kind:"orch",chars:message.length,exception:true,model,runtime:rt.name || "codex"})
    let op,session,sent=false,usage=null,timer,watch,ended=false
    try {
        op=claim(data,{key:t.key,wave,model,id,kind:"exception",input:message})
        const response=await new Promise((resolve,reject)=>{
            let text="",stopped=""
            const stop=reason=>{
                if (stopped) return
                stopped=reason
                session.interrupt()
                clearTimeout(timer)
                timer=setTimeout(()=>reject(Error(reason)),5000)
            }
            const onEvent=ev=>{
                if (ev.type==="permission") session.answerPermission(ev.id,{allow:false})
                if (ev.type==="tool.end" && ev.snapshotRead) {
                    if (ev.ok) engineerPhase(t.key,"читает снимки")
                    log("orch.read",{key,tree:t.key,wave,jobId:id,file:ev.snapshotRead,ok:ev.ok})
                }
                if (ev.type==="text") text=ev.text
                if (ev.type==="budget.usage" && hold.progress("codex",ev.usage)) stop("Исчерпан бюджет разбора")
                if (ev.type==="error" || ev.type==="exit") reject(Error(ev.message || "Прерван разбор"))
                if (ev.type!=="turn.end") return
                usage=ev.usage
                const spent=charge("codex",usage)
                if (stopped || !ev.ok || !spent || spent>hold.amount) reject(Error(stopped || ev.why || "Проверьте расход разбора"))
                else resolve(text)
            }
            const policy={cwd,data,key:"exception:"+id,agent:true,readOnly:true,readTrees}
            const mcpServers={review_snapshot:{command:process.execPath,args:["/review-tools/dashboard/review-reader.mjs"]}}
            session=rt.start({cwd,model,env:proxyEnv(),sandbox:"read-only",readOnly:true,network:false,mcpServers,
                guardAttempts:true,monitorBudget:true,readTokens:2048},{spawn:fenced(spawn,policy,log),onEvent})
            watch=setInterval(()=>{
                try { if (!current()) stop("Маршрут остановлен или изменился") }
                catch (e) { stop(e.message) }
            },1000)
            timer=setTimeout(()=>stop("Истекло время разбора"),15*60*1000)
            session.sessionReady().then(()=>{
                if (ended || stopped || !current()) throw Error("Маршрут остановлен до отправки")
                progress(op,"sent")
                sent=true
                session.send(message)
                engineerPhase(t.key,"разбирает замечания")
            }).catch(reject)
        })
        hold.finish("codex",usage)
        if (!current()) throw Error("Слот изменился после разбора")
        engineerPhase(t.key,"проверяет ответ")
        return await apply(response)
    } finally {
        ended=true
        clearTimeout(timer)
        clearInterval(watch)
        try {
            session?.kill()
            hold.finish("codex",sent ? usage : {in:0,out:0})
            log("agent.service",{key,purpose:"orch-exception",wave,jobId:id,runtime:"codex",model,callId:hold.id,measured:!!usage,...usage})
        } finally {
            if (op) progress(op,sent ? "returned" : "rejected")
        }
    }
}
