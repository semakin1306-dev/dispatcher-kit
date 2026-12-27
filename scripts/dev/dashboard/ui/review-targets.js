// Показываем все выданные попытки вагона, включая незавершённые после перезапуска.
const marks = {
    empty: ["", "осталась"],
    green: ["✓", "пройдено"],
    red: ["×", "есть замечания"],
    running: ["•", "идёт проверка"],
    error: ["!", "нет подтверждённого вердикта"],
};

// Пять кружков в группе. При большом лимите показываем окно вокруг текущего хода.
function turnTargets({turns, maxTurns, turnStates = []}, busy, compact) {
    if (!Number.isSafeInteger(turns) || turns < 0 || !Number.isSafeInteger(maxTurns) || maxTurns < 1) return "";
    const total = Math.max(turns,maxTurns);
    const first = Math.min(Math.max(0,total-50),Math.max(0,turns-25));
    const end = Math.min(total,first+50);
    const remaining = Math.max(0,maxTurns-turns);
    const note = turnStates.includes("held") ? (busy ? "Идёт ход" : "Ход в резерве") : !remaining ? "Лимит ходов" : remaining===1 ? "Последний ход" : "Осталось " + remaining;
    if (compact) {
        const unknown = turnStates.includes("unknown");
        const hint = "Ходы автора · "+turns+" из "+maxTurns+" · "+note+(unknown ? " · Сверить расход" : "");
        const tone = unknown || !remaining ? "bad" : remaining===1 || turnStates.includes("held") ? "warn" : "";
        return `<div class="budget-meter turn-meter ${tone}" title="${hint}">
            <div><b>Ходы</b><strong>${turns}/${maxTurns}</strong></div>
            <div class="budget-track" role="meter" aria-label="Ходы автора" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${turns}" aria-valuetext="${hint}">
                <i style="width:${100*turns/total}%"></i>
            </div></div>`;
    }
    const groups = [];
    for (let i=first;i<end;i+=5) {
        let dots = "";
        for (let j=i;j<Math.min(end,i+5);j++) {
            const [state,text] = j>=turns ? ["empty","доступен"] :
                turnStates[j]==="held" ? ["held","в резерве"] :
                turnStates[j]==="unknown" ? ["unknown","расход требует сверки"] : ["used","использован"];
            dots += `<i class="turn-dot ${state}" title="Ход ${j+1} · ${text}"></i>`;
        }
        groups.push(`<span aria-hidden="true">${dots}</span>`);
    }
    const window = total>50 ? " · ходы "+(first+1)+"–"+end : "";
    return `<div class="turn-targets" role="group" aria-label="Ходы автора">
        <div><b>Ходы ${turns}/${maxTurns}</b><span class="${remaining===1 ? "last-attempt" : remaining ? "" : "stop"}">${note}${window}</span></div>
        <div class="turn-grid">${groups.join("")}</div></div>`;
}

export function reviewTargets(t, live = false, busy = false, compact = false) {
    const shots = t.budget?.review?.targets;
    if (!t.budget || t.budget.error || t.readOnly || t.kind !== "slot") return "";
    const turns = turnTargets(t.budget,busy,compact);
    if (!shots) return turns;
    const row = (name, history, limit) => {
        const count = Math.max(limit,history.length);
        const first = compact ? Math.min(Math.max(0, count-4), Math.max(0,history.length-3)) : 0;
        const cells = Array.from({length:compact ? Math.min(4,count) : count}, (_, index) => {
            const i = first + index;
            let state = history[i] || "empty";
            if (!Object.hasOwn(marks,state) || state === "running" && !live) state = "error";
            const [symbol,text] = marks[state], label = name + " · попытка " + (i+1) + " · " + text;
            return `<span class="shot ${state}" role="img" aria-label="${label}" title="${label}">${symbol}</span>`;
        });
        const last=!live && !closed && !shots.exhausted && history.length===limit-1;
        const both=shots.astra.length>=shots.astraLimit && shots.flash.length>=shots.flashLimit;
        const hint="Добавить "+(both ? "по одной попытке Flash и Astra" : "одну попытку "+name)+" и продолжить работу слота";
        const plus=stopped && !busy && history.length>=limit && /^[a-f0-9]{64}$/.test(t.reviewAttempt || "") ?
            `<button class="shot-add" data-act="addattempt" data-id="${t.reviewAttempt}" aria-label="${hint}" title="${hint}">+</button>` : "";
        const tone = last ? ' class="last-attempt" title="Осталась одна попытка"' : stopped && history.length>=limit ? ' class="stop"' : "";
        return `<div class="shot-row"><b>${name}</b><span${tone}>${history.length}/${limit}</span>${cells.join("")}${plus}</div>`;
    };
    const closed = shots.astra.at(-1) === "green" && (t.verdict?.merged || t.stages?.some(s => s.id === "review" && s.done));
    const stopped = shots.exhausted && !live && !closed;
    const previous=shots.previous ? " · ранее Flash "+shots.previous.flash.length+", Astra "+shots.previous.astra.length : "";
    const pending = t.budget.review.pendingScreen ? "Сверка ответа Flash" :
        t.review?.previousBaseApproval ? "Одобрена прежняя база" : "Ревью не закрыто";
    const label = live ? "Идёт ревью" : t.review?.disputed && !stopped && !closed ? "Возражения передаются Astra" : closed ? "Ревью закрыто" : stopped ? "Слот остановлен · лимит " +
        (shots.exhausted === "Flash" ? "Flash" : "Astra") : pending;
    const series=row("Flash",shots.flash,shots.flashLimit)+row("Astra",shots.astra,shots.astraLimit);
    if (compact) return `<div class="shot-series" role="group" title="${label}${previous}" aria-label="${label}${previous}">${series}</div>${turns}`;
    return `<div class="review-targets"><div>${series}</div>
        <span class="shot-status ${stopped ? "stop" : closed ? "pass" : ""}">${label}${previous}</span></div>${turns}`;
}

/** Токены коротко: 12,3 тыс., 4,5 млн — как в «Ходе эпика». */
export const tokShort = (n) => {
    const v = Math.max(0, Number(n) || 0);
    return v >= 1e6 ? (v / 1e6).toFixed(1).replace(".", ",") + " млн" : v >= 1e3 ? (v / 1e3).toFixed(1).replace(".", ",") + " тыс." : String(Math.round(v));
};

function budgetMeter(name,b,format,compact=false) {
    if (!b) return "";
    if (!(b.limit>0) || !Number.isFinite(b.remaining)) return "";
    const status=b.unknown || !b.remaining ? "bad" : b.warn ? "warn" : "";
    const estimate=b.estimated ? ", из них по оценке "+Number(b.estimated) : "";
    const info="Списано "+Number(b.spent)+estimate+", резерв "+Number(b.reserved)+", осталось "+Number(b.remaining)+" из "+Number(b.limit)+". Без чтения кеша";
    const free=Math.max(0,Math.min(100,100*b.remaining/b.limit));
    const reserve=Math.max(0,Math.min(100-free,100*(b.reserved || 0)/b.limit));
    const percent=free>0 && free<1 ? "&lt;1%" : Math.floor(free)+"%";
    const caption=name+" · осталось "+format(b.remaining)+" из "+format(b.limit);
    const reserveText=b.reserved ? `<span class="reserve-label">резерв ${format(b.reserved)}</span>` : "";
    const hint=(b.unknown ? "Сверить расход · " : "")+caption+" · "+info;
    return `<div class="budget-meter ${status}" title="${hint}">
        <div><b>${compact ? name.split(" · ")[0] : name}</b><strong>${percent}</strong></div>
        <div class="budget-track" role="meter" aria-label="${caption}" aria-valuenow="${b.remaining}" aria-valuemin="0" aria-valuemax="${b.limit}" aria-valuetext="${info}">
            <i style="width:${free}%"></i><i class="${reserve ? "reserved" : ""}" style="width:${reserve}%"></i>
        </div>
        ${compact ? "" : `<div><span>${b.unknown ? "Сверить расход · " : ""}Осталось ${format(b.remaining)} из ${format(b.limit)}</span>${reserveText}</div>`}
    </div>`;
}

// Снимок общий для всех деревьев выбранного эпика.
export function epicBudgetChips(trees,epicId) {
    const budget=trees?.find(t=>t.epic===epicId && t.budget?.epic)?.budget;
    if (!budget) return "";
    const meters=budgetMeter("Flash · Эпик",budget.flash?.epic,tokShort) +
        budgetMeter(budget.flash ? "Codex · Эпик" : "Эпик",budget.epic,tokShort);
    return meters ? '<div class="epic-budgets">'+meters+'</div>' : "";
}

// У каждого провайдера свой остаток. Оценка уже включена в списание.
export function budgetChips(budget,orch,format,waiting=false,compact=false) {
    if (!budget) return "";
    if (budget.unassigned) return '<span class="chip bad">Сверьте провайдера старых расходов</span>';
    if (budget.error) return '<span class="chip bad">Бюджет недоступен</span>';
    const flash=budget.flash;
    const repair=budget.repair;
    const missing=waiting && repair?.missing ? '<span class="chip bad">Flash · на исправление не хватает '+Number(repair.missing)+' токенов</span>' : "";
    const final=waiting && flash && budget.review?.available<budget.review?.need ?
        '<span class="chip bad">Codex · на ревью не хватает '+Number(budget.review.need-budget.review.available)+' токенов</span>' : "";
    const exhausted=!orch && budget.turns>=budget.maxTurns && budget.maxTurns>0;
    const turns=exhausted ? '<span class="chip bad">Ходы автора исчерпаны · '+Number(budget.turns)+'/'+Number(budget.maxTurns)+'</span>' : "";
    const meters=budgetMeter("Flash · Волна",flash?.wave,format,compact) +
        budgetMeter(flash ? "Codex · Волна" : "Волна",budget.wave,format,compact) +
        (orch ? budgetMeter(flash ? "Codex · Оркестратор" : "Оркестратор",budget.orch,format) : "");
    const warnings=turns+missing+final;
    return (warnings ? '<div class="budget-warnings">'+warnings+'</div>' : "") +
        (meters ? '<div class="budget-meters">'+meters+'</div>' : "");
}

// В шапке только показатели текущей волны. Общие остатки — у вкладок эпиков.
export function slotUsage(t,live,busy) {
    if (t.kind!=="slot" || !t.budget) return "";
    const waiting=t.review?.fresh && !t.review.reported && t.review.verdict && t.review.verdict!=="ЗА";
    const content=reviewTargets(t,live,busy,true)+budgetChips(t.budget,false,tokShort,waiting,true);
    return content ? `<div class="slot-usage" role="group" aria-label="Лимиты волны">${content}</div>` : "";
}
