// Проверки перед сборкой обязательны только в проектах, где их включили.
// Зачёт действует на неизменном коде. После автоисправления нужен контрольный проход.
export function earlyState(jobs, key, task, fp) {
    const j = jobs.findLast(x => x.tree === key && x.task === task && x.fpEnd === fp && ["ok", "fail"].includes(x.status));
    if (!fp || !j) return { done: false, hint: "нужна проверка текущего кода" };
    if (j.status === "fail") return { done: false, outcome: "failed", hint: j.id + " · " + (j.summary || "ошибка проверки") };
    if (j.fpStart !== fp) return { done: false, hint: "код изменился, нужна повторная проверка" };
    return { done: true, hint: j.id + " · проверено на текущем коде" };
}
