import test from "node:test"
import assert from "node:assert/strict"
import {verifiedTurn,resumedUsage} from "./codex-usage.mjs"
import {charge} from "../dashboard/token-budget.mjs"

const session="01941f29-7c00-7000-8000-000000000001",at=Date.now()
const row=(payload,type="event_msg")=>JSON.stringify({payload,type,timestamp:new Date(at).toISOString()})
const u=(input_tokens,cached_input_tokens,output_tokens)=>({input_tokens,cached_input_tokens,output_tokens})
const count=(total_token_usage,last_token_usage)=>row({type:"token_count",info:{total_token_usage,last_token_usage}})
const base=u(2933051,2817532,5451)
const first=count(u(3071895,2944237,5907),u(138844,126705,456))
const log=[row({id:session},"session_meta"),count(base,base),row({type:"task_started",turn_id:"t"}),
    row({type:"message",role:"user",content:[{type:"input_text",text:"дифф"}]},"response_item"),
    count(base,base),first,first,count(u(3214676,3083078,6659),u(142781,138841,752)),
    count(u(3359085,3225856,7321),u(144409,142778,662)),row({type:"task_complete",turn_id:"t"})]
const opts={session,prompt:"дифф",at,usage:{in:3359085,cr:3225856,out:7321,cw:0}}
test("продолжение ревью: три обращения, повтор уведомления и сумма всей сессии",()=>{
    const result=verifiedTurn(log,opts)
    assert.equal(result.calls,3)
    assert.deepEqual(result.usage,{in:426034,cr:408324,out:1870,cw:0})
    assert.equal(charge("codex",result.usage),19580)
    assert.equal(charge("codex",result.base),120970)
})
test("не вычитаем прошлое при несовпадении номера сессии, запроса, времени либо суммы",async()=>{
    for(const diff of [{session:"other"},{at:at+61000},{prompt:"ещё"},{usage:{...opts.usage,out:7319}},
        {usage:{in:426034,cr:408324,out:1870}}])
        assert.equal(verifiedTurn(log,{...opts,...diff}),null)
    for(const cut of [log.slice(0,-1),log.filter((_,i)=>i!==7),log.filter((_,i)=>i!==1 && i!==4)])
        assert.equal(verifiedTurn(cut,opts),null)
    assert.equal(await resumedUsage(".",{...opts,session:"../file"}),null)
})

test("разовый CLI передаёт в бюджет только продолжение и сохраняет исходные показания",async t=>{
    const {runOnce}=await import("./index.mjs")
    const fs=await import("node:fs/promises"), os=await import("node:os"), path=await import("node:path")
    const home=await fs.mkdtemp(path.join(os.tmpdir(),"review-"))
    t.after(()=>fs.rm(home,{recursive:true,force:true}))
    const dir=path.join(home,"sessions","2025","01","01")
    await fs.mkdir(dir,{recursive:true})
    await fs.writeFile(path.join(dir,"rollout-test-"+session+".jsonl"),log.join("\n"))
    const raw=[{type:"thread.started",thread_id:session},
        {type:"turn.completed",usage:u(3359085,3225856,7321)}].map(v=>JSON.stringify(v)).join("\n")
    const rt={name:"codex",onceCommand:()=>({cmd:process.execPath,
        args:["-e","process.stdout.write("+JSON.stringify(raw)+")"],env:{CODEX_HOME:home}})}
    let measured
    const result=await runOnce({rt,cwd:home,readOnly:false,resume:session,prompt:opts.prompt,onUsage:v=>{measured=v}})
    assert.ok(result.ok,result.err)
    assert.equal(charge("codex",measured.usage),19580)
    assert.deepEqual(measured.accounting.total,opts.usage)
    assert.equal(measured.accounting.calls,3)
})
test("размер истории — вход и выход последнего шага, включая первый запуск",()=>{
    assert.equal(verifiedTurn(log,opts).context,145071)
    const start=[log[0],log[2],log[3],count(base,base),log.at(-1)]
    const fresh={...opts,fresh:true,usage:{in:2933051,cr:2817532,out:5451}}
    assert.equal(verifiedTurn(start,fresh).context,2938502)
    assert.equal(verifiedTurn(start,{...fresh,fresh:false}),null)
})
