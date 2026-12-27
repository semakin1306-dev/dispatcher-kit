// Уборка снимает только подтверждённые чистые worktree. Локальные данные и ветки не удаляются.
import { execFile } from "node:child_process";
import { MAIN, WT, loadEpics } from "../slots.mjs";
import { OWN, ownerOf, splitWorktrees } from "../ownership.mjs";
import { canonPath } from "../paths.mjs";

// Папки, которые оставить всегда; человек дополняет список настройкой keepWorktrees.
const KEEP_DEFAULT = [];
const git = (args, cwd = MAIN, timeout = 120000) =>
    new Promise((res) =>
        execFile("git", args, { cwd, timeout, windowsHide: true, maxBuffer: 16e6 }, (e, so, se) =>
            res({ ok: !e, out: String(so || "").trim(), err: String(se || "").trim() }),
        ),
    );

export function parseWorktrees(text) {
    return String(text || "")
        .split(/\r?\n\r?\n/)
        .filter(Boolean)
        .map((b) => ({
            p: (/^worktree (.*)$/m.exec(b) || [])[1],
            br: (/^branch refs\/heads\/(.*)$/m.exec(b) || [])[1] || null,
            head: (/^HEAD (.*)$/m.exec(b) || [])[1] || null,
            // Отсоединённый HEAD: ветки в porcelain нет, но коммиты живут только в рефлоге этой папки.
            detached: /^detached$/m.test(b),
        }))
        .filter((w) => w.p);
}

// Настройка keepWorktrees из файла настроек может быть чем угодно — не список значит «по умолчанию».
const keepOf = (k) => (Array.isArray(k) ? k : KEEP_DEFAULT);

/** Лишние рабочие копии (только свои слоты, см. ownership.mjs). epics — весь реестр: закрытые эпики называют свои папки. */
export function extraWorktrees(list, epics, { wtRoot = WT, keep, main = MAIN, isOwned } = {}) {
    return splitWorktrees(list, epics, { wtRoot, main, keep: keepOf(keep), isOwned }).extra;
}

/** План уборки: все копии репозитория, лишние (с числом невлитых коммитов ветки) и чужие — только для показа. */
export async function hygienePlan(epics, { wtRoot = WT, main = MAIN, keep } = {}) {
    const r = await git(["worktree", "list", "--porcelain"], main);
    if (!r.ok)
        throw new Error("git worktree list: " + r.err);
    const all = parseWorktrees(r.out), { extra, foreign } = splitWorktrees(all, epics, { wtRoot, main, keep: keepOf(keep) });
    for (const w of extra) {
        if (w.br) {
            // null — посчитать не вышло (таймаут, сломанный ref): ветку не трогаем, «0» здесь врал бы.
            const r = await git(["rev-list", "--count", "staging.." + w.br], main);
            w.ahead = r.ok ? Number(r.out || 0) : null;
        } else if (w.detached) {
            // У detached-копии ветки нет: её коммиты держит только рефлог этой папки. Считаем те, что не лежат ни в
            // одной ветке, и при любом сомнении папку не трогаем.
            const r = await git(["rev-list", "--count", "HEAD", "--not", "--branches"], w.p);
            w.detachedCommits = r.ok ? Number(r.out || 0) : null;
            w.ahead = w.detachedCommits === 0 ? 0 : null;
        } else {
            w.ahead = 0;
        }
    }
    return { total: all.length, extra, foreign, main, wtRoot, at: Date.now() };
}

export const hygieneNow = { total: 0, extra: 0, foreign: 0, at: 0, running: false };

/** Пересчитать план по реестру на диске (весь, с закрытыми эпиками) — одна дверь для счётчика страницы и кнопки. */
export async function hygieneRefresh({ keep, epics = loadEpics().epics } = {}) {
    const p = await hygienePlan(epics, { keep });
    Object.assign(hygieneNow, { total: p.total, extra: p.extra.length, foreign: p.foreign.length, at: p.at });
    return p;
}

/** Убрать подтверждённые чистые папки, не меняя ветки или stash. Активность сверяется непосредственно перед командой. */
export async function hygieneRun(plan, { isActive = () => false, gitRun = git } = {}) {
    const out = { removed: 0, branches: 0, stashed: 0, failed: 0, log: [] }, main = plan.main || MAIN;
    for (const w of plan.extra) {
        const name = w.p.split(/[\\/]/).pop();
        const skip = (why) => { out.failed++; out.log.push("✗ " + name + ": " + why + " — оставлена"); };
        const owned = () => ownerOf(w.p, { main, wtRoot: plan.wtRoot || WT }) === OWN.SLOT;
        if (w.own !== OWN.SLOT || !owned() || isActive(w)) { skip("нет отметки владения или папка занята"); continue; }
        const before = await gitRun(["rev-parse", "--verify", "HEAD"], w.p);
        if (!before.ok || !w.head || before.out !== w.head) { skip("HEAD сменился или неизвестен"); continue; }
        // У detached HEAD может быть уникальная история в рефлоге: уборка не должна её терять.
        const branch = await gitRun(["symbolic-ref", "--quiet", "HEAD"], w.p);
        if (!branch.ok || !w.br || branch.out !== "refs/heads/" + w.br) { skip("ветка сменилась или неизвестна"); continue; }
        const st = await gitRun(["status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"], w.p);
        if (!st.ok || st.out) { skip(st.ok ? "есть несохранённые или игнорируемые файлы" : "git status не выполнен"); continue; }
        // Несохранённые изменения, возникшие между проверкой и удалением, дополнительно защищает сам Git.
        if (!owned() || isActive(w) || canonPath(w.p) === canonPath(main)) { skip("папка занята или не принадлежит диспетчерской"); continue; }
        const rm = await gitRun(["worktree", "remove", w.p], main, 600000);
        if (!rm.ok) { skip(rm.err.slice(0, 160)); continue; }
        out.removed++;
        out.log.push("ветка оставлена: " + w.br);
    }
    return out;
}

// Автоматически убираем только известные завершённые слоты. Неизвестные
// папки, оркестраторы, открытые поезда и непроверенные ветки остаются.
export async function retireCompleted({registry,keep=[],busy,main=MAIN,wtRoot=WT}) {
    const eligible=(w,epics)=>{
        const slot=w.p.split(/[\\/]/).pop()
        const owners=epics.filter(e=>!e.repo && e.slots?.some(s=>s.slot===slot))
        if (owners.length!==1 || keepOf(keep).includes(slot) || !w.br || w.ahead!==0) return false
        const e=owners[0], s=e.slots.find(s=>s.slot===slot)
        return s.branch===w.br && (e.status==="closed" || !!s.archived) &&
            !epics.some(other=>other.orch?.path && canonPath(other.orch.path)===canonPath(w.p))
    }
    const epics=registry()
    const plan=await hygienePlan(epics.map(e=>({...e,slots:(e.slots||[]).filter(s=>!s.archived)})),{keep,main,wtRoot})
    plan.extra=plan.extra.filter(w=>eligible(w,epics))
    return hygieneRun(plan,{isActive:w=>busy(w) || !eligible(w,registry())})
}
