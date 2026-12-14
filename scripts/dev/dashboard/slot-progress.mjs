// Карточка показывает весь план до первого сообщения скрипта. В план не попадают команды проекта.
export function slotProgress(steps, { build, readOnly, hook, workspace } = {}) {
    const plan = [["worktree", "Папка и ветка"]];
    if (!readOnly) {
        for (const step of steps) {
            if (step.when === "build" && !build) continue;
            const label = step.when === "build" ? "Сборка" : /\b(?:install|ci)\b/.test(step.run) ? "Зависимости" : "Подготовка " + plan.length;
            plan.push(["prepare-" + plan.length, label]);
        }
        if (hook) plan.push(["project", "Настройки проекта"]);
    }
    plan.push(["agent", "Настройки агента"], ["дерево", "Проверка чистоты"]);
    if (workspace) plan.push(["workspace", "Рабочая область"]);
    return { kind: "slotup", plan, stages: {}, total: plan.length, done: 0, unit: "этап", approx: false, phase: plan[0][1] };
}

function mark(p, id, status) {
    if (!id || !p.plan.some(([key]) => key === id) || p.stages[id] === "fail") return;
    p.stages[id] = status;
    p.done = Object.keys(p.stages).length;
    const next = p.plan.find(([key]) => p.stages[key] === "fail") || p.plan.find(([key]) => !p.stages[key]);
    p.phase = next?.[1] || "готово";
}

export function slotLine(p, line) {
    const m = /^([✔✓✖✗–])\s+(.+)$/.exec(line);
    if (!m) return;
    const status = "✔✓".includes(m[1]) ? "ok" : m[1] === "–" ? "skip" : "fail";
    const text = m[2], pending = () => p.plan.find(([id]) => id.startsWith("prepare-") && !p.stages[id])?.[0];
    if (/^worktree(?: |$)/.test(text)) mark(p, "worktree", status);
    else if (/^(?:подготовка|prepare):/.test(text)) mark(p, pending(), status);
    else if (/^(?:подготовка|prepare)(?: |$)/.test(text) && status === "skip") {
        while (pending()) mark(p, pending(), "skip");
    } else if (text.startsWith("slotPrepare проекта")) {
        p.remaining = Number(/шагов ещё (\d+)/.exec(text)?.[1] || 0);
        if (!p.remaining || status !== "ok") mark(p, "project", status);
    } else if (text.startsWith("slotPrepare:")) {
        if (status === "fail" || --p.remaining <= 0) mark(p, "project", status);
    } else if (text.startsWith("хук commit-msg")) {
        if (status === "fail") mark(p, "agent", status);
    } else if (text.startsWith("запреты агента")) mark(p, "agent", status === "skip" ? "ok" : status);
    else if (/^дерево(?: |$)/.test(text)) mark(p, "дерево", status);
}

export function finishSlot(p, status) {
    if (status === "ok") mark(p, "workspace", "ok");
    if (status === "fail" && !Object.values(p.stages).includes("fail"))
        mark(p, p.plan.find(([id]) => !p.stages[id])?.[0], "fail");
}
