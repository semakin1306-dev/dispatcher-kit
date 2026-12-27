// После рестарта можно продолжить доставку ошибки проверки типов, только если
// прежний закрытый журнал, команда и входы всё ещё относятся к этому слоту.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { childEnv } from "../runtimes/child-env.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");

// Внешняя обвязка, установленный компилятор и Node не входят в снимок Git.
// В runs сохраняется только отпечаток, без значений переменных окружения.
export function stampCheck(job, dir) {
    if (job.task !== "typecheck" || job.steps?.length !== 1 || !job.steps[0]?.text ||
        job.runOn && job.runOn !== "local" || job.env || job.workerEnv || job.runDir) return;
    try {
        const step = job.steps[0];
        const env = childEnv("job", {extra:{FORCE_COLOR:"0", ...step.env}});
        const files = [process.execPath, path.join(dir,"node_modules"),
            path.join(dir,"node_modules",".modules.yaml"), path.join(dir,"node_modules","typescript","package.json"),
            path.join(dir,"node_modules","typescript","lib","tsc.js")];
        for (const match of step.text.matchAll(/"([^"]+)"|'([^']+)'|([^\s"']+)/g)) {
            const arg = match[1] || match[2] || match[3];
            if (path.isAbsolute(arg) && /\.(?:[cm]?js|sh|ps1)$/i.test(arg)) files.push(arg);
        }
        const versions = files.map(file => {
            const s = fs.statSync(file,{throwIfNoEntry:false});
            return s && [file,s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs];
        });
        return hash(JSON.stringify([job.steps,process.version,process.platform,process.arch,versions,
            Object.keys(env).sort().map(key=>[key,env[key]])]));
    } catch { return; }
}

// Ограничиваемся диагностикой в исходнике. Например, отсутствие модуля
// или деклараций типов может пройти после восстановления зависимостей.
function sourceError(log) {
    const errors = stripVTControlCharacters(log).split("\n").filter(line=>/error TS\d+/.test(line));
    return errors.length && errors.every(line=>
        /\.[cm]?tsx?\(\d+,\d+\):\s*error TS(?:2304|2322|2339|2345|2353|2367|2551|2552|2554|2741):/.test(line));
}

export async function pendingTypeError({t,jobs,task,steps,read,proof,pending=j=>j.resultPending}) {
    if (task !== "typecheck" || !t.fp || !t.tree || !t.branch || !t.path ||
        !t.epic || !t.exists || t.readOnly || t.archived || t.verdict?.merged || t.fpHeldSince ||
        t.plannedBranch && t.branch!==t.plannedBranch) return;
    const wave=(t.wagon || t.wave || "").toUpperCase();
    const j=jobs.findLast(x=>x.tree===t.key && x.task===task);
    if (!j || !pending(j) || j.reported || !j.auto || !j.endedAt || j.input || j.status!=="fail" || j.code!==1 ||
        j.force || j.cancelled || j.timedOut || j.hung || j.dry || j.skipped || j.retryAt || j.retryOf || j.envRetryOf ||
        j.infra || j.envFail || j.factoryError || j.quarantine || j.splitParent || j.splitOf || j.pipeline || j.baseline ||
        j.epic!==t.epic || !wave || j.factoryWave!==wave || j.resultBranch!==t.branch || j.treeSha!==t.tree ||
        j.fpStart!==t.fp || j.fpEnd!==t.fp || !j.factoryStart || j.factoryStart!==j.factoryEnd ||
        !j.checkStampStart || j.checkStampStart!==j.checkStampEnd || !j.factoryLog?.chars) return;
    try {
        const sameCommand=()=>stampCheck({task,steps},t.path)===j.checkStampStart;
        if (!sameCommand()) return;
        const log=read(j.id)?.slice(0,j.factoryLog.chars);
        if (!log || log.length!==j.factoryLog.chars || hash(log)!==j.factoryLog.hash || !sourceError(log)) return;
        const current=await proof(t.path,[{task,input:""}]);
        const entries=Object.entries(current.inputs);
        if (current.content!==j.factoryStart || !sameCommand() ||
            entries.length!==Object.keys(j.proofInputsStart || {}).length ||
            entries.some(([rule,value])=>!value || value!==j.proofInputsStart?.[rule] || value!==j.proofInputsEnd?.[rule])) return;
        if (pending(j) && !j.reported && jobs.findLast(x=>x.tree===t.key && x.task===task)===j) return j;
    } catch { /* Без подтверждения оставляем штатный прогон. */ }
}
