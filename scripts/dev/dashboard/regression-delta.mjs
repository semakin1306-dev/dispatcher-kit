// Карта доказательств для повторного регресса. Первичный прогон, обязательные
// проверки плана и итог независимого ревью этим механизмом не заменяются.
import path from "node:path";
import { DATA, readLog } from "./config.mjs";
import { digest } from "./review-session.mjs";
import { backgroundPlan, namesOfInput, sbase } from "./regress.mjs";
import { parseTaskLog } from "./parsers.mjs";
import { PROJECT_HOOKS } from "./tasks.mjs";

const impactCache = new Map();
const proofs = new WeakMap();
function passed(j, names) {
    if (!j.factoryLog?.chars || !j.factoryLog.hash) return false;
    const known = proofs.get(j);
    if (known?.hash === j.factoryLog.hash && known.input === j.input) return known.ok;
    const log = readLog(j.id).slice(0,j.factoryLog.chars);
    if (log.length !== j.factoryLog.chars || digest(log) !== j.factoryLog.hash) return false;
    const parsed = parseTaskLog(log,j.task);
    const green = new Set(parsed.passed.map(sbase));
    const red = new Set(parsed.failed.map(sbase));
    // Если файл встретился и в PASS, и в FAIL, перенос исключён.
    for (const name of red) green.delete(name);
    const ok = j.status==="ok" ? !red.size && names.every(name=>green.has(name))
        : red.size && names.every(name=>green.has(name)||red.has(name)) ? green : false;
    proofs.set(j,{hash:j.factoryLog.hash,input:j.input,ok});
    return ok;
}

// Проверяем источник целиком, а результат сохраняем по каждому файлу.
// Фильтр без точного списка имён запрещает перенос для всей задачи.
export function provenSpecs(task, history, review, impact, parse=namesOfInput, confirm=passed) {
    const proven = new Map(), blocked = new Set(), failures = new Map();
    if (!impact?.tasks.includes(task)) return proven;
    for (const x of impact.affected) {
        if (x.task!==task) continue;
        const names=parse(task,x.input);
        if (!names?.length) return proven;
        for (const name of names) blocked.add(name);
    }
    let failedAll=0;
    for (const x of history) {
        if (x.task!==task || x.status!=="fail") continue;
        const names=parse(task,x.input), at=x.endedAt || Infinity;
        if (!names?.length) failedAll=Math.max(failedAll,at);
        else {
            const green=x.code===1 && !x.envFail && !x.infra && !x.cancelled && confirm(x,names);
            for (const name of names) {
                if (green instanceof Set && green.has(name)) continue;
                failures.set(name,Math.max(failures.get(name)||0,at));
            }
        }
    }
    for (const j of history) {
        const partial=j.status==="fail" && j.code===1;
        if (j.task!==task || !(partial || (j.status==="ok" && j.code===0)) || !(j.endedAt<=review.startedAt) || j.endedAt<=failedAll ||
            !j.auto || j.dry || j.skipped || j.force || j.infra || j.envFail || j.quarantine ||
            j.cancelled || j.splitOf || j.splitParent || j.factoryWave!==review.reviewWave || !j.treeSha || j.treeSha!==review.treeSha ||
            j.factoryStart!==review.audit.content || j.factoryEnd!==j.factoryStart || j.fpStart!==review.fpStart || j.fpEnd!==j.fpStart) continue;
        const source = parse(j.task,j.input);
        if (!source?.length) continue;
        const green=confirm(j,source);
        if (!green || (partial && !(green instanceof Set))) continue;
        for (const name of source) {
            if (partial && !green.has(name)) continue;
            if (!blocked.has(name) && !(failures.get(name)>=j.endedAt)) proven.set(name,j.id);
        }
    }
    return proven;
}

export function packetSources(names,proven) {
    if (!names?.length || !names.every(n=>proven.has(n))) return null;
    return [...new Set(names.map(n=>proven.get(n)))];
}

export async function regressionReuse(t,base,plan,jobs,byTask=new Map()) {
    const reused = new Map();
    const wave = (t.wagon || t.wave || "").toUpperCase();
    if (!PROJECT_HOOKS.regressionDelta || !wave || !t.fp || !base || !plan.length) return reused;
    const history = jobs.filter(j=>j.tree===t.key);
    for (const review of previousSnapshots(history,wave,t.fp)) {
        await addProofs(t,base,plan,history,wave,review,byTask);
    }
    for (const item of plan) {
        const proven=byTask.get(item.task);
        if (!proven) continue;
        const ids=packetSources(namesOfInput(item.task,item.input),proven);
        if (ids) reused.set(item,ids);
    }
    return reused;
}

// Новый вердикт на текущем коде не отменяет зачтённые пакеты. Для второй
// правки сравниваем каждый источник напрямую с текущими файлами, без цепочки доверия.
export function previousSnapshots(history,wave,fp) {
    const seen = new Set([fp]), result = [];
    for (const j of [...history].reverse()) {
        if (j.task!=="review" || j.reviewWave!==wave || !j.review?.verdict || seen.has(j.fpStart)) continue;
        seen.add(j.fpStart);
        result.push(j);

    }
    return result;
}

async function addProofs(t,base,plan,history,wave,review,byTask) {
    // Каждый источник с прежней базы сравнивается напрямую с новым снимком.
    const synced=!!t.syncedReview?.originalBase && t.syncedReview.base===base && t.syncedReview.originalBase===review.audit?.base;
    if (!review?.audit?.strict || !review.audit.complete || (!synced && review.audit.base!==base) || review.cancelled ||
        !review.fpStart || review.fpStart!==review.fpEnd || review.fpStart===t.fp || !/^[a-f0-9]{64}$/.test(review.audit.content)) return;
    const now = history.findLast(j=>j.factoryWave===wave && j.status==="ok" && j.fpStart===t.fp && j.fpEnd===t.fp &&
        j.endedAt>review.endedAt && (synced ? j.factoryEnd===t.syncedReview.content : j.treeSha===review.treeSha) && j.factoryEnd && j.factoryStart===j.factoryEnd);
    if (!now) return;
    const content = review.audit.content;
    const previous = {dir:path.join(DATA,"audit","trees",content),content};
    const key = JSON.stringify([t.key,base,wave,t.fp,content,now.factoryEnd]);
    if (!impactCache.has(key)) {
        if (impactCache.size>=24) impactCache.delete(impactCache.keys().next().value);
        const pending = backgroundPlan([],t.path,false,{previous,current:now.factoryEnd}).catch(e=>{
            console.warn("Полный регресс",t.key,e.message);
            return null;
        });
        impactCache.set(key,pending);
    }
    const impact = await impactCache.get(key);
    if (!impact) return;
    for (const task of new Set(plan.map(x=>x.task))) {
        if (!impact.tasks.includes(task)) continue;
        const index=byTask.get(task) || new Map();
        for (const [name,id] of provenSpecs(task,history,review,impact)) {
            if (!index.has(name)) index.set(name,id);
        }
        byTask.set(task,index);
    }
}
