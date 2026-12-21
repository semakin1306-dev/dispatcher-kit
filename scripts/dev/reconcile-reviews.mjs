// Проверка накопительных показаний Codex. Без --apply ничего не записывает.
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import {parseEnv} from "node:util"
import {projectFile} from "./project.mjs"
import {DATA,EVENTS_JSONL,RUNS_JSONL,DRY} from "./dashboard/config.mjs"
import {charge,createBudget} from "./dashboard/token-budget.mjs"
import {readEventJournal,appendEvent} from "./dashboard/event-journal.mjs"
import {sandboxHome} from "./dashboard/sandbox.mjs"
import {resumedUsage} from "./runtimes/codex-usage.mjs"

const apply=process.argv.includes("--apply")
if (apply && DRY) throw Error("Сухой режим")
const jobs=new Map()
for(const line of fs.readFileSync(RUNS_JSONL,"utf8").split("\n")){
    if (!line.includes("reviewSessions")) continue
    try {const j=JSON.parse(line); jobs.set(j.id,j)} catch { /* неполная запись */ }
}
const events=readEventJournal(EVENTS_JSONL,Infinity).rows
const config=path.join(path.dirname(projectFile()),"project","factory.env")
const policy=process.env.DASH_TOKEN_BUDGET || (fs.existsSync(config) && parseEnv(fs.readFileSync(config,"utf8")).DASH_TOKEN_BUDGET)
const book=policy && createBudget(path.join(DATA,"token-budget.json"),JSON.parse(policy))
const seen=new Set()
let before=0,after=0,n=0,unknown=0
for(const e of events){
    if (e.type!=="agent.service" || !e.continued || (e.accounting && e.accounting.basis!=="unverified") || !e.measured || e.runtime!=="codex" ||
        !/^review-[A-Z]$/.test(e.purpose) || !e.callId || seen.has(e.callId)) continue
    seen.add(e.callId)
    const job=jobs.get(e.jobId), prior=job?.reviewSessions?.[e.purpose.slice(-1)]
    if (!prior?.id || job.tree!==e.key) {unknown++; continue}
    const home=prior.profile ? sandboxHome(DATA,"once:"+e.model,"",prior.profile) : process.env.CODEX_HOME || path.join(os.homedir(),".codex")
    const total={in:e.in,cr:e.cr,out:e.out,cw:e.cw || 0}
    const proof=await resumedUsage(home,{session:prior.id,at:e.at,usage:total})
    if (!proof || !charge("codex",proof.usage) || !charge("codex",proof.base)) {unknown++; continue}
    const {callId,key,jobId,epic,purpose,wave}=e
    const fix={key,jobId,epic,purpose,wave,callId,total,...proof}
    if (apply) {
        if (job.reviewReservation) {
            if (!book) throw Error("Для сверки необходим бюджет установки")
            book.reconcileReview({...fix,id:job.reviewReservation})
        }
        appendEvent(EVENTS_JSONL,{type:"review.usage.corrected",at:Date.now(),...fix})
    }
    const a=charge("codex",total), b=charge("codex",proof.usage)
    console.log(jobId,purpose,a,"→",b)
    n++;before+=a;after+=b
}
console.log({apply,n,unknown,before,after,duplicate:before-after})
