import { test } from "node:test";
import assert from "node:assert/strict";
import { slotProgress, slotLine, finishSlot } from "./slot-progress.mjs";

const steps = [{run:"npm ci"}, {run:"npm run build", when:"build"}];
test("карточка показывает весь план с очереди и подсвечивает следующий этап", () => {
    const p = slotProgress(steps, {build:true, hook:true, workspace:true});
    assert.equal(p.total, 7);
    slotLine(p, "✔ worktree — готово");
    assert.equal(p.phase, "Зависимости");
    slotLine(p, "✔ подготовка: npm ci");
    assert.equal(p.phase, "Сборка");
    slotLine(p, "✔ подготовка: npm run build");
    slotLine(p, "✔ slotPrepare проекта — шагов ещё 2");
    slotLine(p, "✔ slotPrepare: первый");
    assert.equal(p.done, 3);
    slotLine(p, "✔ slotPrepare: второй");
    assert.equal(p.phase, "Настройки агента");
    for (const l of ["✔ хук commit-msg","– запреты агента","✔ дерево — чистое"]) slotLine(p,l);
    assert.equal(p.phase, "Рабочая область");
    finishSlot(p, "ok");
    assert.equal(p.done, 7);
    assert.equal(p.phase, "готово");
});
test("ошибка подготовки не переезжает на следующий этап", () => {
    const p = slotProgress(steps);
    assert.equal(p.total, 4);
    for (const l of ["✔ worktree", "✖ подготовка: npm ci", "✔ хук commit-msg", "✔ запреты агента", "✔ дерево"]) slotLine(p,l);
    finishSlot(p,"fail");
    assert.equal(p.phase,"Зависимости");
    assert.equal(p.stages["prepare-1"],"fail");
});
test("для чтения исключаются сборка и функция проекта, ранний отказ виден", () => {
    const p = slotProgress(steps,{readOnly:true, hook:true, build:true});
    assert.deepEqual(p.plan.map(x=>x[0]),["worktree","agent","дерево"]);
    finishSlot(p,"fail");
    assert.equal(p.stages.worktree,"fail");
});
