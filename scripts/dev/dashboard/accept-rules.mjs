// accept-rules.mjs — чистые правила приёмки (модуль `accept`). Без S, git, файлов и сети — всё приходит аргументами.
//
// Как устроена приёмка. Волна влита в staging и выкачена на стенд → агент её слота пишет чек-лист в строгом формате:
//   ```checklist
//   - i1 | где (адрес экрана или место) | что сделать | что должно получиться | авто
//   - i2 | … | … | … | руками
//   ```
// «авто» — пункт проверяет тест приёмки, в имени которого стоит метка [i1]; «руками» — человек. Прогон приёмки — команда
// проекта (accept.run); из её вывода строки с метками [iN] ложатся на пункты как «авто ✓/✗». Вердикт ставит человек.
// Запись приёмки одна на волну и переживает повторные вливы: новый влив с кодом продукта снимает вердикт «на разбор»,
// влив только тестов и документов приёмку не трогает.
import { PRESETS } from "./parsers.mjs";
import { normWave } from "./train-rules.mjs";
import { prompt } from "../prompts.mjs";

// Правила подтягивания staging раньше жили в этом файле; ядро ещё зовёт их отсюда.

/** id пункта: i0…i999, подпункт — буква («i1b»). */
export const ITEM_ID_RE = /^i\d{1,3}[a-z]?$/;
/** Метка пункта в имени теста. */
export const ITEM_TAG_RE = /\[(i\d{1,3}[a-z]?)\]/i;

// ───────────────────────────── чек-лист ─────────────────────────────

export const CHECKLIST_FORMAT = "```checklist\n- i1 | где (адрес экрана или место) | что сделать | что должно получиться | авто\n- i2 | … | … | … | руками\n```";

/**
 * Ручной пункт, который трогает деньги, почту или платёж на стенде: его объявляют «руками владельца» ДО старта волны
 * или заменяют спекой-фикстурой. Иначе владельца спрашивают по ходу приёмки (03.12: i1/i3/i7, 2 ч и 4 вопроса).
 */
export const OWNER_ACTION_RE = /(деньг|денеж|оплат|плат[её]ж|пополн|вывод средств|перевод|баланс|почт|письм|e-?mail|sms|смс|инбокс|inbox)/i;
export const itemOwner = (x) => !!x && x.how === "manual" && OWNER_ACTION_RE.test([x.where, x.todo, x.expect].join(" "));

/** Срок, к которому волна без спеки приёмки должна её дописать (по умолчанию сутки). */
export const ACCEPT_SPEC_DUE_MS = 24 * 3600e3;
export const acceptSpecDue = (now = Date.now(), ms = ACCEPT_SPEC_DUE_MS) => now + ms;

/**
 * Разобрать ответ агента. Берётся только блок ```checklist```; пункт — строка «- iN | где | что сделать | что должно
 * получиться | авто|руками». → { items, errors }: items — годные пункты, errors — строки, которые не разобрались.
 */
export function parseChecklist(text) {
    const m = /```checklist[^\n]*\n([\s\S]*?)```/i.exec(String(text || ""));
    if (!m)
        return { items: [], errors: ["нет блока ```checklist```"] };
    const items = [], errors = [], seen = new Set();
    for (const raw of m[1].split(/\r?\n/)) {
        const l = raw.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim();
        if (!l || l.startsWith("#"))
            continue;
        const f = l.split("|").map((x) => x.trim());
        const id = (f[0] || "").toLowerCase();
        if (!ITEM_ID_RE.test(id)) {
            errors.push("строка без id пункта (iN): " + l.slice(0, 120));
            continue;
        }
        if (f.length < 5) {
            errors.push(id + ": нужно пять полей через « | » — id, где, что сделать, что должно получиться, авто или руками");
            continue;
        }
        const howRaw = f[f.length - 1], how = /^(авто|auto)$/i.test(howRaw) ? "auto" : /^(руками|manual)$/i.test(howRaw) ? "manual" : "";
        if (!how) {
            errors.push(id + ": последнее поле — «авто» или «руками», а не «" + howRaw.slice(0, 40) + "»");
            continue;
        }
        if (seen.has(id)) {
            errors.push(id + ": такой пункт уже есть");
            continue;
        }
        seen.add(id);
        const item = { id, where: f[1], todo: f[2], expect: f.slice(3, -1).join(" | "), how, state: "todo", comment: "" };
        if (itemOwner(item))
            item.role = "owner";
        items.push(item);
    }
    if (!items.length && !errors.length)
        errors.push("в блоке checklist нет пунктов");
    return { items, errors };
}

const itemNorm = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Новый чек-лист той же волны не должен стирать ручные отметки владельца: пункт с тем же id и тем же текстом
 * («что сделать» и «что должно получиться») сохраняет ✓/✗/пропуск и комментарий. Авто-отметки не переносим —
 * их поставит прогон на новом коде. Раньше повторный чек-лист сбрасывал «руками» в «не прогнано» (петля приёмки).
 */
export function carryManualMarks(prev = [], next = []) {
    const by = new Map((prev || []).filter((x) => x && x.id).map((x) => [x.id, x]));
    return (next || []).map((x) => {
        const p = by.get(x.id);
        if (!p || p.visualJob || p.how !== "manual" || !["ok", "bad", "skip", "flaky"].includes(p.state))
            return x;
        if (itemNorm(p.todo) !== itemNorm(x.todo) || itemNorm(p.expect) !== itemNorm(x.expect))
            return x;
        return { ...x, state: p.state, ...(p.comment ? { comment: p.comment } : {}) };
    });
}

/** Шапка просьбы о чек-листе вагона поезда: агент поезда мог уйти к следующему вагону — назвать вагон и его влив. */
export function wagonAskHead(w) {
    if (!w || !w.wave)
        return "";
    const sha = ((w.merge || {}).sha || "").slice(0, 10);
    return (
        "Чек-лист — по вагону " +
        w.wave +
        (w.title ? " («" + String(w.title).replace(/^WV-\d+\s*/, "") + "»)" : "") +
        ". Он уже влит в staging" +
        (sha ? " коммитом " + sha : "") +
        " и выкачен на стенд. " +
        "Это не обязательно вагон, над которым ты работаешь сейчас: опирайся на план " +
        w.wave +
        " (.claude/plans/waves/" +
        w.wave +
        "-*.md) и изменения его влива" +
        (sha ? " (git show --stat " + sha + ")" : "") +
        ", а не на текущую задачу. " +
        "Первая строка ответа — ровно «" +
        w.wave +
        "», в блоке — только пункты этого вагона.\n\n"
    );
}

/** Ответ про вагон wave: первый номер волны в тексте — он. Без вагона (обычная волна) — всегда годится. → { ok, why } */
export function checklistForWave(txt, wave) {
    if (!wave)
        return { ok: true, why: "" };
    const first = normWave(String(txt || ""));
    if (!first)
        return { ok: false, why: "в ответе нет номера вагона " + wave + " — не видно, про какой вагон чек-лист" };
    if (first !== normWave(wave))
        return { ok: false, why: "ответ начинается с " + first + ", а спрашивали " + normWave(wave) + " — похоже, чек-лист другого вагона" };
    return { ok: true, why: "" };
}

/**
 * Просьба к агенту слота: чек-лист приёмки. w — волна ({ tag, wave, wagonOf, title, merge }); specs — файлы спек приёмки
 * этой волны (уже есть в staging); standUrl — адрес стенда; runnable — есть ли команда прогона приёмки.
 */
export function acceptAskText(w, { specs = [], standUrl = "", runnable = false, specGlob = "", specDueAt = 0 } = {}) {
    const missing = runnable && specGlob && !specs.length;
    const due = specDueAt ? " Срок — до " + new Date(specDueAt).toISOString().slice(0, 16).replace("T", " ") + " UTC." : "";
    const howTo = !runnable ? "Команды прогона приёмки у проекта нет, поэтому все пункты — «руками»."
        : missing ? "Спеки приёмки у этой волны НЕТ — это не «неприменимо». Первым делом допиши спеку приёмки под шаблон " +
            specGlob + " с номером волны в имени: пока спеки нет, автопрогон не идёт, а пункты остаются «не проверено»." + due +
            " Затем верни чек-лист: пункты, которые проверит спека, — «авто» с метками [iN]; остальные — «руками»."
        : specs.length ? "В staging есть спека приёмки этой волны: " + specs.join(", ") +
            ". Пункты, которые она проверяет, — с теми же id, что метки [iN] в именах её тестов, и «авто»; остальные — «руками»."
            : "Спеки приёмки у этой волны НЕТ. Пометь ВСЕ пункты «руками»: «авто» без теста — мёртвый пункт, " +
                "его не проверит ни прогон, ни скриншот, и он навсегда останется «не проверено». Если пункт правда " +
                "проверяется тестом — сначала нужна спека приёмки с меткой [iN], это отдельная задача.";
    const owner = "Ручные пункты про деньги, почту или платёж на стенде помечай «руками владельца» и по возможности " +
        "замени фикстурой: спрашивать владельца по ходу приёмки нельзя.";
    return (w.wagonOf ? wagonAskHead(w) : "") + prompt("accept-ask", { stand: standUrl ? " (" + standUrl + ")" : "", format: CHECKLIST_FORMAT, howTo: howTo + " " + owner });
}

/** Просьба дописать тесты приёмки по пунктам чек-листа. specGlob — где лежат спеки приёмки (конфиг accept.specGlob). */
export function acceptSpecAskText(w, items, { specGlob = "" } = {}) {
    const wave = normWave(w.wave || w.branch || w.key) || "WV-NNNN";
    const list = (items || []).map((x) => "- " + x.id + " | " + x.where + " | " + x.todo + " | " + x.expect + " | " + (x.how === "auto" ? "авто" : "руками")).join("\n");
    const lw = wave.toLowerCase();
    const where = specGlob ? ", путь под шаблон " + specGlob + " и с номером волны в имени (" + lw + ")" : ", с номером волны в имени (" + lw + ")";
    return prompt("accept-spec-ask", { wave, where, list });
}

/** Свободный чек-лист для станции «На стенде» (текстом, без строгого формата). */
export const STAND_ASK = "Составь чек-лист проверки этой волны на стенде. Только текст, ничего не запускай, не меняй файлы и не коммить.\n\n" +
    "Формат — нумерованный список, у каждого пункта два куска: «Сделать» и «Ожидаемо». Охвати:\n" +
    "1. Под какой ролью входить и откуда начинать (адрес экрана или место).\n" +
    "2. Основной сценарий волны шаг за шагом: что открыть, что нажать, что ввести — и что именно должно произойти.\n" +
    "3. Граничные случаи: пустое состояние, ошибка ввода, чужие данные, нет прав.\n" +
    "4. Соседние места, которые не должны сломаться из-за этой волны.\n" +
    "5. Как понять, что всё в порядке, и когда отказывать в приёмке.\n" +
    "6. Как откатить, если что-то не так.\n" +
    "Пиши конкретно для этой ветки: имена экранов, кнопок, полей, путей API — из твоего кода, без общих слов.";

// ───────────────────────────── запись приёмки волны ─────────────────────────────

/** sha из ключа записи «<слот>|<sha>». */
export const accSha = (k) => String(k).split("|")[1] || "";

/**
 * Ключ записи приёмки волны. shas — вливы ветки в staging, НОВЫЕ ПЕРВЫМИ (как git log). Запись одна на волну: уже
 * заведённая (её влив или учтённые ею вливы среди shas) — она; иначе — по самому раннему вливу.
 */
export function accBaseKey(acc, tree, shas) {
    if (!shas || !shas.length)
        return tree + "|";
    for (const [k, e] of Object.entries(acc || {}))
        if (k.startsWith(tree + "|") && e && (shas.includes(accSha(k)) || (e.merges || []).some((s) => shas.includes(s))))
            return k;
    return tree + "|" + shas[shas.length - 1];
}

/** Новая запись: вливы, бывшие до неё, уже учтены — иначе первый обход счёл бы их «новым кодом». */
export const accFresh = (tree, shas) => ({ key: tree, merges: [...(shas || [])] });

const marked = (e) => (e.items || []).filter((x) => x.state && x.state !== "todo");

/** Новый влив после записи. files — файлы продукта, которые он принёс. → снят ли вердикт или отметки. */
export function accApplyMerge(e, sha, files, now = Date.now()) {
    if (!files.length)
        return false;
    const failed = rerunItemIds(e.items);
    const auto = (e.items || []).filter(it => it.how === "auto");
    const deps = auto.map(it => ({ id: it.id, paths: /\[файлы ([^\]]+)\]/.exec(it.todo)?.[1].split(",").map(f => f.trim()) || [] }));
    const covered = deps.length && deps.every(d => d.paths.length) && files.every(f => deps.some(d => d.paths.includes(f)));
    const affected = covered ? deps.filter(d => d.paths.some(f => files.includes(f))).map(d => d.id) : [];
    if (affected.length && !e.fullPending) e.fixIds = [...new Set([...(e.fixIds || []), ...affected, ...failed])];
    else { e.fullPending = true; delete e.fixIds; }

    e.prod = true;
    // Новый код продукта — новый счёт красных подряд и новый срок спеки приёмки.
    e.redStreak = 0;
    delete e.redReason;
    delete e.streakTold;
    delete e.specDueAt;
    delete e.incomplete;
    const m = marked(e), prev = e.verdict || null;
    if (!prev && !m.length)
        return false;
    if (prev) {
        e.verdict = null;
        e.sentAt = null;
        e.sendNote = "";
    }
    delete e.autoClosed;
    for (const it of m)
        if (!it.before)
            it.before = sha;
    e.reopened = { sha, at: now, prev, files: files.slice(0, 6), n: files.length, marked: m.length };
    return true;
}

/**
 * Довести запись волны до последнего влива. pf(sha) — файлы продукта влива или undefined, пока git не ответил (тогда
 * обход ждёт: порядок вливов важен). Идемпотентна. → { key, changed }
 */
export function accAdvance(acc, tree, shas, pf, now = Date.now()) {
    const key = accBaseKey(acc, tree, shas), e = acc[key];
    if (!e || !shas || !shas.length)
        return { key, changed: false };
    let changed = false;
    if (!Array.isArray(e.merges)) {
        e.merges = [accSha(key)].filter(Boolean);
        changed = true;
    }
    for (const s of [...shas].reverse()) {
        if (e.merges.includes(s))
            continue;
        const files = pf(s);
        if (!Array.isArray(files))
            break;
        accApplyMerge(e, s, files, now);
        e.merges.push(s);
        changed = true;
    }
    return { key, changed };
}

/**
 * Волна на стенде? У вагона поезда — по его собственному вливу (`standWaves`: все вливы вагона до начала
 * последнего удачного выката), а не по станции «На стенде» дерева. Станция ставится по ПОСЛЕДНЕМУ вливу
 * дерева: после нового вагона она гаснет у всех, и уже выкаченные вагоны врали «не на стенде»
 * (приёмка их не перезапускала и показывала владельцу пустую станцию).
 */
export function accWaveOnStand(t = {}) {
    if (t.train || t.wagonOf)
        return (t.standWaves || []).includes(t.wave);
    return !!(t.stages || []).find((s) => s.id === "stand" && s.done);
}

/** Закрыть волну «принято» самой можно, только если НИ ОДИН её влив не трогал код продукта и вердикта не было. */
export function accAutoCloseDue(e, shas, pf, hasSpec = false) {
    if (hasSpec || e?.items?.length)
        return false;
    if (e && (e.verdict || e.prod || e.reopened || e.autoClosed))
        return false;
    if (!shas || !shas.length)
        return false;
    return shas.every((s) => {
        const f = pf(s);
        return Array.isArray(f) && !f.length;
    });
}
export const AUTO_CLOSE_TEXT = "волна не меняет код продукта ни одним вливом (только тесты, документы, служебное): её приёмка — зелёные проверки";

// Снимаем только автоматический зачёт без прогона, выданный старой версией.
export function reopenAcceptanceWithSpec(e, hasSpec) {
    if (!hasSpec || e?.verdict !== "accepted" || e.autoClosed !== AUTO_CLOSE_TEXT || e.lastRun || e.prod)
        return false;
    for (const key of ["verdict","autoClosed","sentAt","sendNote"]) delete e[key];
    return true;
}

/**
 * Волны, которые автоприёмка берёт сама после выката на стенд: волна на стенде, чек-лист и спека есть, вердикта нет,
 * и на этом выкате её ещё не прогоняли (autoRun.at раньше standAt). standAt — время последнего удачного выката.
 */
/**
 * Счётчики приёмки для полосы: волны (принято / не принято / ждут) и ручные пункты (отмечено / всего).
 * entryOf(волна) — запись приёмки из acceptance.json; нет записи — пустая.
 */
export function acceptanceCounts(waves = [], entryOf = () => ({})) {
    let wavesTotal = 0, wavesAccepted = 0, wavesRejected = 0, manualTotal = 0, manualDone = 0, manualOk = 0, manualBad = 0;
    for (const t of waves || []) {
        wavesTotal++;
        const e = entryOf(t) || {};
        if (e.verdict === "accepted") wavesAccepted++;
        else if (e.verdict === "rejected") wavesRejected++;
        for (const it of e.items || []) {
            if (it.how === "auto") continue;
            manualTotal++;
            if (it.state === "ok" || it.state === "bad") manualDone++;
            if (it.state === "ok") manualOk++;
            else if (it.state === "bad") manualBad++;
        }
    }
    return {
        wavesTotal, wavesAccepted, wavesRejected,
        wavesWaiting: Math.max(0, wavesTotal - wavesAccepted - wavesRejected),
        manualTotal, manualDone, manualOk, manualBad,
    };
}

export function autoAcceptKeys(waves, { standAt = 0 } = {}) {
    return (waves || [])
        .filter((w) => w && w.onStand && !w.verdict && (w.items || []).length && (w.specs || []).length)
        .filter((w) => {
            const afterStand = !!w.autoRun && Number(w.autoRun.at || 0) >= Number(standAt || 0);
            // Тот же merge-sha уже прогоняли: авто-повтор не ставим, чтобы не крутить петлю на одном коде.
            // Исключение — первый красный по окружению: один повтор без правки кода (BL-0021), дальше только руками.
            const sameSha = !!w.mergeSha && !!w.autoRun && w.autoRun.sha === w.mergeSha;
            const tr = w.triage || {};
            const envOnly = Number(tr.total || 0) > 0 && Number((tr.by || {}).env || 0) > 0 &&
                !Number((tr.by || {}).data || 0) && !Number((tr.by || {}).spec || 0) &&
                !Number((tr.by || {}).product || 0) && !Number((tr.by || {}).unknown || 0);
            const envRetry = sameSha && envOnly && Number(w.redStreak || 0) <= 1;
            if (afterStand)
                return envRetry;
            return !sameSha || envRetry;
        })
        .map((w) => w.key);
}

// ───────────────────────────── вывод прогона приёмки ─────────────────────────────

const FAIL_LEAD = /^\s*(?:\d+\s+)?(?:[✘✗×✕]|FAIL(?:ED)?\b|ERROR\b|--- FAIL\b|not ok\b)/i;
const SKIP_LEAD = /^\s*(?:\d+\s+)?(?:[-○↓]\s|SKIP(?:PED)?\b|--- SKIP\b)/i;
const OK_LEAD = /^\s*(?:\d+\s+)?(?:[✓✔√]|PASS(?:ED)?\b|ok\b|--- PASS\b)/i;
const FAIL_TAIL = /\s(?:FAILED|ERROR)\b/, SKIP_TAIL = /\s(?:SKIPPED|XFAIL)\b/, OK_TAIL = /\s(?:PASSED|XPASS)\b/;
// Строки подробностей упавшего теста в заготовках разбора (jest «● …», vitest «FAIL файл > тест»): они тоже «✗».
const FAIL_DETAIL = Object.values(PRESETS).filter(Boolean).flatMap((p) => p.names || []);
// Худший итог пункта из нескольких проектов (стол, телефон): красный > пропущен (= «не проверено»: пропуск — не зелёный) >
// зелёный со второй попытки > зелёный. Раньше flaky стоял выше skip, и пропуск прятался за «✓²».
const RANK = { bad: 3, skip: 2, flaky: 1, ok: 0 };

/** Итог одной строки вывода с меткой [iN]: "ok" | "bad" | "skip" | "" (строка без итога). */
export function lineStatus(line) {
    const l = String(line || "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
    const tag = ITEM_TAG_RE.exec(l);
    if (!tag)
        return "";
    const lead = l.slice(0, tag.index), tail = l.slice(tag.index + tag[0].length);
    if (FAIL_LEAD.test(lead) || FAIL_TAIL.test(tail))
        return "bad";
    if (SKIP_LEAD.test(lead) || SKIP_TAIL.test(tail))
        return "skip";
    if (OK_LEAD.test(lead) || OK_TAIL.test(tail))
        return "ok";
    if (FAIL_DETAIL.some((re) => re.test(l)))
        return "bad";
    return "";
}

/**
 * Разобрать вывод команды приёмки. waves — волны прогона (WV-NNNN). Волна строки — номер волны в ней (имя файла спеки),
 * а если волна в прогоне одна — она. → [{ wave, id, st, title }]: по одной записи на пункт, итог — худший из строк;
 * «✗», а потом «✓» в строке повтора (retry) — "flaky".
 */
export function parseAcceptOutput(text, waves = []) {
    const norm = waves.map(normWave).filter(Boolean), byKey = new Map();
    for (const raw of String(text || "").split(/\r?\n/)) {
        const st = lineStatus(raw);
        if (!st)
            continue;
        const l = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
        const id = ITEM_TAG_RE.exec(l)[1].toLowerCase(), inLine = normWave(l);
        const wave = inLine && (!norm.length || norm.includes(inLine)) ? inLine : norm.length === 1 ? norm[0] : inLine || "";
        const title = l.slice(l.search(ITEM_TAG_RE)).replace(/\s+\(\d[\d.]*\s*m?s\)\s*$/, "").slice(0, 200);
        const k = wave + "|" + id, cur = byKey.get(k);
        if (!cur) {
            byKey.set(k, { wave, id, st, title });
            continue;
        }
        if (cur.st === "bad" && st === "ok" && /retry/i.test(l))
            cur.st = "flaky";
        else if (RANK[st] > RANK[cur.st])
            Object.assign(cur, { st, title });
    }
    // Подробности Playwright идут отдельным блоком. Храним только признак ошибки, без содержимого ответа.
    let failed = null;
    for (const raw of String(text || "").split(/\r?\n/)) {
        const line = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
        if (/^\d+\) /.test(line)) {
            const id = ITEM_TAG_RE.exec(line)?.[1]?.toLowerCase();
            failed = byKey.get((normWave(line) || (norm.length === 1 ? norm[0] : "")) + "|" + id);
        } else if (failed?.st === "bad" && /^Received:\s*(400|429|500|502|503|504)$/.test(line)) {
            failed.err = line;
            failed = null;
        } else if (failed?.st === "bad" && /^(?:Error:|Test timeout|TimeoutError:)/.test(line)) {
            const reason = /\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|ERR_CONNECTION_RESET|Test timeout|strict mode violation|Cannot find module|locator|AssertionError)\b/i.exec(line)
                || /\b(?:Internal Server Error|Bad Gateway|Service Unavailable|ECONNREFUSED|TypeError|ReferenceError|seed|persona|TableNotFoundException|toBe|toEqual)\b/i.exec(line);
            if (reason) { failed.err = reason[0]; failed = null; }
        }
    }
    return [...byKey.values()];
}

/** Метки для перепрогона только этих пунктов: «\[i1\]|\[i3\]» (для --grep / -t / -k команды приёмки). */
export const itemsGrep = (ids) => [...new Set(ids)].map((id) => "\\[" + id + "\\]").join("|");

/**
 * Пункты для перепрогона «только красные»: красные, а при них — и пропущенные. В serial-спеке упавший пункт
 * пропускает следующие, и перепрогон одного красного оставлял их «не проверено» (WV-1149, 25.11).
 */
export function rerunItemIds(items = []) {
    const auto = (items || []).filter((x) => x && x.how === "auto" && x.auto);
    const bad = auto.filter((x) => x.auto.st === "bad" || x.auto.st === "fail").map((x) => x.id);
    const skip = bad.length ? auto.filter((x) => x.auto.st === "skip").map((x) => x.id) : [];
    return [...new Set([...bad, ...skip])];
}

/** Итог прогона: пропущенные авто-пункты — «не проверено», а не тихий ok. */
export function runIncomplete({ skip = 0 } = {}) {
    return skip > 0 ? { incomplete: true, why: "пропущено " + skip + " — не проверено" } : { incomplete: false, why: "" };
}

/**
 * Чужое красное staging: записи staging-red, чей прогон принадлежит другому эпику. Пока оно есть, приёмку не
 * запускаем — сначала атрибуция по базе влива и реверт/фикс-вагон в чужом эпике (04.12, WV-1259).
 * epicOfJob(jobId) → id эпика источника или "" (не удалось атрибутировать).
 */
export function foreignStagingRed(red = {}, { epic = "", epicOfJob = () => "" } = {}) {
    const foreign = [];
    for (const spec of Object.keys(red || {})) {
        const src = String(epicOfJob((red[spec] || {}).jobId) || "");
        if (!src || !epic || src !== epic)
            foreign.push(spec);
    }
    return foreign;
}

/**
 * Результаты прогона → на пункты записи. results — [{ id, st, title }] этой волны; job — id прогона; only — id пунктов,
 * которые гонялись (остальным прежний итог оставить). Пункт без метки в чек-листе — в e.autoStray.
 */
export function applyResults(e, results, { job, at = Date.now(), sha = "", only = null } = {}) {
    const items = e.items || [];
    if (only)
        for (const it of items) {
            if (only.includes(it.id))
                delete it.auto;
        }
    else {
        for (const it of items)
            delete it.auto;
        e.autoStray = [];
    }
    e.autoStray ||= [];
    const sum = { ok: 0, bad: 0, skip: 0, stray: 0 };
    for (const r of results) {
        const a = { st: r.st, job, at, title: r.title, err: r.err || "" };
        const it = items.find((x) => x.id === r.id);
        if (it) {
            if (!it.auto || RANK[a.st] > RANK[it.auto.st] || it.auto.job !== job)
                it.auto = a;
        }
        else {
            sum.stray++;
            e.autoStray = e.autoStray.filter((x) => x.title !== a.title).concat(a);
        }
        if (r.st === "ok" || r.st === "flaky")
            sum.ok++;
        else if (r.st === "skip")
            sum.skip++;
        else
            sum.bad++;
    }
    e.autoRun = { job, at, ...(sha ? { sha } : {}) };
    return sum;
}

/** Результаты, пришедшие раньше чек-листа (лежат «без пункта»), — на пункты по метке [iN]. */
export function accRestray(e) {
    if (!(e.autoStray || []).length || !(e.items || []).length)
        return false;
    const left = [];
    let n = 0;
    for (const a of e.autoStray) {
        const id = ((ITEM_TAG_RE.exec(a.title || "") || [])[1] || "").toLowerCase(), it = id && e.items.find((x) => x.id === id);
        if (!it) {
            left.push(a);
            continue;
        }
        if (!it.auto || (it.auto.job !== a.job ? (a.at || 0) >= (it.auto.at || 0) : RANK[a.st] > RANK[it.auto.st]))
            it.auto = a;
        n++;
    }
    e.autoStray = left;
    return n > 0;
}

/** Файлы спек приёмки волны: из файлов под accept.specGlob — те, в пути которых есть номер волны (wv-0001, wv0001). */
export function specsForWave(files, wave) {
    const w = normWave(wave);
    if (!w)
        return [];
    return (files || []).filter((f) => normWave(String(f).replace(/\\/g, "/")) === w);
}

// ───────────────────────────── итоги агентам ─────────────────────────────

const itemLine = (x) => "- [" + x.id + "] " + x.where + " — " + x.todo + " → ожидалось: " + x.expect + (x.comment ? "\n  Человек: " + x.comment : "");

/** Письмо агенту волны с вердиктом. w — { tag, merge: { sha } }, e — запись приёмки. */
export function verdictText(w, e) {
    const bad = (e.items || []).filter((x) => x.state === "bad"), notes = (e.items || []).filter((x) => x.comment && x.state !== "bad");
    const sha = ((w.merge || {}).sha || "").slice(0, 10);
    if (e.verdict === "accepted")
        return (
            "Приёмка: ПРИНЯТО (" +
            w.tag +
            (sha ? ", влив " + sha : "") +
            ")." +
            (e.comment ? "\nКомментарий: " + e.comment : "") +
            (notes.length ? "\nЗаметки по пунктам (не блокируют):\n" + notes.map(itemLine).join("\n") : "") +
            "\nНичего не делай, если не просят: волна ждёт выката в прод."
        );
    return (
        "Приёмка: НЕ ПРИНЯТО (" +
        w.tag +
        (sha ? ", влив " + sha : "") +
        ")." +
        (e.comment ? "\nКомментарий: " + e.comment : "") +
        (bad.length ? "\nНе прошли:\n" + bad.map(itemLine).join("\n") : "") +
        (notes.length ? "\nЕщё заметки:\n" + notes.map(itemLine).join("\n") : "") +
        "\nПочини в своей ветке. Дальше как обычно: проверки, коммит, влив в staging по слову владельца, выкат на стенд — и новая приёмка только этой волны. Доложи оркестратору, что берёшь и как."
    );
}

/** Сводка оркестратору эпика. accepted, rejected — [{ tag, title, comment }]. */
export function summaryText(accepted, rejected) {
    return "Приёмка — итоги человека (передано диспетчерской):\n" +
        (accepted.length ? "Принято: " + accepted.map((w) => w.tag + (w.title ? " " + w.title : "")).join("; ") + "\n" : "") +
        (rejected.length ? "НЕ принято, ушло на доделку агентам: " + rejected.map((w) => w.tag + " — " + (w.comment || "см. пункты")).join("; ") + "\n" : "") +
        "Слоты получили свои пункты. Веди дальше: доделки, повторный выкат на стенд, выкат в прод — когда приняты все волны.";
}

// ───────────────────────────── напоминания «ПОСЛЕ ВЫКАТА» ─────────────────────────────
// Агент пишет строку «ПОСЛЕ ВЫКАТА: что сделать :: команда» — она становится карточкой, которая висит, пока не сделано.
// С кнопки запускается задача проекта без ввода (id из tasks конфига) или команда на стенде (release.stand.exec).
// «ПОСЛЕ ВЫКАТА И НА ПРОДЕ: …» — шаг нужен и на проде: выполненный на стенде, он переезжает в шаги выката прода.
// Третье поле «:: проверка: <команда>» — проба «уже сделано?» (код 0 — сделано): один раз после выката стенда и по кнопке.

export const REM_LINE = /^[\s>*_-]*ПОСЛЕ\s+ВЫКАТА(?:\s+СТЕНДА)?(\s+И\s+(?:НА\s+)?ПРОД[АЕ]?)?\s*:\s*(.+)$/gim;
const NOTHING_TO_DO = /^\s*(нет|ничего|не\s+нужн|не\s+требу|без\s)|\bне\s+нужн|\bне\s+требуется|обычн\w+\s+выкат\w*\s+(хватит|достаточно)/i;
const CHECK_PART = /^(?:проверка|проба|check)\s*:?\s*(.+)$/i;
const unquote = (x) => String(x || "").replace(/^`+|`+$/g, "").trim();

/**
 * Строки «ПОСЛЕ ВЫКАТА» из текста агента → [{ what, cmd, prod?, check? }]. «Делать нечего» без команды напоминанием
 * не становится. prod — явная пометка «И НА ПРОДЕ» в начале строки; check — третье поле «проверка: <команда>».
 */
export function reminderLines(text) {
    const out = [];
    for (const m of String(text || "").matchAll(REM_LINE)) {
        const [what, cmdRaw, ...rest] = m[2].split(/\s*::\s*/), cmd = unquote(cmdRaw);
        if (!what || what.trim().length < 4)
            continue;
        if (!cmd && NOTHING_TO_DO.test(what))
            continue;
        const chk = rest.map((x) => CHECK_PART.exec(x.trim())).find(Boolean);
        out.push({ what: what.trim().slice(0, 500), cmd: cmd.slice(0, 300), ...(m[1] ? { prod: true } : {}), ...(chk ? { check: unquote(chk[1]).slice(0, 300) } : {}) });
    }
    return out;
}

/**
 * Текст напоминания говорит, что шаг нужен и на проде (запасной путь, когда явной пометки нет): «на проде», «и проде»,
 * «после выката прода», «прода и стенда». Регулярку можно заменить конфигом (release.reminders.prodRe).
 */
export const PROD_TEXT_RE = "(?<![а-яё])(?:на|в|и)\\s+проде(?![а-яё])|(?<![а-яё])выкат[а-яё]*\\s+(?:в\\s+)?прода?(?![а-яё])|(?<![а-яё])прода\\s+и\\s+стенда(?![а-яё])";
/** Нужен ли шаг и на проде: явное поле (true/false) главнее текста. */
export function remWantsProd(text, explicit, re = PROD_TEXT_RE) {
    if (explicit === true || explicit === false)
        return explicit;
    try {
        return new RegExp(re, "i").test(String(text || ""));
    }
    catch {
        return false;
    }
}

// ── одна команда — одна карточка ──
const SEP = new Set(["&&", "||", ";", "|"]);
/** Слова оболочки: пробелы вне кавычек делят, «&&», «||», «;», «|» вне кавычек — отдельные слова. Кавычки остаются. */
export function shWords(cmd) {
    const out = [], s = String(cmd || "");
    let cur = "", q = "";
    const flush = () => { if (cur) out.push(cur); cur = ""; };
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (q) {
            cur += c;
            if (c === q)
                q = "";
            continue;
        }
        if (c === "'" || c === '"') {
            q = c;
            cur += c;
        }
        else if (/\s/.test(c))
            flush();
        else if ((c === "&" || c === "|") && s[i + 1] === c) {
            flush();
            out.push(c + c);
            i++;
        }
        else if (c === ";" || c === "|") {
            flush();
            out.push(c);
        }
        else
            cur += c;
    }
    flush();
    return out;
}
const ENV_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Команда → куски между «&&», «;», «||», «|» (каждый — слова, присваивания окружения в начале отсортированы) и разделители. */
function cmdSegs(cmd) {
    const segs = [[]], seps = [];
    for (const w of shWords(cmd)) {
        if (SEP.has(w)) {
            seps.push(w);
            segs.push([]);
        }
        else
            segs[segs.length - 1].push(w);
    }
    return { segs: segs.map((ws) => {
        let i = 0;
        while (i < ws.length && ENV_WORD.test(ws[i]))
            i++;
        return [...ws.slice(0, i).sort(), ...ws.slice(i)].join(" ");
    }), seps };
}
const trimDir = (d) => String(d || "").trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "");

/**
 * Ключ сравнения команд напоминаний: лишние пробелы и обратные кавычки не в счёт, присваивания окружения в начале каждого
 * куска — в одном порядке; ведущие «cd <папка стенда>» и префикс окружения стенда (release.stand.exec dir, env) снимаются —
 * та же команда, выполненная через ssh целиком, совпадает с командой карточки. Пустая команда — "".
 */
export function remCmdKey(cmd, exec = null) {
    const c = unquote(cmd);
    if (!c)
        return "";
    let { segs, seps } = cmdSegs(c);
    const dir = trimDir(exec && exec.dir), env = exec && exec.env ? cmdSegs(exec.env).segs.filter(Boolean) : [];
    const drop = (n) => { segs = segs.slice(n); seps = seps.slice(n); };
    for (let changed = true; changed && segs.length > 1;) {
        changed = false;
        const m = /^cd\s+(\S+)$/.exec(segs[0]);
        if (m && (trimDir(m[1]) === "." || (dir && trimDir(m[1]) === dir)) && seps[0] === "&&") {
            drop(1);
            changed = true;
        }
        else if (env.length && segs.length > env.length && env.every((e, i) => segs[i] === e)) {
            drop(env.length);
            changed = true;
        }
    }
    return segs.map((x, i) => x + (i < seps.length ? " " + seps[i] : "")).join(" ").trim();
}

/** Команда карточки (задача проекта или команда стенда). */
export const remCmdOf = (r) => (r && (r.cmd || r.cmdRaw)) || "";
/** Этап карточки: "stand" — ждёт выката стенда, "prod" — выполнена на стенде, ждёт прода. */
export const remStage = (r) => (r && r.stage) || "stand";
/** Источники карточки: первый — кто завёл, дальше — кто прислал ту же команду. */
export const remSources = (r) => [...new Set([r.from, ...(r.froms || [])].filter(Boolean))];
const waiting = (r) => r && r.status === "wait";

/**
 * Новая карточка с командой, как у ждущей карточки стенда, не заводится: источник, пометка прода и проба добавляются в
 * существующую. → существующая карточка (изменённая) или null — заводить новую.
 */
export function remMerge(list, rec, exec = null) {
    const key = remCmdKey(remCmdOf(rec), exec);
    if (!key)
        return null;
    const r = (list || []).find((x) => waiting(x) && remStage(x) === "stand" && remCmdKey(remCmdOf(x), exec) === key);
    if (!r)
        return null;
    if (rec.from && !remSources(r).includes(rec.from))
        r.froms = [...(r.froms || []), rec.from];
    if (rec.prod && !r.prod)
        r.prod = true;
    if (rec.check && !r.check)
        r.check = rec.check;
    return r;
}

/**
 * Повтор уже закрытого: агенты повторяют строку «ПОСЛЕ ВЫКАТА» в следующих докладах. Карточка с той же командой, закрытая
 * (сделана или убрана) позже since — последнего выката стенда, — значит, на стенде с тех пор ничего нового: повтор не
 * заводит карточку снова. После нового выката та же строка — новая карточка. → закрытая карточка или null.
 */
export function remRepeatOf(list, cmd, since, exec = null) {
    const key = remCmdKey(cmd, exec);
    if (!key)
        return null;
    return (list || []).find((r) => {
        const at = r.status === "done" ? r.doneAt : r.status === "dismissed" ? r.dismissedAt : 0;
        return at && at > since && remCmdKey(remCmdOf(r), exec) === key;
    }) || null;
}

/**
 * Карточка выполнена там-то (where: "stand" | "prod"). На стенде: шаг, нужный и проду, переезжает в шаги прода (stage
 * "prod"), если на проде его ещё не сделали; иначе — закрыт. На проде: карточка этапа прода — закрыта; ещё не сделанная
 * на стенде, но нужная проду, — запоминает, что прод сделан. prodOn — у проекта есть прод (иначе пометка прода не в счёт).
 * → "done" | "moved" | "" (не изменилась).
 */
export function remClose(r, { where = "stand", at = Date.now(), by = "", how = "", prodOn = true } = {}) {
    if (!waiting(r))
        return "";
    const done = () => {
        Object.assign(r, { status: "done", doneAt: at, doneBy: by, doneHow: how });
        return "done";
    };
    if (where === "prod") {
        if (remStage(r) === "prod")
            return done();
        if (r.prod && prodOn && !r.prodDoneAt) {
            r.prodDoneAt = at;
            return "";
        }
        return "";
    }
    if (remStage(r) !== "stand")
        return "";
    if (r.prod && prodOn && !r.prodDoneAt) {
        Object.assign(r, { stage: "prod", standDoneAt: at, standBy: by, standHow: how });
        return "moved";
    }
    return done();
}

/**
 * Команда выполнена мимо карточки (или кнопкой одной из них): все ждущие карточки с той же командой на этом этапе
 * закрываются (remClose). → [{ id, result }] — только изменённые.
 */
export function remApplyRan(list, { cmd, where = "stand", at = Date.now(), by = "", how = "", exec = null, prodOn = true }) {
    const key = remCmdKey(cmd, exec), out = [];
    if (!key)
        return out;
    for (const r of list || []) {
        if (!waiting(r) || remCmdKey(remCmdOf(r), exec) !== key)
            continue;
        const before = r.prodDoneAt, res = remClose(r, { where, at, by, how, prodOn });
        if (res || r.prodDoneAt !== before)
            out.push({ id: r.id, result: res || "prod-noted" });
    }
    return out;
}

/** Какие команды напоминания запускаются с кнопки: id задач проекта без ввода. → RegExp (ничего — не совпадает ни с чем). */
export function remCmdRe(tasks) {
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const ids = Object.values(tasks || {}).filter((t) => !t.input).map((t) => esc(t.id));
    return ids.length ? new RegExp("^(?:" + ids.join("|") + ")$") : /(?!)/;
}

/**
 * Пункты, упавшие на пределе запросов стенда (429): строка с меткой [iN] задаёт текущий пункт, строка ошибки после неё
 * (до следующей метки) по регулярке re — помечает его. → [{ wave, id }] только из красных итогов results.
 */
export function rateLimitedItems(text, results = [], reSrc = "\\b429\\b|RATE_LIMIT|Too Many Requests", waves = []) {
    const re = new RegExp(reSrc), norm = waves.map(normWave).filter(Boolean), hit = new Set();
    let cur = null;
    for (const raw of String(text || "").split(/\r?\n/)) {
        const l = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
        const m = ITEM_TAG_RE.exec(l);
        if (m) {
            const w = normWave(l);
            cur = (w && (!norm.length || norm.includes(w)) ? w : norm.length === 1 ? norm[0] : w || "") + "|" + m[1].toLowerCase();
        }
        if (cur && re.test(l))
            hit.add(cur);
    }
    return results.filter((r) => r.st === "bad" && hit.has(r.wave + "|" + r.id)).map((r) => ({ wave: r.wave, id: r.id }));
}

/** Ответ стенда при пробе готовности: 5xx и обрыв — не готов (перезапускается после выката); прочее — готов. */
export const standReady = (status) => Number.isInteger(status) && status > 0 && status < 500;

/**
 * Как выполнить команду напоминания не вида «задача проекта» (cmdRaw) → { mode: "stand" | "deny" | "", why }. stand — на
 * машине стенда по release.stand.exec; deny — команда прод-уровня (exec.deny): только показать; "" — запуска не задано.
 */
export function remRawMode(cmd, exec) {
    const c = String(cmd || "").trim();
    if (!c)
        return { mode: "", why: "" };
    if (!exec)
        return { mode: "", why: "команда не задача проекта, а запуск на стенде не настроен (release.stand.exec)" };
    const bad = (exec.deny || []).find((d) => new RegExp(d, "i").test(c));
    if (bad)
        return { mode: "deny", why: "команда прод-уровня (" + bad + ") — только вручную, кнопка её не выполняет" };
    if (/[\r\n]/.test(c))
        return { mode: "deny", why: "многострочная команда — только вручную" };
    return { mode: "stand", why: "выполнится на стенде (" + exec.ssh + ":" + exec.dir + ")" };
}

const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
/** Команда ssh для запуска на стенде: [файл, аргументы]. В папке стенда, с префиксом окружения exec.env. */
export function standExecArgs(cmd, exec) {
    const body = "cd " + shq(exec.dir) + " && " + (exec.env ? exec.env.trim() + " " : "") + String(cmd).trim();
    return ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", exec.ssh, "bash -lc " + shq(body)]];
}


/**
 * Потолок «спросить чек-лист»: три прогона на одном отпечатке кода — четвёртый не ставим (BL-0056).
 * У вагона поезда задача идёт под ключом вагона (`accFor`), поэтому считать только по `tree` нельзя: 03.12 один
 * чек-лист спросили шесть раз за четыре минуты — потолок не видел задачи вагона.
 */
export function askCapReached(jobs, { tree, fp, limit = 3 } = {}) {
    const n = (jobs || []).filter((j) => j.task === "accept-ask" && (j.tree === tree || j.accFor === tree) && (!fp || j.fpStart === fp) && ["ok", "fail"].includes(j.status)).length;
    return { reached: n >= limit, n, limit };
}

/**
 * Стенд отстал от staging: после последнего успешного выката стенда был влив. Приёмка на таком стенде проверит
 * не тот код (03.12 автоприёмка пошла до перевыката и дала красные «не от кода»). → { stale, merges, at }.
 */
export function standStale(lastStandAt, mergeEnds = []) {
    const at = Number(lastStandAt) || 0;
    // Выката в истории нет — судить не о чем (стенд могли выкатить снаружи): не блокируем. Блокируем только
    // доказанный случай «был выкат, после него влили» — именно он дал красную автоприёмку не от кода.
    const after = (mergeEnds || []).filter((t) => (Number(t) || 0) > at);
    return { stale: !!at && after.length > 0, merges: at ? after.length : 0, at };
}

/** Автоприёмка: три красных подряд — стоп и причина слоту (BL-0096). */
export function acceptStreak({ consecutiveRed = 0, limit = 3, lastReason = "" } = {}) {
    if (consecutiveRed >= limit) return { stop: true, why: "приёмка остановлена после " + limit + " красных: " + (lastReason || "нет причины в отчёте") };
    return { stop: false, why: "" };
}

/**
 * Стенд перевыкатили, пока шла приёмка: job.standSha (на каком sha её ставили) не совпал с последним выкатом,
 * и выкат закончился уже после старта прогона. Такие результаты относятся к старому коду — их нельзя писать в пункты.
 */
export function standChangedDuring(job = {}, dep = null) {
    const a = String((job && job.standSha) || ""), b = String(dep?.treeSha || dep?.sha || "");
    return !!(a && b && a !== b && (Number(dep.endedAt) || 0) > (Number(job.startedAt) || 0));
}

// Только явный единственный блок конкретной волны. Черновики и примеры без номера не исполняются.
export function planBlock(text, kind, wave) {
    if (!/^WV-\d{4}$/.test(wave) || !["dispatcher-checks", "checklist", "dispatcher-wave"].includes(kind)) return "";
    const lines = String(text).replace(/\r\n/g, "\n").split("\n");
    const headers = lines.filter(l => l.startsWith("```" + kind));
    if (headers.length !== 1 || headers[0].trimEnd() !== "```" + kind + " " + wave) return "";
    const start = lines.indexOf(headers[0]) + 1;
    const end = lines.findIndex((l,i) => i >= start && l.startsWith("```"));
    if (end < 0 || lines[end].trimEnd() !== "```") return "";
    return lines.slice(start, end).join("\n").trim();
}

export function planChecks(text, wave, tasks, existing = []) {
    const body = planBlock(text, "dispatcher-checks", wave);
    if (!body) throw new Error("нет однозначного блока dispatcher-checks для " + wave);
    const out = [...existing];
    for (const raw of body.split("\n")) {
        const m = /^([\w.-]+)(?:=(.+))?$/.exec(raw.trim());
        const task = m?.[1], input = m?.[2]?.trim() || "";
        if (!task || !Object.hasOwn(tasks, task) || !!input !== !!tasks[task].input || /[\r\n\0]/.test(input) || input.length > 8000)
            throw new Error("проверьте задачу и фильтр в dispatcher-checks, строка " + raw.slice(0, 80));
        if (!out.some(p => p.task === task && (p.input || "") === input)) out.push(input ? {task, input} : {task});
    }
    return out;
}

// Из одного действия строим проверку текста и, при явном visualExpect, связанное задание для визуальной модели.
export function criteriaBody(text, wave) {
    const body = planBlock(text, "checklist", wave);
    if (!body) return "";
    const blocks = [...text.matchAll(/^```accept-playwright[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)];
    if (!blocks.length) return body;
    if (blocks.length !== 1) throw Error("Нужен один блок accept-playwright");
    const rows = JSON.parse(blocks[0][1]);
    const {items} = parseChecklist("```checklist\n" + body + "\n```");
    const extra = [];
    for (const r of rows) {
        if (r.visualExpect === undefined) continue;
        const c = items.find(x => x.id === r.id && x.how === "auto");
        if (!c || !ITEM_ID_RE.test(r.visual) || typeof r.visualExpect !== "string" ||
            !r.visualExpect.trim() || /[|\r\n`]/.test(r.visualExpect)) throw Error("Проверьте visualExpect для " + r.id);
        extra.push([r.visual, c.where, "[визуал " + c.id + "] " + c.todo.slice(0, 100), r.visualExpect, "руками"].join(" | "));
    }
    return [body, ...extra].join("\n");
}

// До написания спеки можно проверить структуру плана. Зачёт требует ещё и меток в самой спеке.
export function inspectChecklist(text, wave) {
    let body;
    try { body = criteriaBody(text, wave); } catch (e) { return { error: "accept-playwright — " + e.message }; }
    if (!body) return { error: "Нужен один непустой блок checklist " + wave };
    if (body.split("\n").some(l => l.trim() && (l.split("|").length !== 5 || /^\s*#/.test(l))))
        return { error: "В каждой строке checklist должно быть пять полей через |" };
    const raw = wave + "\n```checklist\n" + body + "\n```";
    const {items, errors} = parseChecklist(raw);
    if (errors.length) return { error: errors.join(", ") };
    const missing = items.find(i => !i.where || !i.todo || !i.expect);
    if (missing) return { error: missing.id + " — укажите место, действие и ожидаемый результат" };
    return { raw, items };
}

export function planChecklist(text, wave, specText = "") {
    const {raw, items} = inspectChecklist(text, wave);
    if (!items?.length || items.some(i => i.how === "auto" && !specText.includes("[" + i.id + "]"))) return "";
    return raw;
}
