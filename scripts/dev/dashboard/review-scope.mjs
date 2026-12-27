import { completionPlan } from "./completion.mjs";
import { randomUUID } from "node:crypto";
import { factory } from "../factory.mjs";
import { feature } from "./reliability.mjs";
import fs from "node:fs";
import { git } from "./git.mjs";
import { digest } from "./review-session.mjs";

const auditRules = digest(fs.readFileSync(new URL("../prompts/audit-packet.md",import.meta.url)));
const rules = digest(["review-rules","review-format","review-class","review-group","review-recheck"]
    .map(name => fs.readFileSync(new URL("../prompts/"+name+".md",import.meta.url),"utf8")).join("\n"));
export function belongsToWave(j, t) {
    if (j.tree !== t.key || j.task !== "review") return false;
    const wave = t.wagon || t.wave;
    if (j.reviewWave) return j.reviewWave.toUpperCase() === wave?.toUpperCase();
    return !t.train || !!wave && !!j.wagons?.waves?.includes(wave);
}

// Предмет проверки отличается от отпечатка исходников. Даже без правок смена базы и плана важна.
export async function reviewScope(t, file, common) {
    const wave = t.wagon || t.wave || "";
    const base = common || (await git(t.path, ["merge-base", "staging", "HEAD"])).out;
    if (!base) throw Error("Нет базы ревью");
    const plan = file ? digest(completionPlan(fs.readFileSync(file,"utf8"))) : "";
    const parent = t.train && wave ? await wagonParent(t.path, wave) : "";
    return digest(JSON.stringify([t.epic, t.key, wave, base, parent === base ? "" : parent, plan, feature('audit') ? rules+auditRules+(factory('proof') ? 'proof-v1' : '') : rules]));
}

export async function wagonParent(dir, wave) {
    if (!/^WV-\d{4}$/.test(wave)) throw Error("Нет номера вагона ревью");
    const log = await git(dir, ["log", "--first-parent", "--format=%P", "--extended-regexp", "--grep=^Wave:[[:space:]]+" + wave + "[[:space:]]*$", "staging..HEAD"]);
    if (!log.ok) throw Error("Не удалось определить начало вагона");
    return log.out.trim().split("\n").at(-1).split(" ")[0];
}

export function planReady(t) {
    const v = t?.verdict;
    return !!v && !t.planError && ["ok","notneeded"].includes(v.build) &&
        ["green","notneeded"].includes(v.guards) && ["green","notneeded"].includes(v.tests) &&
        !!t.proofChecks?.length && t.proofChecks.every(p => p.state === "ok");
}

export function checksReady(t) {
    return planReady(t) && (t.verdict.regress === undefined ? !t.regress?.length :
        ["green","notneeded"].includes(t.verdict.regress));
}

// Не подменяем явные проверки плана соседними тестами той же команды.
export function deferRegression(t, task, input = "") {
    if (!t?.stages?.some(s => s.id === "review" && !s.done)) return false;
    const same = p => p.task === task && (p.input || "") === input;
    if ([...t.proofChecks || [],...t.presets || [],...t.defaultChecks || []].some(same)) return false;
    return !planReady(t) && !!t.regress?.some(same);
}

// После перезапуска мог измениться локальный конфиг сканера. До перезапуска
// повторяем постоянный отказ только при изменении кода, документов, плана или базы.
export const preflightSession = randomUUID();
export function preflightBlock(job,t) {
    if (!job || job.status!=="fail" || job.reviewInvoked || job.review?.verdict ||
        job.preflightSession!==preflightSession || !t.fp || job.fpStart!==t.fp || job.fpEnd!==t.fp ||
        !t.reviewScope || job.preflightScope!==t.reviewScope || t.reviewDocs==null || job.reviewDocs!==t.reviewDocs) return "";
    const reason=job.summary?.match(/^✗ (?:За границами волны: |В правках найдены заглушки или возможные секреты)[^\r\n]*/)?.[0];
    return reason ? reason.slice(2,242) : "";
}

// Для временного сбоя чтения до обращения к модели разрешён один повтор.
// Сверки снимка, базы, плана и документов при этом выполняются заново.
export function preparationRecovery(job,t) {
    if (!job?.auto || job.task!=="review" || job.status!=="fail" || !job.endedAt ||
        job.cancelled || job.reviewInvoked || job.reviewReservation || job.review?.verdict ||
        job.tree!==t.key || job.epic!==t.epic || !job.reviewWave || job.reviewWave.toUpperCase()!==(t.wagon || t.wave)?.toUpperCase() ||
        !t.fp || job.fpStart!==t.fp || job.fpEnd!==t.fp || !t.reviewScope || job.preflightScope!==t.reviewScope ||
        t.reviewDocs==null || job.reviewDocs!==t.reviewDocs) return {};
    if (job.flashCheckFailed) return {preflightBlock:"Ревью "+job.id+" без вердикта. Сверьте ответ Flash, расход и снимок перед повтором."};
    if (!job.reviewPreflight || job.flashReservation) return {};
    if (job.reviewBaseError)
        return {preflightBlock:"Не подтверждена база ревью "+job.reviewBaseError+". Сверьте снимок и историю до повтора."};
    const message=String(job.summary || "").split("\n")[0];
    const files=message.startsWith("✗ Не удалось получить полный список файлов для аудита");
    const delta=/^✗ (Flash|Astra) — нет проверенной разницы с j\d+\./.test(message);
    if (!files && !delta) return {};
    const temporary=files ? message.includes("истекло время ожидания Git") :
        /Истекло время сравнения снимков|Ошибка чтения снимка \((EAGAIN|EMFILE|ENFILE|EBUSY|ETIMEDOUT)\)/.test(message);
    if (temporary && !job.preflightRetryOf) return {preflightRetryAt:job.endedAt+60000};
    const action=files ? "Проверьте доступ Git к файлам" : "Сверьте сохранённые снимки и базу сравнения";
    return {preflightBlock:"Ревью "+job.id+" без вердикта. "+action+" и повторите ревью."};
}
