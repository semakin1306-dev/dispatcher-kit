import { parentPort, workerData } from "node:worker_threads";
import { domainSpecs, regressPlan } from "./regress.mjs";
import { verifiedChanges } from "./audit-tree.mjs";
import { PROJECT_HOOKS } from "./tasks.mjs";

export function affectedSpecs(changes,before,after,plan=regressPlan) {
    // Ищем потребителей по обе стороны изменения, но лишь там, где файл
    // существовал. Иначе новый модуль даёт ложный полный прогон на старой базе.
    const side=(root,flag)=>{
        const paths=changes.filter(c=>!c[flag]).map(c=>c.file);
        return paths.length ? plan(paths,root,plan===regressPlan ? {delta:true} : false) : [];
    };
    return [...side(before,"added"),...side(after,"removed")];
}

// Проект классифицирует всю разницу отдельно для каждой задачи.
// Без полной классификации область остаётся на обязательном прогоне.
export function scopedImpact(changes, scopes, before, after, plan=regressPlan, domain=domainSpecs) {
    const tasks=[], affected=[], blocked={};
    for (const [task,scope] of Object.entries(scopes)) {
        if (!changes.length || !changes.every(c=>["local","domain","independent"].includes(scope?.files?.[c.file]))) continue;
        const local=changes.filter(c=>scope.files[c.file]==="local");
        const rows=affectedSpecs(local,before,after,plan).filter(x=>x.task===task);
        if (local.length && !rows.length) continue;
        if (changes.some(c=>scope.files[c.file]==="domain")) {
            const a=domain(before,task,scope.marker), b=domain(after,task,scope.marker);
            if (!a?.length || !b?.length) continue;
            blocked[task]=[...new Set([...a,...b])];
        }
        affected.push(...rows);
        tasks.push(task);
    }
    return {tasks,affected,blocked,paths:changes.map(c=>c.file)};
}

async function impact({files,dir,expand,delta}) {
    if (!delta) return regressPlan(files,dir,expand);
    const {previous,current} = delta;
    const changes = await verifiedChanges(previous,dir,current);
    const tasks = PROJECT_HOOKS.regressionDelta?.({changes});
    if (tasks?.scopes) return scopedImpact(changes,tasks.scopes,previous.dir,dir);
    if (!Array.isArray(tasks) || !tasks.length) return null;
    const paths = changes.map(c=>c.file);
    // Важно сохранить потребителей, у которых связь с модулем исчезла при правке.
    const affected = affectedSpecs(changes,previous.dir,dir);
    return {tasks,paths,affected};
}
if (parentPort) parentPort.postMessage(await impact(workerData));
