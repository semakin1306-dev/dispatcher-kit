// after-merge.mjs — соседние наборы после влива (stations.afterMerge): после удачного влива ветки или поезда ставит на
// staging наборы, которые задевают тронутые вливом файлы, а красный итог отдаёт владельцу влитой волны (агенту слота или
// поезда) и оркестратору его эпика. Правила — after-merge-rules.mjs.
import { MAIN, PROJECT } from "../slots.mjs";
import { DRY, logEvent, logPath } from "./config.mjs";
import { git } from "./git.mjs";
import { jobList } from "./jobs.mjs";
import { late } from "./late.mjs";
import { sendWhenFree } from "./agents.mjs";
import { mergedBranches } from "./idle.mjs";
import { snapNow } from "./snapshot.mjs";
import { orchOfKey } from "./trees.mjs";
import { TASKS, stepOfTask } from "./tasks.mjs";
import { failingSpecs, realFail } from "./regress.mjs";
import { afterMergePlan, afterMergeRedText } from "./after-merge-rules.mjs";

const { enqueue } = late("runner.mjs", ["enqueue"]);
const STG = "orchestrator-staging";

/** Удачный влив done → поставить соседние наборы на staging. → поставленные (или дополненные) задачи. */
export async function afterMergeRuns(done) {
    const entries = PROJECT.stations.afterMerge || [];
    if (DRY || !entries.length || !done || done.task !== "merge" || done.status !== "ok")
        return [];
    const branches = mergedBranches(done);
    const keys = [...new Set([done.slot, ...((snapNow() && snapNow().trees) || []).filter((t) => branches.includes(t.branch)).map((t) => t.key)].filter(Boolean))];
    const files = [];
    for (const sha of Object.values(done.mergeSha || {})) {
        const r = await git(MAIN, ["diff", "--name-only", sha + "^1", sha], 60000, true);
        if (r.ok)
            files.push(...String(r.out || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean));
    }
    const out = [];
    for (const e of afterMergePlan(entries, [...new Set(files)])) {
        const task = TASKS[e.task];
        if (!task)
            continue;
        const input = task.input ? e.input || "" : "";
        // Тот же набор уже ждёт в очереди: он пойдёт на свежем staging и проверит и этот влив — дописать владельцев.
        const q = jobList().find((j) => j.tree === STG && j.afterMerge && j.task === e.task && (j.input || "") === input && j.status === "queued");
        if (q) {
            q.afterMerge.keys = [...new Set([...q.afterMerge.keys, ...keys])];
            q.afterMerge.branches = [...new Set([...q.afterMerge.branches, ...branches])];
            out.push(q);
            continue;
        }
        const j = await enqueue({ treeKey: STG, cwd: MAIN, label: task.label + " · после влива", taskId: e.task, input, lane: task.lane, steps: [stepOfTask(task, MAIN, input)],
            extra: { auto: true, by: "после влива " + done.id, afterMerge: { keys, branches, from: done.id } } }).catch((err) => {
            console.error("наборы после влива:", err.message);
            return null;
        });
        if (j)
            out.push(j);
    }
    if (out.length)
        logEvent("aftermerge.queued", { tree: STG, from: done.id, keys: keys.join(","), jobs: out.map((j) => j.id).join(",") });
    return out;
}

/** Итог набора после влива: красное по коду — владельцам влитых волн и оркестраторам их эпиков (по одному письму). */
export function afterMergeDone(job) {
    if (!job || !job.afterMerge || !["ok", "fail"].includes(job.status))
        return;
    logEvent("aftermerge.end", { tree: STG, id: job.id, task: job.task, status: job.status, keys: (job.afterMerge.keys || []).join(",") });
    if (job.status !== "fail" || !realFail(job) || DRY)
        return;
    let specs = [];
    try {
        specs = failingSpecs(job.id);
    }
    catch { }
    const text = afterMergeRedText({ label: (TASKS[job.task] || {}).label || job.task, input: job.input || "", jobId: job.id, log: String(logPath(job.id)).replace(/\\/g, "/"),
        branches: job.afterMerge.branches || [], specs });
    const orchs = new Set();
    for (const k of job.afterMerge.keys || []) {
        sendWhenFree(k, text);
        const o = orchOfKey(k);
        if (o)
            orchs.add(o);
    }
    for (const o of orchs)
        sendWhenFree(o, text.replace("[Диспетчерская] ", "[Диспетчерская, копия оркестратору] "));
}
