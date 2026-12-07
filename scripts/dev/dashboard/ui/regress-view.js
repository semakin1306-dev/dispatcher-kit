// regress-view.js — состояние кнопки «Регресс»: пока агент правит упавший регресс, перепрогон не предлагаем.
// Лист без импортов — его проверяет node --test regress-view.test.mjs.
//
// Владелец 24.11: кнопка «▶ Регресс вагона» горела активной, хотя агент уже получил отчёт и правил код. Владелец
// думал, что должен нажать. Пока агент занят ходом после красного регресса, кнопка серая; автопоезд запустит
// перепрогон сам после коммита. Автопоезд выключен — кнопка остаётся активной: ждать нечего, решает человек.
export const REGRESS_FIXING = "агент исправляет упавший регресс";

export function regressFixing({ verdict = "", agentBusy = false, autoTrain = true } = {}) {
    return verdict === "fail" && !!agentBusy && autoTrain !== false;
}

export function regressButtonState({ hasItems = true, verdict = "", agentBusy = false, autoTrain = true } = {}) {
    if (!hasItems)
        return { hidden: true, disabled: false, label: "", tip: "" };
    if (regressFixing({ verdict, agentBusy, autoTrain }))
        return {
            hidden: false,
            disabled: true,
            label: "⏳ " + REGRESS_FIXING,
            tip: "Агент получил отчёт об упавшем регрессе и правит код. Перепрогон — после его коммита: автопоезд запустит сам.",
        };
    return { hidden: false, disabled: false, label: "", tip: "" };
}
