// epic-freeze.mjs — остановка уже идущей работы эпика при постановке на паузу (04.12.2026).
//
// Запрет «вперёд» (нельзя запускать) живёт в epic-pause.mjs и стоит на каждом входе. Здесь — то, что уже идёт в
// момент нажатия: живые агенты эпика (оркестратор и слоты) останавливаются, незаконченные прогоны снимаются,
// карточки «передать работу» и «запустить слот» убираются, чтобы после снятия паузы не поехало старое.
//
// Сторож pauseWatch() зовётся boot.mjs раз в 15 с: пауза, поставленная командой epic.mjs в терминале или пережившая
// перезапуск сервера, тоже должна остановить работу, а не только запретить новую. Сторож ничего не делает, пока
// нет ни одного эпика на паузе (одна проверка множества — без чтения реестра).

import { agents, rememberPausedTurn, restorePausedTurns, stopAgent } from "./agents.mjs";
import { jobList } from "./jobs.mjs";
import { cancelJobNow } from "./runner.mjs";
import { checkOnly } from "./recovery-rules.mjs";
import { PROJECT } from "../slots.mjs";
import { drainState } from "./epics.mjs";
import { epicOfKey, trainWaveOf, treeByKey } from "./trees.mjs";
import { inboxCards, keepCards, saveInbox } from "./inbox.mjs";
import { logEvent } from "./config.mjs";
import { pausedEpic, pausedEpicIds } from "./epic-pause.mjs";
import { freezeSummary, pauseAudit } from "./epic-pause-rules.mjs";

const LIVE_JOB = new Set(["queued", "waiting", "running"]);

/** Эпик ключа агента/слота; для staging и main — null (общие линии не принадлежат эпику). */
const epicOf = (key) => {
    try {
        return epicOfKey(key) || null;
    }
    catch {
        return null;
    }
};

/** Карточка работы относится к эпику: по слоту в tree, по адресату или по полю epic. */
function cardEpic(card) {
    if (!card)
        return null;
    if (card.epic)
        return card.epic;
    return epicOf(card.tree) || epicOf(card.to) || null;
}

/**
 * Остановить всё, что идёт по эпику. → { agents, jobs, cards } — сколько остановлено.
 * quiet — без события на каждую остановку (сторож зовёт его каждые 15 с, событие пишется только когда что-то было).
 */
export async function freezeEpic(id, { why = "эпик на паузе", quiet = false } = {}) {
    const ep = pausedEpic(id);
    if (!ep)
        return { agents: 0, jobs: 0, cards: 0 };
    // 1. Живые агенты эпика — оркестратор и слоты. stopAgent прерывает ход и снимает процесс; сессия остаётся.
    const live = [];
    for (const [key, a] of agents) {
        if (!a || a.dead)
            continue;
        if (epicOf(key) === id)
            live.push({ key, epic: id, running: true });
    }
    const jobs = jobList()
        .filter((j) => LIVE_JOB.has(j.status))
        .map((j) => ({ id: j.id, epic: j.epic || epicOf(j.tree), tree: j.tree, status: j.status, cancelled: !!j.cancelled }));
    const audit = pauseAudit({ paused: [id], agents: live, jobs });
    for (const key of audit.stopAgents) {
        const a = agents.get(key);
        if (!a || a.dead)
            continue;
        try {
            rememberPausedTurn(a, id);
            stopAgent(a, why);
        }
        catch (e) {
            console.error("пауза: агент " + key + " не остановился:", e.message);
        }
    }
    // 2. Незаконченные прогоны — снять из очереди или прервать. cancelJobNow сам пишет журнал и снимает процесс.
    let cancelled = 0;
    for (const jid of audit.cancelJobs) {
        const j = jobList().find((x) => x.id === jid);
        if (!j)
            continue;
        try {
            if (checkOnly(j, PROJECT.stations)) {
                j.pausedEpic = id;
                j.pausedBranch = treeByKey(j.tree)?.plannedBranch;
                j.pausedWave = trainWaveOf(j.tree);
                j.pausedAt = Date.now();
            }
            if (await cancelJobNow(j, why))
                cancelled++;
        }
        catch (e) {
            console.error("пауза: прогон " + jid + " не снялся:", e.message);
        }
    }
    // 3. Карточки работы: «передать агенту» и «запустить слот». После снятия паузы они не должны выстрелить старым.
    const before = inboxCards().length;
    keepCards((c) => !(cardEpic(c) === id && (c.kind === "relay" || c.kind === "slotstart")));
    const cards = before - inboxCards().length;
    if (cards)
        saveInbox();
    const res = { agents: audit.stopAgents.length, jobs: cancelled, cards };
    if (!quiet || res.agents || res.jobs || res.cards) {
        logEvent("epic.freeze", { epic: id, agents: res.agents, jobs: res.jobs, cards: res.cards, why });
        console.log("пауза эпика " + id + ": " + freezeSummary(res));
    }
    return res;
}

/**
 * Сторож паузы (boot.mjs, раз в 15 с): у каждого эпика на паузе ничего не идёт.
 * Возвращает итоги по эпикам, где что-то пришлось остановить.
 */
export async function pauseWatch() {
    if (!drainState()) await restorePausedTurns();
    const ids = pausedEpicIds();
    if (!ids.size)
        return [];
    const out = [];
    for (const id of ids) {
        const r = await freezeEpic(id, { why: "эпик на паузе", quiet: true });
        if (r.agents || r.jobs || r.cards)
            out.push({ epic: id, ...r });
    }
    return out;
}

/** Пауза ли дерево/ключ (для подсказок страницы и журнала). */
export const pausedKey = (key) => {
    const id = epicOf(key);
    return !!(id && pausedEpic(id));
};
