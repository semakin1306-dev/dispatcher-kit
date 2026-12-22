import { parentPort, workerData } from "node:worker_threads";
import { regressPlan } from "./regress.mjs";
import { verifiedChanges } from "./audit-tree.mjs";
import { PROJECT_HOOKS } from "./tasks.mjs";

export function affectedSpecs(changes,before,after,plan=regressPlan) {
    // Ищем потребителей по обе стороны изменения, но лишь там, где файл
    // существовал. Иначе новый модуль даёт ложный полный прогон на старой базе.
    const side=(root,flag)=>{
        const paths=changes.filter(c=>!c[flag]).map(c=>c.file);
        return paths.length ? plan(paths,root,false) : [];
    };
    return [...side(before,"added"),...side(after,"removed")];
}

async function impact({files,dir,expand,delta}) {
    if (!delta) return regressPlan(files,dir,expand);
    const {previous,current} = delta;
    const changes = await verifiedChanges(previous,dir,current);
    const tasks = PROJECT_HOOKS.regressionDelta?.({changes});
    if (!Array.isArray(tasks) || !tasks.length) return null;
    const paths = changes.map(c=>c.file);
    // Важно сохранить потребителей, у которых связь с модулем исчезла при правке.
    const affected = affectedSpecs(changes,previous.dir,dir);
    return {tasks,paths,affected};
}
if (parentPort) parentPort.postMessage(await impact(workerData));
