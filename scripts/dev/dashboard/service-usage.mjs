import { FlashTransportError } from "./flash.mjs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DATA, DRY, logEvent } from "./config.mjs";
import { epicOfKey } from "./trees.mjs";
import { snapNow } from "./snapshot.mjs";
import { createBudget } from "./token-budget.mjs";

export const budget = !DRY && process.env.DASH_TOKEN_BUDGET
    ? createBudget(path.join(DATA,"token-budget.json"),JSON.parse(process.env.DASH_TOKEN_BUDGET),logEvent,()=>snapNow()?.trees) : null;

export function reserveBudget(key,wave,kind,chars,context=0,delta=false,model="",session="",repair=false,operationId="",issue=false,screenId,runtime="",formatPrevious) {
    if (!budget) return null;
    const epic = epicOfKey(key);
    try {
        return budget.reserve({epic,key,wave:wave || "",kind,chars,context,delta,model,session,repair,operationId,issue,screenId,runtime,formatPrevious});
    } catch (e) {
        logEvent("budget.refused",{epic,key,wave,kind,why:e.message});
        throw e;
    }
}

export const meter = (key, purpose, wave, jobId, meta = {}) => ({ runtime, model, usage, ok, accounting }) => {
    logEvent("agent.service", { key, purpose, wave, jobId, runtime, model, ok, callId: randomUUID(), ...meta, accounting, measured: !!usage, ...usage });
};

// Раздельное резервирование каждой попытки, включая резервную модель и каждый фрагмент.
export async function paidCall(run, opts, key, wave, kind="service", admitted) {
    // Новый план меняет объём проверки, даже когда сессия модели та же.
    const delta=kind==="review" && !!opts.resume && !opts.replan && opts.rt?.name==="codex";
    const hold=reserveBudget(key,wave,kind,opts.prompt?.length || 0,
        opts.resume && kind==="review" ? opts.reviewContext ?? 0 : 0,delta,opts.model,opts.resume,false,"",false,opts.screenId,opts.rt?.name || opts.runtimeName);
    try {
        admitted?.(hold?.id);
        return await run({...opts,onUsage:({screenReceipt,...data})=>{
            hold?.finish(data.runtime,data.usage,data.accounting,screenReceipt);
            opts.onUsage?.(data);
        }});
    } catch (e) {
        if (kind==="screen" && e instanceof FlashTransportError) hold?.finish("opencode",null,{basis:"flash-interrupted"});
        throw e;
    } finally {
        // Нет показаний — не выдаём те же токены другому вызову.
        hold?.finish("",null);
    }
}
