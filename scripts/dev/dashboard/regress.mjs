import { suiteBatches } from "./case-retry.mjs";
// regress.mjs — регресс по тронутым путям: какие спеки задеты правкой, история спек и карантин нестабильных, автоповтор
// упавших, красное самого staging (чужое красное слотом не считается). Работает на именах спек из разбора вывода; при
// разборе только по коду возврата выключается сам.
//
// «Семья» спеки — задача, которая её прогоняет (id задачи конфига). Задача участвует, если её разбор знает имена спек
// (parsers.mjs specAware). Узкие прогоны «только эти спеки» строятся, если задача умеет ввод из имён спек
// (parsers.mjs specInput); иначе регресс области — задачей целиком, а автоповтор и сужение для неё не делаются.
import { evidence, mergeEvidence, usable, infrastructureOnly, repairInfra } from "./quarantine-parts.mjs";
import { Worker } from "node:worker_threads";
import { importImpact } from "./impact.mjs";
import { regressionScope } from "./regression-scope.mjs";
import { blastRadius } from "./blast.mjs";
import { observe, affected, DAY } from "./quarantine-rules.mjs";
import { MAIN, PROJECT } from "../slots.mjs";
import { retrySpecs } from "./loops.mjs";
import { oomAfter } from "./resources-rules.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import { readJson, saveJson } from "./store.mjs";
import path from "node:path";
import { S } from "./state.mjs";
import { jobList } from "./jobs.mjs";
import { DATA, DRY, FINAL, logPath, readLog } from "./config.mjs";
import { FP_SKIP, SPEC_FILE_RE, ACC_SPEC_RE, SPEC_RE, TASK_AREA, isProduct, snapCache } from "./fingerprint.mjs";
import { git, stagingTreeSha, untrackedList } from "./git.mjs";
import { addCard, ibId, saveInbox } from "./inbox.mjs";
import { late, lateObject } from "./late.mjs";
import { orchKey, viewEpic } from "./trees.mjs";
import { PROJECT_HOOKS, TASKS, matchAny, stepOfTask } from "./tasks.mjs";
import { parseTaskLog, specAware, specInput } from "./parsers.mjs";
import { prompt } from "../prompts.mjs";

const { runTask } = late("autochain.mjs", ["runTask"]);
const { enqueue } = late("runner.mjs", ["enqueue"]);
// агенты — поздней привязкой: правила регресса грузятся и без сервера (тесты, сухая проверка)
const agents = lateObject("agents.mjs", "agents");
const { push } = late("agents.mjs", ["push"]);

export const sbase = (p) => String(p || "").replace(/\\/g, "/").split("/").pop();
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Задачи с именами спек: id → id (семья спеки — сама задача). Поезд отчитывается так же. */
export const SUITE_FAM = Object.fromEntries(Object.keys(PROJECT.tasks).filter(specAware).map((id) => [id, id]));
export const TEST_LOG_TASKS = new Set([...Object.keys(SUITE_FAM), "train"]);
/** Задачи, красное которых сверяется с красным самого staging. */
export const BASE_TASKS = new Set(Object.keys(SUITE_FAM));

const AREAS = Object.values(PROJECT.areas);
/** Задачи-тесты областей, которых касаются файлы. */
const touchedAreaTasks = (files, wide = false) => {
    const out = new Map();
    for (const a of AREAS) {
        const hit = files.filter((f) => matchAny(f, a.paths));
        if (!wide && !hit.length)
            continue;
        for (const id of a.tasks) {
            if (!SUITE_FAM[id]) continue;
            const old = out.get(id);
            const area = old ? { ...a, paths: [...new Set([...old.area.paths, ...a.paths])] } : a;
            out.set(id, { area, files: [...new Set([...(old?.files || []), ...hit])] });
        }
    }
    return out;
};

export async function touchedFiles(dir, resolvedBase = "") {
    const base = resolvedBase ? {ok:true,out:resolvedBase} : await git(dir, ["merge-base", "staging", "HEAD"]);
    if (!base.ok || !base.out) throw new Error("Не определена база регресса");
    const [d, u] = await Promise.all([git(dir, ["diff", "--no-renames", "--name-only", "-z", base.out], 60000, true), untrackedList(dir)]);
    if (!d.ok || !u.ok) throw new Error("Не удалось определить файлы регресса");
    return [...new Set([...d.out.split("\0"), ...u.files].filter(x => x && !FP_SKIP.test(x)))];
}

// ───────────────────────────── какие спеки задеты правкой ─────────────────────────────
// Дополняем граф импортов поиском имени файла в тексте теста. Проверяем также упоминания тронутого
// файла (без расширения). Слишком общие имена (index, utils…) и имена, которые встречаются в десятках спек, не берутся.

export const GENERIC_KEYS = new Set([
    "route",
    "index",
    "types",
    "type",
    "utils",
    "util",
    "helpers",
    "constants",
    "middlewares",
    "service",
    "models",
    "model",
    "config",
    "schema",
    "main",
    "init",
    "__init__",
    "mod",
    "lib",
    "app",
]);
export const specTextCache = new Map();
const SPEC_SKIP = new Set(["node_modules", "dist", ".git", ".nuxt", ".output", ".next", "build", "coverage", "playwright-report", "test-results", ".turbo", "__pycache__", ".venv", "venv"]);

/** Неподвижная часть шаблона пути (до первой звёздочки) — откуда искать спеки области. */
const globRoot = (g) => String(g).replace(/\\/g, "/").split("/").filter((x, i, a) => !a.slice(0, i + 1).some((y) => /[*?]/.test(y))).join("/");

// Для связей через БД и динамические обращения добавляем потребителей
// отмеченных модулей, даже если импорт самой миграции отсутствует.
export function domainMatcher(marker) {
    const source = marker instanceof RegExp ? marker : marker?.source;
    const tests = marker instanceof RegExp ? source : marker?.tests;
    if (![source, tests].every(r => r instanceof RegExp && !r.global && !r.sticky)) return null;
    const extra = marker.extra;
    if (extra !== undefined && typeof extra !== "function") return null;
    return (file, text, isTest) => source.test(file) || source.test(text) ||
        (extra !== undefined && extra(file,text,isTest) !== false) ||
        (isTest && (tests.test(file) || tests.test(text)));
}

export function domainSpecs(dir, task, marker) {
    const area = touchedAreaTasks([],true).get(task)?.area;
    const matches = domainMatcher(marker);
    if (!area || !matches) return null;
    const sources = new Set(), specs = areaSpecs(dir,area,20,sources);
    const read = f => specText(path.join(dir,f));
    const seeds = [], tests = new Set(specs);
    for (const f of sources) {
        if (!/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i.test(f)) continue;
        const text = read(f);
        if (text == null) return null;
        if (matches(f, text, tests.has(f))) seeds.push(f);
    }
    if (!seeds.length || !specs.length) return null;
    const graph = importImpact(sources,specs,seeds,read,area.paths.map(globRoot));
    if (graph.incomplete || !graph.hits.length) return null;
    return graph.hits;
}

/** Спеки области в рабочей копии: относительные пути. */
export function areaSpecs(dir, area, depthMax = 14, sources = null) {
    const out = [];
    const walk = (abs, rel, depth) => {
        let es;
        try {
            es = fs.readdirSync(abs, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of es) {
            if (SPEC_SKIP.has(e.name))
                continue;
            const r = rel ? rel + "/" + e.name : e.name;
            if (e.isDirectory()) {
                if (depth < depthMax)
                    walk(path.join(abs, e.name), r, depth + 1);
            }
            else if (e.isFile() && matchAny(r, area.paths)) {
                if (sources) sources.add(r);
                if (SPEC_FILE_RE.test(r)) out.push(r);
            }
        }
    };
    for (const root of [...new Set(area.paths.map(globRoot))])
        walk(path.join(dir, root), root, 0);
    return [...new Set(out)];
}

const specText = (abs) => {
    let st;
    try {
        st = fs.statSync(abs);
    }
    catch {
        return null;
    }
    const c = specTextCache.get(abs);
    if (c && c.m === st.mtimeMs && c.c === st.ctimeMs && c.n === st.size)
        return c.t;
    let t;
    try {
        t = fs.readFileSync(abs, "utf8");
    }
    catch {
        return null;
    }
    specTextCache.set(abs, { m: st.mtimeMs, c: st.ctimeMs, n: st.size, t });
    if (specTextCache.size > 3000)
        specTextCache.delete(specTextCache.keys().next().value);
    return t;
};

/** Спеки области, задетые правкой: { specs, keys, dropped }. */
export function relatedSpecs(dir, area, files, cap = 40, wideArea = false, vitest = false) {
    const sources = new Set(), all = areaSpecs(dir, area, 20, sources).filter(f => !ACC_SPEC_RE.test(f) && !(vitest && /(^|\/)tests\/e2e\//.test(f)));
    if (wideArea) return { specs: all, keys: [], dropped: [], imports: 0, wide: true, reason: "сквозные изменения" };
    const graph = importImpact(sources, all, files.filter(isProduct), f => specText(path.join(dir,f)), area.paths.map(globRoot));
    // Только сами спеки: файл тестовых данных из __tests__/fixtures в списке соседей — прогон, который не стартует никогда.
    const touchedSpecs = files.filter((f) => SPEC_FILE_RE.test(f) && all.includes(f));
    const keys = new Set();
    for (const f of files) {
        if (!isProduct(f))
            continue;
        const b = sbase(f).replace(/\.[^.]+$/, "");
        if (b.length >= 4 && !GENERIC_KEYS.has(b))
            keys.add(b);
    }

    const texts = all.map((p) => [p, specText(path.join(dir, p))]).filter(([, t]) => t != null);
    const per = Object.create(null);
    for (const k of keys)
        per[k] = texts.filter(([, t]) => t.includes(k)).length;
    const good = [...keys].filter((k) => per[k] > 0 && per[k] <= cap), dropped = [...keys].filter((k) => per[k] > cap);
    const specs = [...new Set([...graph.hits, ...touchedSpecs, ...texts.filter(([, t]) => good.some((k) => t.includes(k))).map(([p]) => p)])];
    const unresolved = graph.unknown.filter(f => !good.includes(sbase(f).replace(/\.[^.]+$/, "")));
    const wide = graph.incomplete || unresolved.length > 0;
    const brief = xs => xs.slice(0, 5).join(", ") + (xs.length > 5 ? " и ещё " + (xs.length - 5) : "");
    const reason = [
        graph.incomplete && "не прочитаны исходники",
        unresolved.length && "нет связи с тестами для " + brief(unresolved),
        graph.http && "по HTTP " + graph.http + (graph.paths.length ? " (" + brief(graph.paths) + ")" : ""),
        graph.modules.length && "расширено до модуля " + brief(graph.modules),
    ].filter(Boolean).join(" · ");
    return { specs: wide ? all : specs, keys: good, dropped, imports: graph.imports, wide, reason };
}

const chunk = Number(process.env.DASH_REGRESS_CHUNK);
export const REGRESS_CHUNK = Number.isSafeInteger(chunk) && chunk > 0 ? chunk : 25;
// Чтение всего дерева блокировало поток чата. Не более двух обходов сразу, одинаковые запросы делят обещание.
const recentPlans = new Map(), pendingPlans = [];
let scanning = 0;
export async function backgroundPlan(files, dir, expand, delta) {
    if (scanning >= 2) await new Promise(resolve => pendingPlans.push(resolve));
    else scanning++;
    try {
        return await new Promise((resolve,reject) => {
            const worker = new Worker(new URL("./impact-worker.mjs", import.meta.url), {
                workerData: { files, dir, expand, delta }, execArgv: [], env: { ...process.env, DASH_DRY: "1" },
            });
            const timer = setTimeout(() => {
                reject(new Error("Превышено время расчёта регресса"));
                void worker.terminate();
            }, delta ? 150000 : 60000);
            worker.once("exit", () => clearTimeout(timer));
            worker.once("error", reject);
            worker.once("message", result => { clearTimeout(timer); resolve(result); });
            worker.once("exit", code => reject(new Error("Расчёт регресса прерван (" + code + ")")));
        });
    } finally {
        if (pendingPlans.length) pendingPlans.shift()();
        else scanning--;
    }
}

// Общий пакет может лежать вне областей. Сначала проверяем сквозные пути.
const radiusOf = files => blastRadius(files.filter(f => !SPEC_RE.test(f) && !FP_SKIP.test(f)));

export function regressForTree(files, dir, fp, expand = false) {
    if (!files.length) return Promise.resolve([]);
    const key = fp && JSON.stringify([fp,files,expand]);
    const old = recentPlans.get(dir);
    if (key && old?.key === key) return old.plan;
    const plan = backgroundPlan(files,dir,expand);
    if (key) {
        if (recentPlans.size >= 32) recentPlans.delete(recentPlans.keys().next().value);
        recentPlans.set(dir, {key,plan});
        plan.catch(() => { if (recentPlans.get(dir)?.plan === plan) recentPlans.delete(dir); });
    }
    return plan;
}

// Путь в журнале Jest может быть относительным к рабочей папке задачи.
// Явный запуск и фактические результаты не фильтруем.
const excluded = (task, file) => matchAny(file.replace(/\\/g, "/"), PROJECT.tasks[task]?.regressExclude || []);

export function regressPlan(files, dir, expand = false) {
    const out = [];
    // При сравнении снимков зачёта нужен исходный, консервативный граф обеих сторон.
    const scope = expand?.delta || expand === true || expand?.force ? {paths:files,domains:new Map()} :
        regressionScope(files,dir,expand?.base,PROJECT_HOOKS.regressionScope,(task,marker)=>domainSpecs(dir,task,marker));
    const radius = radiusOf(scope.paths);
    const wide = radius.wide || scope.wide || !!expand?.force;
    const tasks = touchedAreaTasks(scope.paths,wide);
    for (const id of scope.domains.keys()) {
        if (!tasks.has(id)) tasks.set(id,touchedAreaTasks([],true).get(id));
    }
    for (const [id, { area, files: hit }] of tasks) {
        const task = TASKS[id], si = specInput(id);
        if (!task)
            continue;
        if (!task.input) {
            out.push({ task: id, input: "", why: "тронута область «" + area.title + "»" });
            continue;
        }
        const vitest = PROJECT.tasks[id].parser === "vitest";
        if ((!si && !vitest) || !dir) continue;
        const rel = relatedSpecs(dir, area, hit, 40, wide || expand === true, vitest);
        const domain = scope.domains.get(id);
        if (domain && !rel.wide) {
            rel.specs = [...new Set([...rel.specs,...domain.specs])].filter(f=>!ACC_SPEC_RE.test(f) && !(vitest && /(^|\/)tests\/e2e\//.test(f)));
            rel.reason = [rel.reason,...domain.reasons].filter(Boolean).join(" · ");
        }
        const before = rel.specs.length;
        rel.specs = rel.specs.filter(file => !excluded(id, file));
        if (before !== rel.specs.length)
            rel.reason = [rel.reason, "исключено по настройкам " + (before - rel.specs.length)].filter(Boolean).join(" · ");
        if (!rel.specs.length)
            continue;
        const why =
            "спеки области «" +
            area.title +
            "», по импортам " + rel.imports + (rel.reason ? " · " + rel.reason : "") + (rel.wide ? " · расширено до области" : "") + ", всего " +
            rel.specs.length +
            (rel.keys.length ? "; ключи: " + rel.keys.join(", ") : "") +
            (rel.dropped.length ? "; слишком общие, не взяты: " + rel.dropped.join(", ") : "");
        let fullSource;
        if (vitest) {
            // Полный Vitest нужен только при расширении до всей области. Размер узкого набора определяет число пакетов.
            const roots = area.paths.map(globRoot);
            const full = Object.values(PROJECT.tasks).filter(t => t.parser === "vitest" && !t.input && t.cwd && roots.includes(t.cwd));
            if (rel.wide && full.length === 1 && !PROJECT.tasks[id].regressExclude?.length) {
                out.push({task: full[0].id, input: "", why});
                continue;
            }
            if (full.length === 1 && si) fullSource = {task:full[0].id, root:full[0].cwd};
            if (!si) {
                for (const input of new Set(rel.specs.map(sbase))) out.push({task:id,input,why});
                continue;
            }
        }
        const names = [...new Set(rel.specs.map(sbase))].sort(), n = Math.ceil(names.length / REGRESS_CHUNK), size = Math.ceil(names.length / n);
        for (let i = 0; i < n; i++) {
            const batch = names.slice(i * size, (i + 1) * size);
            const row = { task:id, input:si.make(batch), why:(n > 1 ? "часть " + (i + 1) + " из " + n + ": " : "") + why };
            if (fullSource) row.fullSource = {...fullSource, files:rel.specs.filter(f=>batch.includes(sbase(f)))};
            out.push(row);
        }
    }
    return [...new Map(out.map(r => [JSON.stringify([r.task, r.input]), r])).values()];
}

// ───────────────────────────── разбор прогона ─────────────────────────────

export const failCache = new Map();
const passCache = new Map();
const jobById = (id) => jobList().find((x) => x.id === id);
const parsed = (id) => parseTaskLog(readLog(id), (jobById(id) || {}).task);

export function failingSpecs(id) {
    if (failCache.has(id))
        return failCache.get(id);
    const j = jobById(id);
    const v = j && j.task !== "train" && !specAware(j.task) ? [] : parsed(id).failed.map((p) => p.replace(/\\/g, "/"));
    if (j && FINAL.includes(j.status))
        failCache.set(id, v);
    return v;
}

export function passingSpecs(id) {
    const j = jobById(id);
    if (j && j.task !== "train" && !specAware(j.task))
        return [];
    return parsed(id).passed.map((p) => p.replace(/\\/g, "/"));
}

export function passingCached(id) {
    if (passCache.has(id))
        return passCache.get(id);
    const v = passingSpecs(id), j = jobById(id);
    if (j && FINAL.includes(j.status))
        passCache.set(id, v);
    return v;
}

export const baseAsked = new Set();
/** git без хуков и побочных настроек — для служебных операций диспетчерской в рабочих копиях. */
export const SAFE_HOOKS = path.join(DATA, "empty-hooks");
export const SAFE_GIT = [
    "-c",
    "core.hooksPath=" + SAFE_HOOKS.replace(/\\/g, "/"),
    "-c",
    "rerere.enabled=false",
    "-c",
    "gc.auto=0",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "rebase.updateRefs=false",
    "-c",
    "core.quotePath=false",
];

/** Имена спек на верхушке staging по задачам: { tree, <задача>: Set(имя файла) }. */
export async function stagingSpecSets() {
    if (S.stgSpecCache && S.stgSpecCache.tree && S.stgSpecCache.tree === stagingTreeSha())
        return S.stgSpecCache;
    const r = await git(MAIN, ["ls-tree", "-r", "--name-only", "staging"], 60000);
    if (!r.ok)
        return null;
    const sets = { tree: stagingTreeSha() };
    for (const id of Object.keys(SUITE_FAM))
        sets[id] = new Set();
    for (const f of r.out.split("\n")) {
        if (!SPEC_FILE_RE.test(f))
            continue;
        for (const a of AREAS)
            if (matchAny(f, a.paths))
                for (const id of a.tasks)
                    if (sets[id])
                        sets[id].add(sbase(f));
    }
    S.stgSpecCache = sets;
    return sets;
}

/** Сверочные прогоны на самом staging выключены: чьё красное — разбирает оркестратор по логу и диффу ветки. */
export const STAGING_BASELINE_RUNS = false;

/** Прогон того же набора на самом staging (для сверки «чьё красное») или вердикт без прогона. */
export function stagingBase(it0, mine = [], stg = null) {
    let it = it0;
    const si = specInput(it0.task);
    if (SUITE_FAM[it0.task] && mine.length && stg && stg[it0.task]) {
        const names = [...new Set(mine.map(sbase))], have = names.filter((n) => stg[it0.task].has(n));
        if (!have.length)
            return {
                status: "ok",
                virtual: true,
                why:
                    "упавших спек на staging нет — они новые в ветке (" +
                    names.slice(0, 4).join(", ") +
                    (names.length > 4 ? " …" : "") +
                    "): красное принесла ветка",
            };
        if (si)
            it = { task: it0.task, input: si.make(have.sort()) };
    }
    const b = [...jobList()]
        .reverse()
        .find(
            (k) =>
                k.tree === "orchestrator-staging" &&
                jobCovers(k, it) &&
                k.treeSha === stagingTreeSha() &&
                ["ok", "fail", "running", "queued", "waiting"].includes(k.status) &&
                !(k.status === "fail" && !failingSpecs(k.id).length),
        );
    if (b || !stagingTreeSha())
        return b || null;
    if (!STAGING_BASELINE_RUNS)
        return { status: "none", virtual: true, why: "на staging не прогоняю: чьё красное — разбирает оркестратор по логу прогона и диффу ветки" };
    const key = stagingTreeSha() + "|" + it.task + "|" + it.input;
    if (baseAsked.has(key))
        return null;
    baseAsked.add(key);
    const task = TASKS[it.task];
    if (task)
        enqueue({ treeKey: "orchestrator-staging", cwd: MAIN, label: task.label + " на staging (сверка регресса)", taskId: it.task, input: task.input ? it.input : "", lane: task.lane,
            steps: [stepOfTask(task, MAIN, it.input || "")], extra: { auto: true, baseline: true, treeSha: stagingTreeSha(), by: "сверка со staging" } })
            .catch((e) => console.error("сверка со staging:", e.message));
    return null;
}

/** Регулярка `wide` находит каждую альтернативу `narrow` (ввод-регулярка шире по составу). */
export function regexCovers(wide, narrow) {
    if (!wide)
        return false;
    let re;
    try {
        re = new RegExp(wide, "i");
    }
    catch {
        return false;
    }
    const alts = String(narrow || "").split("|").map((x) => x.trim().replace(/\\(.)/g, "$1")).filter(Boolean);
    return alts.length > 0 && alts.every((x) => re.test(x));
}

/** Прогон j покрывает набор it: та же задача и тот же ввод — или ввод j шире по составу. */
export function jobCovers(j, it) {
    if (j.task !== it.task)
        return false;
    const a = String(j.input || ""), b = String(it.input || "");
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    const parts = (s) => s.split(/[,|]/).map((x) => x.trim().replace(/\\(.)/g, "$1")).filter(Boolean);
    const have = new Set(parts(a));
    if (parts(b).every((n) => have.has(n)))
        return true;
    const t = PROJECT.tasks[it.task];
    return !!(t && t.parser === "jest" && regexCovers(a, b));
}

// ───────────────────────────── красное staging и карантин ─────────────────────────────

export const STG_RED_FILE = path.join(DATA, "staging-red.json");
export const onStagingRed = (f) => !!S.stgRed[f];
export const knownRed = (f) => onStagingRed(f) || isFlaky(f);
export const touchedBases = (j) => new Set(Object.keys((j && j.snap) || {}).map(sbase));
export const inheritedRed = (j, f) => knownRed(f) && !affected(j || {}, f) && !confirmed(f);

export function onlyStagingRed(jobId) {
    const s = failingSpecs(jobId), j = jobById(jobId);
    return s.length > 0 && s.every((f) => inheritedRed(j, f));
}

export function foreignRedBaseline(job) {
    if (!STAGING_BASELINE_RUNS || job.status !== "fail" || job.baseline || job.train || !SUITE_FAM[job.task] || /^orchestrator/.test(job.tree))
        return;
    const touched = touchedBases(job);
    const foreign = failingSpecs(job.id).filter((f) => !knownRed(f) && !touched.has(sbase(f)));
    if (!foreign.length)
        return;
    stagingSpecSets().then((stg) => {
        if (stg)
            stagingBase({ task: job.task, input: "" }, foreign, stg);
    }).catch((e) => console.error("сверка чужого красного:", e.message));
}

/** Красное от окружения, а не от кода: обрыв связи, снятие по времени, отказ запуска. */
export const ENV_FAIL_RE =
    /Connection timed out|снимок не отправился|УПЁРЛОСЬ В ПОТОЛОК|СНЯТ ПО ВРЕМЕНИ|SIGTERM|SIGKILL|JavaScript heap out of memory|Reached heap limit|FATAL ERROR:.*heap|spawn (?:ENOENT|UNKNOWN)|ENOENT|ECONNRESET|banner exchange|kex_exchange_identification|подготовка не прошла|dk_prepare|pnpm: not found|command not found|Timeout, server [\w.:-]+ not responding|Read from remote host [\w.:-]+: Connection reset by peer|client_loop: send disconnect: Connection reset/i;

/**
 * Красное от неподготовленной папки слота — признаки в САМОМ журнале (итог прогона часто лишь «ELIFECYCLE … exit 1»):
 * массово не находятся пакеты своего монорепо (не собраны/не установлены), команда сборки не найдена, у пакета нет
 * node_modules, в частичной выкладке нет нужного каталога приложения. Такое красное не говорит о коде — повтор после
 * подготовки окружения правилом «дважды красный» не запрещается. Порог по TS2307 — чтобы одна битая строка импорта
 * в правке агента не сошла за окружение.
 */
const ENV_LOG_RE = [
    /sh: \d+: [\w.-]+: not found/,
    /Local package\.json exists, but node_modules missing/,
    /не найден apps\/[\w-]+ — стеречь нечего/,
    // гард не нашёл свой предмет в монорепо (частичная выкладка слота): «❌ …: нет packages/x/src/index.ts — …»
    /❌ [^\n]*нет (?:packages|apps)\/[\w./-]+ —/,
    // машина прогона без доступа к docker (служба теста не поднялась) или без ключей S3 в тестовом окружении машины
    /permission denied while trying to connect to the docker API/,
    /Access key ID and secret access key are required when using access key authentication/,
    /ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_NO_MATCHING_VERSION_INSIDE_WORKSPACE/,
    // интеграционные тесты грузят собранный бэкенд (apps/backend/dist): его нет — машина прогона не собрала dist
    /Cannot find module '[^']*\/apps\/backend\/dist\/medusa-config'/,
];
const envFailMemo = new Map();
export function envFailInLog(j) {
    const mk = j && j.id && j.endedAt ? j.id + ":" + j.endedAt : "";
    if (mk && envFailMemo.has(mk))
        return envFailMemo.get(mk);
    const v = envFailInLogRaw(j);
    if (mk) {
        if (envFailMemo.size > 2000)
            envFailMemo.clear();
        envFailMemo.set(mk, v);
    }
    return v;
}
function envFailInLogRaw(j) {
    let log = "";
    try { log = fs.readFileSync(logPath(j.id), "utf8"); } catch { return false; }
    if (ENV_LOG_RE.some((re) => re.test(log)))
        return true;
    const missing = log.match(/error TS2307: Cannot find module '@[\w-]+\/[\w./-]+'/g);
    return !!missing && missing.length >= 20;
}

export function realFail(j) {
    if (ENV_FAIL_RE.test(j.summary || ""))
        return false;
    if (j.status === "fail" && envFailInLog(j))
        return false;
    return TEST_LOG_TASKS.has(j.task) ? failingSpecs(j.id).length > 0 : true;
}

export const SPEC_HIST_FILE = path.join(DATA, "spec-history.json");
export const stgRedMap = () => S.stgRed;
export const specHistMap = () => S.specHist;

export function loadStgRed() {
    S.stgRed = readJson(STG_RED_FILE, {}) || {};
}

const Q_FILE = path.join(DATA, "quarantine.json");
export let quarantine = {};
export const saveQuarantine = () => saveJson(Q_FILE, quarantine);
const confirmed = f => quarantine[f]?.active && quarantine[f].failures?.length >= 2;

export function loadSpecHist() {
    S.specHist = readJson(SPEC_HIST_FILE, {}) || {};
    quarantine = readJson(Q_FILE, {}) || {};
    for (const [f, h] of Object.entries(S.specHist)) {
        if (quarantine[f]) continue;
        const recent = h.slice(-15);
        let q;
        recent.forEach((x, i) => { q = observe(q, recent.slice(0, i), x); });
        if (q) quarantine[f] = q;
    }
    const request = path.join(DATA, "replay-quarantine.request");
    if (!DRY && PROJECT.fullRun?.quarantineParser && fs.existsSync(request)) {
        const events = [];
        const oldest = Math.min(...Object.values(quarantine).filter(q => q.active).map(q => q.since));
        for (const j of jobList()) {
            if (j.task !== PROJECT.fullRun.task || !usable(j) || !(j.endedAt >= oldest)) continue;
            if (j.status === "fail" && envFailInLog(j)) continue;
            events.push(...evidence(j, PROJECT.fullRun.quarantineParser, readLog(j.id), quarantine));
        }
        const report = mergeEvidence(quarantine, S.specHist, events);
        report.infra = repairInfra(quarantine, S.specHist, readLog, Date.now());
        Promise.all([saveJson(SPEC_HIST_FILE, S.specHist), saveQuarantine()]).then(async () => {
            await saveJson(request + ".result", report);
            fs.unlinkSync(request);
        }).catch(e => console.error("пересчёт карантина", e));
    }
    if (Object.keys(quarantine).length) saveQuarantine();
}

export function recordSpecs(job) {
    const parser = job.task === PROJECT.fullRun?.task && PROJECT.fullRun?.quarantineParser;
    if ((!parser && !TEST_LOG_TASKS.has(job.task)) || !usable(job))
        return;
    if (job.status === "fail" && envFailInLog(job))
        return;
    if (parser) {
        const events = evidence(job, parser, readLog(job.id), quarantine);
        const result = mergeEvidence(quarantine, S.specHist, events);
        job.quarantineClosed = result.closed;
        if (result.added) {
            saveQuarantine();
            saveJson(SPEC_HIST_FILE, S.specHist);
        }
        return;
    }
    let changed = false;
    const code = job.baseline ? "stg:" + (job.treeSha || "") : job.train ? "train:" + job.id : job.tree + ":" + (job.fpEnd || job.treeSha || "");
    const add = (f, ok) => {
        const h = S.specHist[f] || (S.specHist[f] = []);
        if (h.some(x => x.job === job.id)) return;
        const x = { at: job.endedAt || Date.now(), ok, job: job.id, code, ...(job.quarantine ? {probe:true} : {}) };
        const q = observe(quarantine[f], h, x);
        if (q && q !== quarantine[f]) {
            quarantine[f] = q;
            changed = true;
        }
        h.push(x);
        if (h.length > 20)
            h.splice(0, h.length - 20);
    };
    const fails = failingSpecs(job.id);
    const infra = fails.length ? infrastructureOnly(readLog(job.id)) : new Set();
    fails.filter(f => !infra.has(f)).forEach((f) => add(f, false));
    passingSpecs(job.id).filter((f) => !fails.includes(f)).forEach((f) => add(f, true));
    if (changed) saveQuarantine();
    clearTimeout(S.specHistTimer);
    S.specHistTimer = setTimeout(() => saveJson(SPEC_HIST_FILE, S.specHist), 2000);
}

export function isFlaky(f) {
    return !!quarantine[f]?.active;
}

export function flakyList() {
    return Object.keys(quarantine).filter(isFlaky).map((f) => {
        const h = S.specHist[f] || [], q = quarantine[f];
        return { spec: f, fails: h.filter(x => !x.ok).length, runs: h.length, last: q.last,
            since: q.since, lastFail: q.lastFail, green: q.green, confirmed: confirmed(f),
            overdue: Date.now() - q.since >= 7 * DAY, action: q.action || "" };
    });
}

/** Автоповтор упавших чужих спек один раз — только для задачи, которая умеет ввод из имён спек. */
export function autoRetry(job) {
    if (job.status !== "fail" || job.baseline || job.retryOf || job.train || job.hung || !SUITE_FAM[job.task] || /^orchestrator/.test(job.tree))
        return;
    // Второй OOM подряд — не повторяем: менять конфигурацию запуска (BL-0067).
    const oom = (j) => j && j.status === "fail" && (j.envFail === "memory" || /heap out of memory|УПЁРЛОСЬ В ПОТОЛОК/i.test(j.summary || ""));
    if (oom(job)) {
        const n = jobList().filter((j) => j.tree === job.tree && oom(j)).length, r = oomAfter(n);
        const a = agents.get(job.tree);
        if (r.act === "config") {
            logEvent("job.oom.config", { tree: job.tree, n, why: r.why });
            if (a)
                push(a, { id: "oom-" + a.rev, t: "status", text: r.why + " — повторять прогон не буду до смены конфигурации." });
            return;
        }
    }
    const si = specInput(job.task);
    if (!si)
        return;
    const mine0 = failingSpecs(job.id).filter((f) => !excluded(job.task, f) && !inheritedRed(job, f));
    if (!mine0.length || mine0.length > 8)
        return;
    const day = Date.now() - 24 * 3600e3,
        retriedToday = (f) =>
            jobList().filter(
                (k) =>
                    k.tree === job.tree &&
                    k.retryOf &&
                    (k.queuedAt || 0) > day &&
                    String(k.input || "")
                        .replace(/\\/g, "")
                        .includes(sbase(f).replace(/\.[^.]+$/, "")),
            ).length;
    const mine = retrySpecs({
        failing: mine0,
        touched: Object.keys(job.snap || {}),
        history: S.specHist,
        code: job.tree + ":" + (job.fpEnd || job.treeSha || ""),
        jobId: job.id,
    }).filter((f) => retriedToday(f) < 2);
    if (!mine.length) {
        const a = agents.get(job.tree);
        if (a)
            push(a, {
                id: "nrt-" + a.rev,
                t: "status",
                text:
                    "Автоповтор не ставлю: упали свои спеки волны или спеки, уже падавшие на этом же коде (" +
                    mine0.map(sbase).join(", ") +
                    ") — повтор дал бы то же.",
            });
        return;
    }
    for (const batch of suiteBatches(job.task,mine,REGRESS_CHUNK,PROJECT_HOOKS.separateSpec))
        runTask(job.tree, job.task, si.make(batch), "автоповтор упавших спек", { retryOf: job.id, targetMachine: job.targetMachine }).catch((e) => console.error("автоповтор:", e.message));
}

// ───────────────────────────── учёт по спекам ─────────────────────────────

export async function fileSnap(dir) {
    const m = {};
    for (const f of await touchedFiles(dir)) {
        try {
            m[f] = crypto.createHash("sha1").update(fs.readFileSync(path.join(dir, f))).digest("hex").slice(0, 12);
        }
        catch {
            m[f] = "deleted";
        }
    }
    return m;
}

export async function curSnapOf(t) {
    const c = snapCache.get(t.path);
    if (c && c.fp === t.fp)
        return c.snap;
    const s = await fileSnap(t.path).catch(() => null);
    snapCache.set(t.path, { fp: t.fp, snap: s });
    return s;
}

export function changedBetween(a, b) {
    const out = [];
    for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})]))
        if ((a || {})[k] !== (b || {})[k] && !FP_SKIP.test(k))
            out.push(k);
    return out;
}

// Одноимённые спеки разных задач не подтверждают и не отменяют друг друга.
export const suiteKey = (fam, file) => JSON.stringify([fam,sbase(file)]);

/** Последний итог каждой спеки в пределах задачи слота. */
export function suiteLedger(t) {
    const L = new Map();
    for (const j of jobList()) {
        if (j.tree !== t.key || !SUITE_FAM[j.task] || !["ok", "fail"].includes(j.status))
            continue;
        // падение из-за окружения (не собран dist и т.п.) о спеках ничего не говорит — не перекрывает их зелёное
        if (j.status === "fail" && envFailInLog(j))
            continue;
        const fails = new Set(failingSpecs(j.id).map(sbase)), fam = SUITE_FAM[j.task];
        for (const f of passingCached(j.id)) {
            const b = sbase(f);
            if (!fails.has(b))
                L.set(suiteKey(fam,b), { ok: true, job: j, spec: f, fam });
        }
        for (const f of failingSpecs(j.id))
            L.set(suiteKey(fam,f), { ok: false, job: j, spec: f, fam });
    }
    return L;
}

export const CARRY_MAX_AGE_MS = 24 * 3600e3;

/** Красные спеки слота с прошлых прогонов, которые узкий перепрогон должен нести с собой. */
export function redCarryOf(key, fp = "", { now = Date.now(), exceptJob = "" } = {}) {
    const out = [];
    for (const e of suiteLedger({ key }).values()) {
        if (e.ok || !e.job || e.job.id === exceptJob || !specInput(e.fam) || excluded(e.fam, e.spec))
            continue;
        if (fp && e.job.fpEnd === fp)
            continue;
        if (now - (e.job.endedAt || 0) > CARRY_MAX_AGE_MS || inheritedRed(e.job, e.spec))
            continue;
        // Старые журналы могут содержать диагностику вместо имени. Не расширяем
        // фильтр Jest произвольной строкой из FAIL, сам провал остаётся в журнале.
        if (PROJECT.tasks[e.fam]?.parser === "jest" && !SPEC_RE.test(sbase(e.spec)))
            continue;
        out.push({ spec: sbase(e.spec), fam: e.fam, job: e.job.id });
    }
    return out;
}

/** Свеж ли итог спеки на нынешнем коде: тот же отпечаток, или после прогона менялось только вне зоны её задачи. */
export function suiteFresh(t, e, cur) {
    const j = e.job;
    if (j.fpEnd && j.fpEnd === t.fp && j.fpStart === j.fpEnd)
        return "fresh";
    if (!j.snap || !cur)
        return "stale";
    const ch = changedBetween(j.snap, cur);
    if (!ch.length)
        return "fresh";
    if (ch.some((f) => sbase(f) === sbase(e.spec)))
        return "stale";
    const zone = TASK_AREA[e.fam];
    if (!zone)
        return "stale";
    return ch.some((f) => zone.test(f)) ? "stale" : "fresh";
}

/**
 * Спеки, которые покрывает ввод задачи: список файлов — как есть, фильтр — по последнему прогону с этим вводом
 * (реестр спек знает, что раннер реально прогнал под фильтром; по дереву фильтр резолвить нельзя — у задач без cwd
 * он нашёл бы спеки чужих приложений). null — ввод не про спеки.
 */
export function inputSpecs(t, task, input) {
    const names = namesOfInput(task, input);
    if (names)
        return names;
    const j = [...jobList()].reverse().find((k) => k.tree === t.key && k.task === task && SUITE_FAM[k.task] && ["ok", "fail"].includes(k.status) && jobCovers(k, { task, input: input || "" }));
    if (!j)
        return null;
    return [...new Set([...passingCached(j.id), ...failingSpecs(j.id)].map(sbase))];
}

/** Спеки, зелёные на нынешнем коде, и спеки живых прогонов — по спекам, а не по строкам ввода. */
export function suiteSpecState(t, cur = null, family = null) {
    const green = new Set(), live = new Set();
    for (const e of suiteLedger(t).values())
        if ((!family || e.fam === family) && e.ok && suiteFresh(t, e, cur) === "fresh")
            green.add(sbase(e.spec));
    for (const j of jobList()) {
        if (j.tree !== t.key || !SUITE_FAM[j.task] || !["running", "queued", "waiting"].includes(j.status))
            continue;
        if (family && (SUITE_FAM[j.task] !== family || (j.fpStart && j.fpStart !== t.fp))) continue;
        for (const b of inputSpecs(t, j.task, j.input) || [])
            live.add(b);
    }
    return { green, live };
}

/**
 * План прогона ввода: all — спеки ввода, todo — те, что ещё надо прогнать ([] — всё зелёное или уже в работе).
 * Нужен, чтобы один и тот же набор не ехал дважды под разными строками ввода (список спек против фильтра):
 * ворота и сужение сравнивали строки, а не спеки (02.12.2026: 18 спек ехали дважды за 23 с).
 */
export function specsPlan(t, task, input, { cur = null } = {}) {
    if (!t || !SUITE_FAM[task])
        return null;
    const all = inputSpecs(t, task, input);
    if (!all || !all.length)
        return null;
    const { green, live } = suiteSpecState(t, cur, SUITE_FAM[task]);
    return { all, todo: all.filter((b) => !green.has(b) && !live.has(b)) };
}

/** Имена спек, если ввод задачи — список файлов спек; иначе null. */
export function namesOfInput(task, input) {
    const si = specInput(task);
    if (!input || !si)
        return null;
    const parts = si.names(input);
    return parts.length && parts.every((x) => SPEC_RE.test(x)) ? [...new Set(parts.map(sbase))] : null;
}

// Перенос из полного Vitest в фильтр только по точному пути из журнала на том же снимке.
// Два одноимённых файла и более позднее падение не дают права на зачёт.
export function fullResult(t,it,L,b,previous) {
    const src = it.fullSource;
    if (!src || !t.fp) return null;
    const e = L.get(suiteKey(src.task,b)), j = e?.job;
    if (!e?.ok || !j || j.tree!==t.key || j.status!=="ok" || j.code!==0 || j.input || j.dry || j.skipped || j.cancelled || j.infra || j.envFail) return null;
    if (j.fpStart!==t.fp || j.fpEnd!==t.fp || !j.endedAt || (previous && !(previous.job?.endedAt < j.endedAt))) return null;
    const paths = src.files.filter(f=>sbase(f)===b);
    if (paths.length!==1 || paths[0]!==src.root+"/"+e.spec.replace(/^\.\//,"")) return null;
    return { spec:b, job:j.id, st:"ok", reused:true };
}

export function entrySuites(t, it, L, cur, proven) {
    let names = namesOfInput(it.task, it.input);
    if (!names) {
        const j = [...jobList()].reverse().find((k) => k.tree === t.key && ["ok", "fail"].includes(k.status) && jobCovers(k, { task: it.task, input: it.input || "" }) && SUITE_FAM[k.task]);
        if (!j)
            return null;
        names = [...new Set([...passingCached(j.id), ...failingSpecs(j.id)].map(sbase))];
    }
    if (!names.length)
        return null;
    const list = names.map((b) => {
        const e = L.get(suiteKey(SUITE_FAM[it.task],b));
        const full = fullResult(t,it,L,b,e);
        if (full) return full;
        if (proven?.has(b) && (!e || e.ok))
            return {spec:b, job:proven.get(b), st:"ok", reused:true};
        if (!e)
            return { spec: b, st: "unknown" };
        const fr = suiteFresh(t, e, cur);
        return { spec: b, path: e.spec, fam: e.fam, job: e.job.id, st: e.ok ? (fr === "fresh" ? "ok" : "stale") : inheritedRed(e.job, e.spec) ? "inherited" : fr === "fresh" ? "fail" : "stale" };
    });
    const state = list.some((x) => x.st === "fail") ? "fail" : list.every((x) => ["ok", "inherited"].includes(x.st)) ? "ok" : "stale";
    return { state, list, fam: SUITE_FAM[it.task] || (list.find((x) => x.fam) || {}).fam };
}

export function suitesPublic(es) {
    const counts = {};
    for (const x of es.list)
        counts[x.st] = (counts[x.st] || 0) + 1;
    const rank = { fail: 0, stale: 1, unknown: 2, inherited: 3, ok: 4 };
    return { counts, total: es.list.length, list: es.list.slice().sort((a, b) => (rank[a.st] ?? 5) - (rank[b.st] ?? 5)).slice(0, 400) };
}

/** Прогон «только эти спеки» задачи fam: { task, input } или null, если ввод из спек задача не умеет. */
export function suiteRunArgs(fam, names) {
    const si = specInput(fam);
    if (si)
        return { task: fam, input: si.make(names) };
    const t = TASKS[fam];
    return t && !t.input ? { task: fam, input: "" } : null;
}

export function stagingRedClear(job) {
    if (job.status === "fail" && !failingSpecs(job.id).length)
        return;
    const now = new Set(failingSpecs(job.id));
    let n = 0;
    for (const [f, e] of Object.entries(S.stgRed)) {
        const src = jobById(e.jobId);
        if (!src || now.has(f))
            continue;
        if (jobCovers(job, { task: src.task, input: src.input || "" })) {
            delete S.stgRed[f];
            n++;
        }
    }
    if (n)
        saveJson(STG_RED_FILE, S.stgRed, 1);
}

export function stagingRedCard(job) {
    const specs = failingSpecs(job.id).filter((f) => !isFlaky(f));
    if (!specs.length)
        return;
    const fresh = specs.filter((f) => !S.stgRed[f]);
    if (!fresh.length)
        return;
    for (const f of fresh)
        S.stgRed[f] = { at: Date.now(), jobId: job.id };
    saveJson(STG_RED_FILE, S.stgRed, 1);
    addCard({
        id: ibId(),
        kind: "stgred",
        epic: null,
        tree: "orchestrator-staging",
        to: viewEpic() ? orchKey(viewEpic().id) : "orchestrator",
        toTag: "ОРК",
        specs: fresh,
        task: job.task,
        input: job.input || "",
        jobId: job.id,
        at: Date.now(),
    });
    saveInbox();
}

export function stgRedText(it) {
    const label = ((TASKS[it.task] || {}).label || it.task) + (it.input ? " " + it.input : "");
    const head = "Диспетчерская: на САМОМ staging красное вне волн эпика. Нашла его сверка регресса (прогон " + it.jobId + ": " + label +
        "), лог " + String(logPath(it.jobId)).replace(/\\/g, "/") + ".";
    return [head, "Упавшие спеки:", ...it.specs.map((f) => "- " + f), prompt("staging-red-task")].join("\n");
}

/** Все спеки прошли после момента `at` на этом коде слота. */
export function specsPassedSince(specs, tree, fp, at, hist = S.specHist) {
    if (!specs.length || !fp)
        return false;
    const code = tree + ":" + fp;
    return specs.every((f) => (hist[f] || []).some((x) => x.ok && x.at > at && x.code === code));
}

/**
 * Сужение красного набора до упавших спек: последний прогон задачи у слота (покрывающий `input`, если он задан) красный
 * по коду, а не по окружению — перепрогон «только упавшие» той же задачи, если она умеет ввод из спек. → { task, input, specs, from } или null.
 */
export function narrowRedRun(tree, taskId, { input, jobs = jobList(), fails = failingSpecs } = {}) {
    const si = specInput(taskId);
    if (!si)
        return null;
    const j = [...jobs].reverse().find((k) => k.tree === tree && k.task === taskId && ["ok", "fail"].includes(k.status) && (input === undefined || jobCovers(k, { task: taskId, input })));
    if (!j || j.status !== "fail" || ENV_FAIL_RE.test(j.summary || ""))
        return null;
    const specs = [...new Set(fails(j.id))].filter(f => !excluded(taskId, f)).sort();
    return specs.length ? { task: taskId, input: si.make(specs), specs, from: j.id } : null;
}


// Для немедленной постановки берём только явный список. Фильтр мог захватить новые файлы.
// Адресная проверка должна состояться на запрошенной машине.
export function requestedRun(t, r) {
    if (!t?.fp || r.targetMachine || !namesOfInput(r.task, r.input)) return r;
    const plan = specsPlan(t, r.task, r.input);
    if (!plan || plan.todo.length === plan.all.length) return r;
    if (!plan.todo.length) return null;
    return { ...r, input: specInput(r.task).make(plan.todo) };
}
