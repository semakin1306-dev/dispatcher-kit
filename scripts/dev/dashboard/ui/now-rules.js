// now-rules.js — «Сейчас»: режим автоматики, здоровье пульта, очередь решений, смена и безопасное состояние.
//
// Чистые правила: ни DOM, ни S. На вход — данные страницы, на выход — объекты для отрисовки. Так их можно проверить
// тестом и переиспользовать в панели «Сейчас», в шапке и в тестах, не поднимая браузер.
//
// Главная мысль: пульт не перечисляет сигналы, а отвечает на пять вопросов — что идёт, что стоит, что требует меня,
// что сделает автоматика, что было без меня. Всё остальное — шум.

/** Вес последствия: bad — решение нужно сейчас, go — готово к действию, warn — ждёт, info — к сведению. */
export const SEVERITY = { bad: 3, go: 2, warn: 1, info: 0 };

export const severity = (k) => SEVERITY[k] || 0;

/** Возраст в человеческом виде: «35 мин», «2 ч 14 мин», «2 сут 3 ч». */
export function ageText(ms) {
    const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return d + " сут " + h + " ч";
    if (h) return h + " ч " + String(m).padStart(2, "0") + " мин";
    return m + " мин";
}

/** Возраст пункта: at — когда возник; null — возраст неизвестен. */
export function itemAge(item, now = Date.now()) {
    const at = Number(item && item.at);
    return at > 0 ? Math.max(0, now - at) : null;
}

/**
 * Очередь решений: сначала последствие, потом возраст (старое выше), потом исходный порядок.
 * Не мутирует вход; возвращает копии с ageMs.
 */
export function rankItems(items = [], now = Date.now()) {
    return [...items]
        .map((x, i) => ({ x, i, sev: severity(x && x.k), age: itemAge(x, now) }))
        .sort((a, b) => b.sev - a.sev || (b.age || 0) - (a.age || 0) || a.i - b.i)
        .map(({ x, age }) => ({ ...x, ageMs: age }));
}

/** Группировка по смысловой группе: вопросы, агенты, staging, память, слоты, выкат. */
export function groupItems(items = []) {
    const out = {};
    for (const x of items) {
        const g = (x && x.group) || "Прочее";
        (out[g] || (out[g] = [])).push(x);
    }
    return out;
}

/**
 * Режим автоматики и ближайшее следствие. hold — владелец нажал «Стоп всё»: новые прогоны и вливы заморожены.
 * Это не настройка, а состояние, поэтому важнее autoMerge.
 */
export function modeView(settings = {}, { drain = false } = {}) {
    const autoMerge = !!settings.autoMerge, autoCommit = !!settings.autoCommit, autoTrain = !!settings.autoTrain;
    const id = drain ? "hold" : autoMerge ? "merge" : autoCommit ? "commit" : "manual";
    const label = { manual: "Ручной", commit: "Коммит", merge: "Влив", hold: drain?.standby ? "Ожидание" : "Стоп" }[id];
    const next = {
        manual: "После зелёного ревью волна ждёт вашего «Влить».",
        commit: "После зелёного ревью — автокоммит; влив ждёт вас.",
        merge: "После зелёных гейтов — автовлив; прод только вы.",
        hold: drain?.standby ? "Новые операции не запускаются." : "Новые прогоны и вливы заморожены. Идущее доигрывает.",
    }[id];
    const steps = {
        manual: ["Ждёт вашего «Влить»", "staging обновлён", "Только вы, с фразой"],
        commit: ["Автокоммит после ревью", "staging обновлён", "Только вы, с фразой"],
        merge: ["Автовлив после ревью", "staging обновлён", "Только вы, с фразой"],
        hold: ["Новые не стартуют", "Идущее доигрывает", "Снять заморозку"],
    }[id];
    return {
        id,
        label,
        tone: id === "hold" && !drain?.standby ? "bad" : id === "manual" ? "" : "warn",
        next,
        steps,
        autoTrain,
        selfCommit: settings.selfCommit || "word",
        drain: !!drain,
        flags: [autoTrain ? "автопоезд" : "автопоезд выкл.", "коммит: " + selfCommitText(settings.selfCommit)],
    };
}

export function selfCommitText(v) {
    return v === "station" ? "после станции" : v === "free" ? "свободно" : "по слову";
}

/**
 * Здоровье пульта: пульс, снимок, агенты, очередь, память, связь, заморозка.
 * tone: ok — всё живо, warn — есть внимание, bad — есть сбой.
 */
export function healthView(S = {}) {
    const items = [];
    const add = (label, value, tone, hint = "") => items.push({ label, value, tone, hint });

    const pulseAge = S.pulse && Number.isFinite(Number(S.pulse.ageSec)) ? Number(S.pulse.ageSec) : null;
    if (pulseAge == null) add("пульс", "нет данных", "warn", "сервер не отдал пульс");
    else if (pulseAge > 180) add("пульс", "нет " + Math.round(pulseAge / 60) + " мин", "bad", "sentry перезапустит пульт");
    else if (pulseAge > 90) add("пульс", pulseAge + " с", "warn", "тик опаздывает");
    else add("пульс", pulseAge + " с", "ok", "сторож жив");

    const snapAge = Number(S.snapAgeSec);
    if (!Number.isFinite(snapAge)) add("снимок", "нет", "warn");
    else if (snapAge > 300) add("снимок", "устарел " + Math.round(snapAge / 60) + " мин", "bad", "git мог измениться");
    else if (snapAge > 120) add("снимок", Math.round(snapAge / 60) + " мин", "warn");
    else add("снимок", snapAge + " с", "ok");

    const agents = Object.values(S.agents || {}).filter((a) => a && a.running);
    const busy = agents.filter((a) => a.busy).length;
    const pending = agents.reduce((n, a) => n + (Number(a.pending) || 0), 0);
    if (pending) add("агенты", agents.length + " / " + busy + " · " + pending + " ждут", "warn", "просят разрешение");
    else add("агенты", agents.length + " / " + busy, "ok", "живые / пишут");

    const queue = S.workload?.runners.wait ?? Object.values(S.queue || {}).reduce((n, v) => n + (Number(v) || 0), 0) + (S.allJobs || S.jobs || []).filter((j) => j.status === "waiting").length;
    if (queue > 20) add("очередь", queue + "", "bad", "много ждёт места");
    else if (queue > 8) add("очередь", queue + "", "warn");
    else add("очередь", queue + "", "ok");

    const mem = S.mem && Number(S.mem.freeCommitGB);
    if (!Number.isFinite(mem)) add("память", "не измерена", "warn");
    else if (mem < 3) add("память", mem.toFixed(1) + " ГБ", "bad", "тяжёлые прогоны встанут");
    else if (mem < 8) add("память", mem.toFixed(1) + " ГБ", "warn");
    else add("память", mem.toFixed(1) + " ГБ", "ok");

    if (S.serverOnline === false) add("связь", "нет", "bad", "удалённая машина молчит");
    if (S.drain) add("движение", "остановлено", "warn", "новые прогоны не стартуют");

    const tone = items.some((x) => x.tone === "bad") ? "bad" : items.some((x) => x.tone === "warn") ? "warn" : "ok";
    const text = tone === "bad" ? "есть сбой" : tone === "warn" ? items.filter((x) => x.tone !== "ok").length + " внимания" : "всё живо";
    return { tone, text, items };
}

const SETTING_LABELS = [
    ["autoResults", "автоотчёт слоту"],
    ["autoTrain", "автопоезд"],
    ["autoCommit", "автокоммит"],
    ["autoMerge", "автовлив"],
    ["autoSyncConflict", "автоподтягивание"],
    ["fullPermissions", "полные разрешения"],
    ["selfCommit", "коммит агента"],
    ["retroAuto", "ретро само"],
    ["tgBot", "бот Telegram"],
    ["commitTrailer", "подпись коммита"],
];

const SETTING_DEFAULTS = {
    autoResults: true, autoTrain: false, autoCommit: false, autoMerge: false, autoSyncConflict: false,
    fullPermissions: false, selfCommit: "word", retroAuto: false, tgBot: false, commitTrailer: "",
};

/** Что в настройках отличается от безопасных умолчаний: это часть «смены» — владелец должен видеть изменения. */
export function settingChanges(settings = {}, now = Date.now()) {
    const out = [];
    for (const [key, label] of SETTING_LABELS) {
        const d = SETTING_DEFAULTS[key], v = key in settings ? settings[key] : d;
        if (key === "commitTrailer") {
            if (String(v || "").trim()) out.push({ key, label, value: "задана" });
            continue;
        }
        if (v === d) continue;
        if (key === "selfCommit") out.push({ key, label, value: selfCommitText(v) });
        else out.push({ key, label, value: v ? "включено" : "выключено" });
    }
    if (Number(settings.autoOwnerUntil) > now) {
        out.push({ key: "autoOwnerUntil", label: "ночной режим", value: "до " + new Date(Number(settings.autoOwnerUntil)).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) });
    }
    return out;
}

const short = (s, n = 90) => {
    const t = String(s || "").replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/**
 * «Смена»: что было с прошлого визита. Только чтение состояния: влилось, упало, ждёт, изменилось, подозрительно.
 * since — начало окна; по умолчанию 12 часов (первый визит без отметки).
 */
export function shiftDigest(S = {}, { since = Date.now() - 12 * 3600e3, now = Date.now() } = {}) {
    const from = Number(since) || 0;
    const jobs = (S.jobs || []).filter((j) => (j.endedAt || j.startedAt || j.queuedAt || 0) >= from);
    const merged = jobs
        .filter((j) => j.status === "ok" && (j.task === "merge" || j.task === "train"))
        .map((j) => ({ id: j.id, tree: j.tree, task: j.task, at: j.endedAt || j.startedAt || 0, text: (j.task === "train" ? "Поезд" : "Влив") + " " + j.id + (j.tree ? " · " + j.tree : "") }));
    const deployed = jobs
        .filter((j) => j.status === "ok" && (j.task === "deploy-staging" || j.task === "release"))
        .map((j) => ({ id: j.id, at: j.endedAt || j.startedAt || 0, text: (j.task === "release" ? "Прод" : "Стенд") + " " + j.id }));
    const failed = jobs
        .filter((j) => j.status === "fail")
        .map((j) => {
            const summary = String(j.summary || "");
            const infra = !!(j.envFail || j.infra || /ENOSPC|инфраструктур|spawn|памят|OOM|not found/i.test(summary));
            return { id: j.id, tree: j.tree, task: j.task, at: j.endedAt || j.startedAt || 0, infra, text: (j.task || "прогон") + " " + j.id + (j.tree ? " · " + j.tree : "") + (summary ? " — " + short(summary) : "") };
        });
    const questions = (S.inbox || [])
        .filter((c) => c && c.kind === "ownerq" && !c.closed && !c.answered)
        .map((c) => ({ id: c.id, tree: c.tree, at: c.at || 0, ageMs: Math.max(0, now - Number(c.at || now)), text: short(c.text, 150) }));
    const waitingJobs = (S.jobs || [])
        .filter((j) => ["queued", "waiting"].includes(j.status))
        .map((j) => ({ id: j.id, tree: j.tree, task: j.task, at: j.queuedAt || j.startedAt || 0, text: (j.label || j.task || "прогон") + " " + j.id + (j.waitReason ? " — " + short(j.waitReason) : " — ждёт места") }));
    const changed = settingChanges(S.settings || {}, now);
    const suspicious = [];
    for (const [key, a] of Object.entries(S.agents || {})) {
        if (!a || !a.running || a.busy) continue;
        const idle = Number(a.idleSec);
        if (Number.isFinite(idle) && idle >= 1800) suspicious.push({ key, at: now - idle * 1000, text: key + " молчит " + Math.round(idle / 60) + " мин — процесс жив, но без дела" });
    }
    if (Number(S.snapAgeSec) > 300) suspicious.push({ key: "snap", at: now - Number(S.snapAgeSec) * 1000, text: "снимок git устарел: " + Math.round(Number(S.snapAgeSec) / 60) + " мин" });
    if (S.serverOnline === false) suspicious.push({ key: "server", at: now, text: "удалённая машина не на связи — прогоны могут стоять" });
    if ((S.workload?.runners.wait ?? Object.values(S.queue || {}).reduce((n, v) => n + (Number(v) || 0), 0)) > 10) suspicious.push({ key: "queue", at: now, text: "очередь больше 10 — проверьте, где стоит" });
    if (S.drain) suspicious.push({ key: "drain", at: Number(S.drain.since) || now, text: "движение остановлено" });

    const counts = {
        merged: merged.length + deployed.length,
        failed: failed.length,
        waiting: questions.length + waitingJobs.length,
        changed: changed.length,
        suspicious: suspicious.length,
    };
    counts.total = counts.merged + counts.failed + counts.waiting + counts.changed + counts.suspicious;
    return { since: from, now, merged, deployed, failed, questions, waitingJobs, changed, suspicious, counts };
}

/** Родитель распределённой проверки ждёт дочерние прогоны и не занимает место. */
export function testRuns(jobs, tasks = {}) {
    return jobs.filter(j => j.task !== "parts-plan" &&
        (tasks[j.task]?.group === "Тесты" || ["selftest", "selftest-all", "accept-shard"].includes(j.task)));
}

export function jobCounts(jobs = []) {
    const active = jobs.filter(j => j.status === "running");

    const wait = jobs.filter(j => ["queued", "waiting"].includes(j.status)).length;
    return { act: active.filter(j => !j.splitParent).length, wait };
}

// У двухэтапного ревью одна задача. Её исходная подпись содержит модель финального этапа.
export function reviewPhase(j) {
    // У завершённой задачи сервер уже учёл голоса, скрытые в коротком ответе /api/state.
    if (j.task !== "review" || !j.requiresFlash || j.reviewStatus) return j;
    if (j.status === "queued" || j.status === "waiting") return {...j, label:"Ревью"};
    const astra = j.reviewInvoked || j.reviewReservation;
    if (j.status !== "running" && j.review?.verdict && !j.flashOnly && !astra) return j;
    const phase = astra ? "Astra" : ["green","disputed"].includes(j.flashGate?.status) ? "подготовка Astra" :
        j.flashResumedFrom ? "сверка ответа Flash" : j.flashReservation || j.flashGate ? "Flash" : "подготовка";
    return {...j, label:"Ревью · " + phase};
}

// Разбор голосов может уточнить итог того же запуска, не меняя его номер и время завершения.
export function historySignature(epic,agent,done,count) {
    const review = done.findLast(j=>j.task==="review");
    return [epic,agent?.lastAt,agent?.busy,done.length,done.at(-1)?.id,done.at(-1)?.endedAt,count,
        review?.id,review?.label,review?.reviewStatus,review?.review?.verdict].join("|");
}

// В карточках итогов остались исходные подписи. Если история неполная, не угадываем запуск по позиции.
export function resultJobs(card, jobs = []) {
    const rows = card.jobs || [];
    if (!rows.length || rows.length !== card.jobIds?.length) return rows;
    const byId = new Map(jobs.filter(j => j.task === "review").map(j => [j.id,j.label]));
    return rows.map((row,i) => {
        const label = byId.get(card.jobIds[i]);
        return label ? {...row,label} : row;
    });
}

/** Сервер присылает общие запуски. Карточки выбранного эпика получают отдельный список. */
export function workload(jobs = [], tasks = {}, epic) {
    jobs = jobs.map(reviewPhase);
    const mine = j => !epic || !j.epic || j.epic === epic;
    const active = jobs.filter(j => j.status === "running" ? !j.splitParent : ["queued","waiting"].includes(j.status));
    const tests = testRuns(jobs,tasks);
    return {
        allJobs: jobs, jobs: jobs.filter(mine), active, tests,
        runners: jobCounts(jobs), testCount: jobCounts(tests), other: jobCounts(active.filter(j => !mine(j))),
    };
}

export function queueHeader({runners, testCount, active}) {
    const {act, wait} = runners;
    const reasons = active.filter(j => j.status !== "running" && j.waitReason).map(j => j.waitReason);
    const title = [
        "Все эпики и машины. Учитываются тесты, гарды, сборки и остальные запуски.",
        `Из них тестовых прогонов в работе ${testCount.act}, в очереди ${testCount.wait}.`,
        ...new Set(reasons),
    ].join("\n");
    return {act, wait, title};
}

/** Что уже в полёте: безопасное состояние не убивает это, а только останавливает новое. */
export function inFlight(S = {}) {
    const jobs = S.allJobs || S.jobs || [];
    const running = jobs.filter((j) => j.status === "running" && !j.splitParent);
    const waiting = jobs.filter((j) => j.status === "queued" || j.status === "waiting");
    const agents = Object.values(S.agents || {}).filter((a) => a && (a.busy || a.pending));
    const parts = [];
    const { act, wait } = jobCounts(jobs);
    if (act) parts.push(act + " прогон(а)");
    if (agents.length) parts.push(agents.length + " агент(а)");
    if (wait) parts.push(wait + " в очереди");
    return { running, waiting, agents, drain: !!S.drain, text: parts.length ? parts.join(" · ") : "ничего не идёт" };
}


/** Решения владельца и вердикты первой страницы. Черновой/устаревший вердикт явно отличается от актуального. */
export function operatorInbox(items, trees) {
    const decisions = items.filter((x) => x.group === "Вопросы" || x.k === "bad" || x.k === "go");
    const verdicts = (trees || []).filter((t) => t.kind === "slot" && t.exists && t.review?.verdict).map((t) => ({
        title: t.title || t.tag,
        verdict: t.review.verdict,
        current: !!t.review.fresh,
        at: t.review.reportedAt || t.last?.ct || 0,
    })).sort((a, b) => b.at - a.at);
    return { decisions, verdicts };
}
