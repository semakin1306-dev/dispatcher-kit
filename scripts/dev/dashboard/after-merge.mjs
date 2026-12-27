// Проверяем общий staging после серии успешных вливов. Адрес проверки хранится
// на самом задании влива. После рестарта старые вливания без заказа не запускаем.
import { MAIN, PROJECT } from "../slots.mjs";
import { DRY, logEvent, logPath, settings } from "./config.mjs";
import { git } from "./git.mjs";
import { jobList } from "./jobs.mjs";
import { late } from "./late.mjs";
import { sendWhenFree } from "./agents.mjs";
import { mergedBranches } from "./idle.mjs";
import { snapNow } from "./snapshot.mjs";
import { epicOfKey, orchOfKey } from "./trees.mjs";
import { TASKS, stepOfTask } from "./tasks.mjs";
import { failingSpecs, realFail } from "./regress.mjs";
import { afterMergePlan, afterMergeRedText, commitSha, regressionBatch, regressionRoute } from "./after-merge-rules.mjs";
import { epicPaused } from "./epic-pause.mjs";
import { drainState } from "./epics.mjs";
import { enabled } from "./modules.mjs";
import { stagingSlot } from "./settings.mjs";
import { shardApi } from "./shard.mjs";

const { enqueue, flushRuns } = late("runner.mjs", ["enqueue", "flushRuns"]);
const STG = "orchestrator-staging";
const unique = xs => [...new Set(xs.filter(Boolean))];
const live = j => ["queued","waiting","running"].includes(j.status);
const fullEnabled = () => PROJECT.fullRun && PROJECT.fullRun.runDir!==false &&
    enabled("machines") && shardApi().on && !!TASKS[PROJECT.fullRun.task];
const automatic = key => settings.autoTrain || stagingSlot(settings,key);
const allowed = key => !settings.autoTrainOff?.[key] && !epicPaused(epicOfKey(key));
const eligible = j => j.regressionPending && !epicPaused(j.epic) && j.regressionPending.keys.every(allowed);

function finish(group,sha,route,ids=[]) {
    for (const j of group) {
        // Отмечаем только постановку, результат определяет штатная проверка SHA.
        j.stagingRegression={sha,route,ids};
        delete j.regressionPending;
    }
    flushRuns();
}

export function afterMergeRuns(done) {
    if (DRY || done?.task!=="merge" || done.status!=="ok" || done.cancelled || done.regressionPending ||
        done.stagingRegression || (!fullEnabled() && !PROJECT.stations.afterMerge?.length)) return;
    const branches=unique([...Object.keys(done.mergeSha || {}),...mergedBranches(done)]);
    const commits=unique(Object.values(done.mergeSha || {}));
    const keys=unique([done.slot,...(snapNow()?.trees || []).filter(t=>branches.includes(t.branch)).map(t=>t.key)]);
    if (!commits.length || !commits.every(commitSha) || !keys.length || keys.some(k=>settings.autoTrainOff?.[k])) return;
    // Ручному вливу при отключённом автопоезде остаются настроенные соседние
    // наборы. Само последующее включение автоматики не расширяет этот заказ.
    const full=!!fullEnabled() && keys.every(automatic);
    if (!full && !PROJECT.stations.afterMerge?.length) return;
    done.regressionPending={keys,branches,commits,full,at:Date.now()};
    flushRuns();
    logEvent("aftermerge.pending",{tree:STG,from:done.id,commits});
}

async function stagingHead() {
    const [branch,head,status]=await Promise.all([
        git(MAIN,["branch","--show-current"]),git(MAIN,["rev-parse","HEAD"]),
        git(MAIN,["status","--porcelain","--untracked-files=no"])
    ]);
    return branch.ok && branch.out==="staging" && head.ok && commitSha(head.out) &&
        status.ok && !status.out ? head.out : "";
}

async function neighbors(entries,ctx,current) {
    const files=[];
    for (const sha of ctx.commits) {
        const r=await git(MAIN,["diff","--name-only","-z",sha+"^1",sha,"--"],60000,true);
        if (!r.ok) return;
        files.push(...r.out.split("\0").filter(Boolean));
    }
    const ids=[];
    for (const e of afterMergePlan(entries,unique(files))) {
        const task=TASKS[e.task];
        if (!task || !current() || await stagingHead()!==ctx.sha) return;
        const input=task.input ? e.input || "" : "";
        const same=j=>j.tree===STG && j.task===e.task && (j.input || "")===input;
        const existing=jobList().find(j=>same(j) && j.afterMerge?.sha===ctx.sha);
        if (existing) { ids.push(existing.id); continue; }
        if (jobList().some(j=>same(j) && live(j)) || !current()) return;
        const j=await enqueue({treeKey:STG,cwd:MAIN,label:task.label+" · после влива",taskId:e.task,input,
            lane:task.lane,steps:[stepOfTask(task,MAIN,input)],
            extra:{auto:true,noSplit:true,by:"после влива "+ctx.from,afterMerge:{...ctx}}});
        // Очередь могла вернуть близнеца, запущенного вручную на другом коде.
        if (j?.afterMerge?.sha!==ctx.sha) return;
        ids.push(j.id);
    }
    return unique(ids);
}

let running=false;
export async function afterMergeTick(now=Date.now()) {
    if (DRY || running || drainState()) return;
    // Пауза одного эпика не удерживает запросы других эпиков.
    const pending=regressionBatch(jobList().filter(eligible),now);
    if (!pending.length) return;
    const current=()=>!drainState() && pending.every(eligible) && !jobList().some(j=>j.task==="merge" &&
        (live(j) || eligible(j) && !pending.includes(j)));
    const full=()=>fullEnabled() && pending.some(j=>j.regressionPending?.full && j.regressionPending.keys.every(automatic));
    if (!current()) return;
    running=true;
    try {
        const sha=await stagingHead();
        if (!sha || !current()) return;
        const collect=k=>unique(pending.flatMap(j=>j.regressionPending[k]));
        const commits=collect("commits");
        // HEAD мог сдвинуться при другом вливе. Без доказанной связи не
        // приписываем старому вагону проверки постороннего коммита.
        for (const commit of commits) {
            if (commit===sha) continue;
            const r=commitSha(commit) && await git(MAIN,["merge-base","--is-ancestor",commit,sha]);
            if (r?.ok) continue;
            if (r && (r.hung || r.err)) return;
            finish(pending.filter(j=>j.regressionPending.commits.includes(commit)),sha,"stale");
            logEvent("aftermerge.stale",{tree:STG,sha,commit});
            return;
        }
        const ctx={sha,keys:collect("keys"),branches:collect("branches"),commits,from:pending.map(j=>j.id).join(",")};
        const api=shardApi(), run=api.summary(), entries=PROJECT.stations.afterMerge || [];
        const route=regressionRoute({sha,run,full:full(),neighbors:entries.length,
            preparing:full() && api.pub().prep?.status==="running"});
        if (route==="wait" || !current()) return;
        if (route==="off") return finish(pending,sha,route);
        let ids;
        if (route==="full") {
            const ready=()=>current() && full() && !jobList().some(j=>j.tree===STG && j.task===PROJECT.fullRun.task && live(j));
            if (!ready()) return;
            const r=await api.start({by:"после влива "+ctx.from,afterMerge:{sha,ready}});
            if (!r.ok) {
                if (r.deferred || !ready() || api.summary()?.status==="running") return;
                // Один отложенный повтор запуска на том же SHA. Если подготовка
                // снова не удалась, остаются соседние наборы без зачёта fullRun.
                const retry=!pending.some(j=>j.regressionPending.retrySha===sha);
                for (const j of pending) {
                    if (retry) Object.assign(j.regressionPending,{retrySha:sha,retryAt:now+300000});
                    else j.regressionPending.full=false;
                }
                flushRuns();
                logEvent(retry?"aftermerge.wait":"aftermerge.full.failed",
                    {tree:STG,sha,from:ctx.from,why:String(r.error || "").slice(0,200)});
                return;
            }
            const started=api.summary();
            if (!started || started.id!==r.id || started.sha!==sha) return;
            ids=[r.id];
        } else if (route==="neighbors") {
            ids=await neighbors(entries,ctx,current);
            if (!ids) return;
        } else ids=[run.id];
        finish(pending,sha,route,ids);
        logEvent("aftermerge.queued",{tree:STG,sha,route,from:ctx.from,keys:ctx.keys.join(","),jobs:ids.join(",")});
    } finally { running=false; }
}

/** Красное соседнего набора передаём только владельцам проверенного коммита. */
export async function afterMergeDone(job) {
    if (!job?.afterMerge || !["ok","fail"].includes(job.status) || DRY) return;
    const {sha,keys=[],branches=[]}=job.afterMerge;
    if (!commitSha(sha) || !job.cleanAtStart || !job.fpStart || job.fpStart!==job.fpEnd ||
        await stagingHead()!==sha) {
        job.afterMerge.stale=true;
        job.status="interrupted";
        job.summary="За время проверки staging изменился или его состояние не подтверждено";
        logEvent("aftermerge.stale",{tree:STG,id:job.id,sha});
        return;
    }
    logEvent("aftermerge.end",{tree:STG,id:job.id,sha,task:job.task,status:job.status,keys:keys.join(",")});
    if (job.status!=="fail" || !realFail(job) || drainState()) return;
    let specs=[];
    try { specs=failingSpecs(job.id); } catch { }
    const text=afterMergeRedText({label:TASKS[job.task]?.label || job.task,input:job.input || "",jobId:job.id,
        log:String(logPath(job.id)).replace(/\\/g,"/"),branches,specs});
    const orchs=new Set();
    for (const k of keys.filter(allowed)) {
        sendWhenFree(k,text);
        const o=orchOfKey(k);
        if (o) orchs.add(o);
    }
    for (const o of orchs) sendWhenFree(o,text.replace("[Диспетчерская] ","[Диспетчерская, копия оркестратору] "));
}
