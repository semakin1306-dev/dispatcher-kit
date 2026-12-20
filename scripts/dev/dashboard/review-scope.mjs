import { factory } from "../factory.mjs";
import { feature } from "./reliability.mjs";
import fs from "node:fs";
import { git } from "./git.mjs";
import { digest } from "./review-session.mjs";

const auditRules = digest(fs.readFileSync(new URL("../prompts/audit-packet.md",import.meta.url)));
const rules = digest(fs.readFileSync(new URL("../prompts/review-rules.md", import.meta.url)));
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
    const plan = file ? digest(fs.readFileSync(file)) : "";
    const parent = t.train && wave ? await wagonParent(t.path, wave) : "";
    return digest(JSON.stringify([t.epic, t.key, wave, base, parent === base ? "" : parent, plan, feature('audit') ? rules+auditRules+(factory('proof') ? 'proof-v1' : '') : rules]));
}

export async function wagonParent(dir, wave) {
    if (!/^WV-\d{4}$/.test(wave)) throw Error("Нет номера вагона ревью");
    const log = await git(dir, ["log", "--first-parent", "--format=%P", "--extended-regexp", "--grep=^Wave:[[:space:]]+" + wave + "[[:space:]]*$", "staging..HEAD"]);
    if (!log.ok) throw Error("Не удалось определить начало вагона");
    return log.out.trim().split("\n").at(-1).split(" ")[0];
}

export function checksReady(t) {
    const v = t?.verdict;
    return !!v && !t.planError && ["ok","notneeded"].includes(v.build) &&
        ["green","notneeded"].includes(v.guards) && ["green","notneeded"].includes(v.tests) &&
        !!t.proofChecks?.length && t.proofChecks.every(p => p.state === "ok");
}
