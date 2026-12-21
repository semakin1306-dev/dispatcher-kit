// Это диагностика связки, а не допуск на слияние. Один результат на текущий
// состав файлов, один отложенный повтор при временной ошибке окружения.
export function dependencyPreviews(now=Date.now) {
    const state=new Map()
    const active=new Set()
    async function run(slot,deps,preview,report) {
        const key=slot.key
        const signature=JSON.stringify([slot,...deps].map(t=>[t.key,t.branch,t.fp,t.reviewDocs,t.reviewScope]))
        const last=state.get(key)
        const same=last?.signature===signature
        if (active.has(key) || (same && (!last.retryAt || now()<last.retryAt))) return
        active.add(key)
        try {
            const result=await preview({slot,deps})
            // Проект может не поддерживать предварительную проверку этой связки.
            if (result==null) {
                state.set(key,{signature})
                return
            }
            if (!result.ok) throw Object.assign(Error(result.why || "Проверка связки не прошла"),{retryable:result.retryable})
            state.set(key,{signature})
            report({ok:true,cached:!!result.cached})
        } catch(e) {
            const temporary=e?.retryable===true || ["ETIMEDOUT","ECONNRESET","EAI_AGAIN","EBUSY","EAGAIN"].includes(e?.code)
            const retryAt=!same && temporary ? now()+60000 : 0
            state.set(key,{signature,retryAt})
            report({ok:false,why:String(e?.message || e).slice(0,200),retryAt})
        } finally { active.delete(key) }
    }
    return {run}
}
