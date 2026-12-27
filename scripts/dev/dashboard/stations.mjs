import { confirmedDispute } from "./flash-dispute.mjs";
import { saveRegression } from "./regression-checkpoint.mjs";
import { returnedProof } from "./review-return.mjs";
import { syncedReview } from "./synced-review.mjs";
import { scopeCheck } from "./audit-tree.mjs";
import { manualOrch } from "./settings.mjs";
import { changeRisk, riskLabel } from "./change-risk.mjs";
import { factory } from "../factory.mjs";
import { inspectWave, proofChecks, proofNeeds, reviewProof } from "./evidence.mjs";
import { specsForWave } from "./accept-rules.mjs";
import { feature, waveAudit } from "./reliability.mjs";
import { waveChecks } from "./wave-manifest.mjs";
import { regressionReuse } from "./regression-delta.mjs";
import { preparationRecovery, preflightBlock, belongsToWave, reviewScope, planReady } from "./review-scope.mjs";
import { reviewDocs, sameDocs } from "./review-docs.mjs";
// stations.mjs — станции волны: авто-отметки по git и истории прогонов, содержимое станции по клику, улики красного
// теста. Набор тестов и гардов — из PROJECT.stations; гард нужен только при правке продуктового кода (пути областей
// конфига).
//
// Станции волны по порядку — STATIONS: план → красный тест → код → сборка → гарды → тесты → регресс → ревью → коммит →
// staging → стенд → приёмка → прод → сайт. Станции модулей (ревью, выкат, приёмка) есть, только когда модуль включён.
//
// Кто зовёт: снимок (snapshot.mjs) на каждое дерево — withStages: вердикт проверок t.verdict и отметки t.stages; страница —
// stationInfo по клику на станцию; relay.mjs после хода агента — afterSlotTurn, строка «СВОДКА», «ПРИНЯТЬ РЕВЬЮ»;
// http.mjs и annot.mjs — ручные отметки; pipeline.mjs — конфликт, найденный при вливе (noteConflict).
// Файлы данных: stages.json — ручные отметки станций (S.manual), summaries.json — строка «СВОДКА» агента (S.summaries).
//
// Инварианты:
// - проверка засчитывается только «на нынешнем коде»: прогон, чей отпечаток кода (fingerprint.mjs codeFp) совпадает с
//   текущим; иначе вердикт «stale» и станция не пройдена. Исключения — сборка, если её входы не менялись, и ревью «ЗА»,
//   если после него менялись только тесты и документы;
// - ручная отметка сильнее авто-отметки: «отмечено» проходит станцию, «снято» снимает её даже при авто-отметке;
// - влитая ветка без нового кода впереди staging несёт проверки, пройденные до влива; доделка после влива — проверки заново;
// - у поезда ручные отметки — по вагону дерева (ветка одна на все вагоны), у слота — по ветке.
import { MAIN, PROJECT, fwd } from "../slots.mjs";
import fs from "node:fs";
import { readJson, saveJson, writeJsonSync } from "./store.mjs";
import path from "node:path";
import { S } from "./state.mjs";
import { kick, rebuildOne, snapNow } from "./snapshot.mjs";
import { jobList } from "./jobs.mjs";
import { acceptSpecFiles, accEntry, accKey, checklistOf, chkKey, wagonAccepted } from "./accept.mjs";
import { agents, waveOfAgent, push, deliver, ensureAgent } from "./agents.mjs";
import { markSlotDone } from "./slot-done.mjs";
import { brief } from "./epic-journal.mjs";
import { autoAnswer, singleDecision } from "./auto-owner.mjs";
import { branchChanges, workChanges } from "./changes.mjs";
import { ANSI, DATA, DRY, FINAL, logEvent, logPath, settings } from "./config.mjs";
import { syncAskOf, syncMarkOf } from "./epics.mjs";
import { branchOfMerge, wavesOfMerge } from "./train-rules.mjs";
import { ACC_SPEC_RE, DOC_RE, SPEC_RE, specOnlyOf, buildInput, DIST_TASKS, buildStampOf, codeFp, jobFresh, productFiles, setBuildStamp } from "./fingerprint.mjs";
import { firstCommitAt, git, stagingTreeSha, untrackedShim, withGitPriority } from "./git.mjs";
import { addCard, ibId, inboxCards, addOwnerQuestion, ownerAnswers, saveInbox, waitsForOwner } from "./inbox.mjs";
import { hasSafeDefault, ownerReuseText, recallAnswer } from "./inbox-rules.mjs";
import { late } from "./late.mjs";
import { staleRed, verdictJob } from "./loops.mjs";
import { depsOf } from "./pipeline.mjs";
import { prompt } from "../prompts.mjs";
import {
    BASE_TASKS,
    ENV_FAIL_RE,
    SUITE_FAM,
    changedBetween,
    curSnapOf,
    entrySuites,
    failingSpecs,
    inheritedRed,
    jobCovers,
    onlyStagingRed,
    regressForTree,
    specsPassedSince,
    stagingBase,
    stagingSpecSets,
    suiteLedger,
    suitesPublic,
    touchedFiles,
} from "./regress.mjs";
import { parseTaskLog } from "./parsers.mjs";
import { PRESETS, TREES, epicOfKey, isOrch, orchOfKey, trainWaveOf, treeByKey } from "./trees.mjs";
import { earlyState } from "./early-checks.mjs";
import { PROJECT_HOOKS, TASKS, buildHow, buildNeed } from "./tasks.mjs";
import { autoChain, frozenAfterCommit } from "./autochain.mjs";
import { applyTrain } from "./trains.mjs";
import { enabled } from "./modules.mjs";
import { planIsStub } from "./slot-rules.mjs";

// Поздняя привязка: relay.mjs сам импортирует этот модуль (afterSlotTurn), прямой импорт замкнул бы круг.
const { failureExcerpt, pruneDeadPresets, reqItemStatus, testReqsOf } = late("relay.mjs", ["failureExcerpt", "pruneDeadPresets", "reqItemStatus", "testReqsOf"]);

/** Гарды и тесты станций — из конфига проекта. */
const GUARDS = PROJECT.stations.guards;
const TEST_DEFAULT = PROJECT.stations.tests.filter((id) => TASKS[id] && !TASKS[id].input).map((task) => ({ task, input: "" }));
const label = (id) => (TASKS[id] || {}).label || id;
const STAND_URL = PROJECT.release.stand.url || PROJECT.accept.standUrl || "";

export const STATIONS = [
    { id: "plan", label: "План", how: "есть файл .claude/plans/waves/WV-NNNN*.md (в слоте или в staging)" },
    {
        id: "red",
        label: "Красный тест",
        how: "в ветке есть тесты и улики красного: тесты раньше кода в истории, или красный прогон был до зелёного",
    },
    { id: "impl", label: "Код", how: "в ветке есть коммиты или изменённые файлы" },
    ...PROJECT.stations.beforeBuild.map(id => ({ id, label: label(id), how: "проверка текущего кода перед сборкой" })),
    {
        id: "build",
        label: "Сборка",
        how: "сборка зелёная в дашборде; или не нужна — правка не касается областей со сборкой",
    },
    {
        id: "guards",
        label: "Гарды",
        how: "гарды проекта (stations.guards) зелёные на нынешнем коде; нужны, только если тронут продуктовый код",
    },
    { id: "tests", label: "Тесты", how: "все тесты волны из карточки зелёные в дашборде на нынешнем коде" },
    {
        id: "regress",
        label: "Регресс",
        how: "соседи по тронутым путям зелёные на нынешнем коде: спеки тронутых областей, где упомянуты изменённые файлы, или задача области целиком",
    },
    {
        id: "review",
        label: "Ревью",
        how:
            "независимый ревьюер (отдельная сессия, только чтение) сказал «ЗА» на нынешнем коде; «ВОПРОСЫ» — " +
            "замечания ушли агенту, после правок автопоезд ставит новое ревью; принять без него — кликом",
    },
    { id: "secrets", soft: true, label: "Секреты", how: "в правке нет файлов с ключами и токенами (.env, credentials, *.pem, id_rsa); отметка вручную, если файлы затронуты" },
    { id: "copy", soft: true, label: "Тексты", how: "тексты для читателя вычитаны: без запрещённых проектом слов, кодов джоб и TODO; станция включается, если правка трогает контент" },
    { id: "a11y", soft: true, label: "Доступность", how: "контраст, alt, порядок табуляции на собранных страницах; включается, если правка трогает экраны; проверяет визуальный приёмщик или человек" },
    { id: "perf", soft: true, label: "Перф", how: "бюджет страницы не вырос: размер бандла и LCP собранной страницы; включается, если правка трогает экраны или сборку" },
    { id: "migrations", soft: true, label: "Миграции", how: "миграции и данные: есть обратимость (down/rollback) и бэкап-план; включается, если правка трогает migrations/sql" },
    { id: "commit", label: "Коммит", how: "все изменения слота закоммичены: коммиты впереди staging и чистое дерево" },
    { id: "staging", label: "В staging", how: "в staging есть merge-коммит этой ветки" },
    { id: "stand", label: "На стенде", how: "после вливания стенд выкачен из дашборда" },
    {
        id: "accept",
        label: "Приёмка",
        how: "в панели «Приёмка» по этой волне вердикт «принято» (по коммиту влива: доделка вливается новым коммитом — и приёмка заново)",
    },
    { id: "rollback", soft: true, label: "Откат", how: "план отката известен до выката в прод: какой коммит откатывать и что делать с данными; спрашивается перед продом" },
    { id: "prod", label: "В проде", how: "merge-коммит ветки дошёл до main" },
    { id: "site", label: "На сайте", how: "только вручную: проверили результат на живом сайте" },
];


/** Секреты в добавленных строках диффа: ключи, токены, приватные ключи. Возвращает находки (пусто — чисто). */
export function scanSecrets(patch) {
    const added = String(patch || "").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
    const re = [
        /AKIA[0-9A-Z]{16}/, /sk-[A-Za-z0-9_-]{20,}/, /ghp_[A-Za-z0-9]{20,}/, /xox[baprs]-[A-Za-z0-9-]{10,}/,
        /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /(?:password|passwd|secret|token)\s*[:=]\s*["'][^"']{8,}["']/i,
    ];
    const hits = [];
    for (const line of added) for (const r of re) { const m = line.match(r); if (m) { hits.push(m[0].slice(0, 12) + "…"); break; } }
    return [...new Set(hits)].slice(0, 3);
}

/** Вычитка добавленных строк: запретные слова, коды джоб, TODO — то же, что проверяет спека приёмки. */
export function scanReadability(patch, terms = []) {
    const added = String(patch || "").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
    const bad = [];
    const rules = [

        [/\b(WEB|OWN|AGT)-\d+/i, "код джобы"],
        [/\b(TODO|FIXME)\b/, "TODO"],
    ];
    if (added.some((line) => terms.some((term) => line.toLowerCase().includes(term.toLowerCase())))) bad.push("запретное слово");
    for (const line of added) for (const [re, why] of rules) if (re.test(line)) { bad.push(why); }
    return [...new Set(bad)];
}

/** Миграции: в добавленных строках есть обратимость (down/rollback/обратим) — иначе находка. */
export function migrationRollback(patch) {
    const text = String(patch || "");
    const touched = /(^|\/)(migrations?|alembic|prisma\/migrations)\//im.test(text) || /\.sql\b/im.test(text) ||
        /\b(ALTER|CREATE|DROP)\s+TABLE\b/i.test(text);
    if (!touched) return { touched: false, ok: true };
    const ok = /(-|\+)\s*.*\b(down|rollback|revert|обратим)/i.test(text);
    return { touched: true, ok };
}

export const STAGES_FILE = path.join(DATA, "stages.json");

// ───────────────────────────── ручные отметки и сводки ─────────────────────────────

export function loadStationMarks() {
    S.manual = readJson(STAGES_FILE, {}) || {};
}

export function loadSummaries() {
    S.summaries = readJson(SUMMARY_FILE, {}) || {};
}

/** Ключ ручных отметок «ключ|ветка»; у поезда — с номером вагона дерева: ветка поезда одна, а отметки у каждого вагона свои. */
export const manualKeyOf = (k) => {
    const w = trainWaveOf(String(k).split("|")[0]);
    return w ? k + "#" + w : k;
};

/** Ручная отметка станции: true — пройдена, false — снята, null — вернуть авто; note — пояснение (видно в станции). */
export const codeBoundStage = (stage) => ["build", "tests", "guards", "regress"].includes(stage);

export function markStage(k0, stage, value, note, reviewStamp = "", codeStamp = "") {
    const k = manualKeyOf(k0);
    S.manual[k] = { ...(S.manual[k] || {}) };
    if (typeof note === "string")
        S.manual[k][stage + "_note"] = note.slice(0, 4000);
    if (value === null)
        delete S.manual[k][stage];
    else if (value === true || value === false)
        S.manual[k][stage] = value;
    if (codeBoundStage(stage) && value !== undefined) {
        if (value === true && codeStamp) S.manual[k][stage + "_fp"] = codeStamp;
        else delete S.manual[k][stage + "_fp"];
    }
    if (stage === "review" && value !== undefined) {
        if (value === true && reviewStamp) S.manual[k].review_stamp = reviewStamp;
        else delete S.manual[k].review_stamp;
    }
    writeJsonSync(STAGES_FILE, S.manual, 1);
}

export function setSummary(key, v) {
    S.summaries[key] = v;
    saveJson(SUMMARY_FILE, S.summaries);
}

/** Статус в заголовке доклада слота «(слот …): ГОТОВО|ЧАСТИЧНО|ЖДУ|СТОП|ВОПРОС». */
export const SLOT_STATUS_RE = /\(слот [^)\n]*\):\s*\**\s*(ГОТОВО|ЧАСТИЧНО|ЖДУ|СТОП|ВОПРОС)/;

/**
 * Раздел «Вопросы владельцу:» из ответа агента → текст пунктов или null. Раздел кончается пустой строкой, блоком кода или
 * следующим заголовком «Слово:». Пункты-«шум» (просьбы нажать кнопку, «решений нет», напоминания «когда …») выкидываются:
 * карточка в «Ждут вашего действия» должна требовать решения, а не действия, которое диспетчерская делает сама.
 */
export function ownerQuestions(text) {
    const ls = String(text || "").split(/\r?\n/), strip = (l) => l.replace(/^[\s>#*_]+|[\s*_]+$/g, "");
    const i = ls.findIndex((l) => /^вопрос(?:ы)?\s+владельцу[^:\n]{0,40}:/i.test(strip(l)));
    if (i < 0)
        return null;
    const out = [], first = strip(ls[i]).replace(/^[^:]*:\s*/, "");
    if (first)
        out.push(first);
    for (const l of ls.slice(i + 1)) {
        const s = l.trim();
        if (s.startsWith("```") || (/^[А-ЯЁA-Z][^:\n]{0,60}:$/.test(strip(l)) && !/^\d/.test(s)))
            break;
        if (!s) {
            if (out.length)
                break;
            continue;
        }
        out.push(s);
    }
    const items = [], cur = [];
    for (const l of out) {
        if (/^\s*\d+[.)]\s/.test(l) && cur.length) {
            items.push(cur.join("\n"));
            cur.length = 0;
        }
        cur.push(l);
    }
    if (cur.length)
        items.push(cur.join("\n"));
    const noise = (x) =>
        (/нажм(и|ите)|нажать|кнопк[ауеиой]/i.test(x) && !/\?/.test(x)) ||
        /^\s*(\d+[.)]\s*)?(решений нет|вопросов нет|нет вопросов|ничего не нужно)/i.test(x) ||
        /^\s*(\d+[.)]\s*)?когда\b[^?]*$/i.test(x);
    const q = items.filter((x) => !noise(x)).join("\n").trim();
    return q && !/^(нет|—|-)\.?$/i.test(q) ? q.slice(0, 2000) : null;
}

async function inspectDone(t, text) {
    const wave = waveOfAgent(t.key);
    if (!wave) return;
    const file = t.train ? wagonPlanFile(t,wave) : planFileOf({...t,wave});
    const plan = file ? fs.readFileSync(file,"utf8") : "";
    const patch = await git(t.path,["diff","-U0","--no-ext-diff","staging...HEAD"]);
    const work = await git(t.path,["diff","-U0","--no-ext-diff","HEAD"]);
    if (wave !== waveOfAgent(t.key)) return;
    const specs = PROJECT.accept?.specGlob ? specsForWave(acceptSpecFiles(t.path),wave) : [];
    const source = PROJECT.accept?.specGlob ? specs.map(f => {
        try { return fs.readFileSync(path.join(t.path,f),"utf8"); } catch { return ""; }
    }).join("\n") : null;
    const { warnings } = waveAudit(plan,wave,source,text,patch.out+"\n"+work.out);
    if (!patch.ok || !work.ok) warnings.push("Не удалось проверить весь diff");
    if (factory("proof")) {
        try {
            const base = await git(t.path,["merge-base","staging","HEAD"]);
            if (!base.ok) throw Error("Нет базы проверки");
            await inspectWave(DATA,{...t,wave},plan,base.out);
        } catch (e) { warnings.push(e.message); }
    }
    logEvent("agent.quality",{key:t.key,wave,warnings});
    const a = agents.get(t.key);
    if (a && warnings.length) push(a,{id:"quality-"+a.rev,t:"status",text:"Самопроверка ГОТОВО. "+warnings.join(". "),bad:true});
}

/**
 * После хода агента: доклад «ГОТОВО» — отметка «волна закончена» и толчок автопоезда; раздел «Вопросы владельцу» —
 * карточка (или автоответ в режиме «без владельца»).
 */
export function afterSlotTurn(key, text, sourceId = "") {
    const q = ownerQuestions(text);
    if (!isOrch(key)) {
        const hs = SLOT_STATUS_RE.exec(text);
        if (hs && hs[1] === "ГОТОВО") {
            const tt = treeByKey(key);
            if (tt?.path && feature("quality")) inspectDone(tt,text).catch(e => console.error("Самопроверка:",e.message));
            if (tt && tt.path)
                // Отпечаток кода на момент доклада: «волна закончена» верно только для этого кода (ворота заморозки сверяют его).
                // Толчок автопоезда — с паузой, чтобы снимок успел увидеть отметку.
                codeFp(tt.path, true).then((fp) => {
                    markSlotDone(key, fp);
                    if (!DRY)
                        setTimeout(() => autoChain(key, "доклад ГОТОВО").catch(() => { }), 5000);
                }).catch((e) => console.error("отметка ГОТОВО:", e.message));
        }
        if (!hs && !q)
            return;
    }
    else if (!q)
        return;
    // Тот же вопрос этого дерева уже висит без ответа: не заводим заново и не сбрасываем возраст (BL-0079).
    if (!q) return;
    const epic = epicOfKey(key) || "", wave = waveOfAgent(key) || "";
    if (!DRY) {
        const same = inboxCards().find(c => (c.epic || "") === epic && waitsForOwner(c, key) && c.text === q && (c.tree === key ? c.wave : c.waves?.[key]) === wave);
        if (same) {
            if (sourceId) same.sources = { ...same.sources, [key]: sourceId };
            same.lastAt = Date.now();
            same.repeats = (same.repeats || 0) + 1;
            logEvent("owner.question.repeat", { tree: key, n: same.repeats, safe: !!same.safe });
            return;
        }
    }
    // Новый отчёт не отменяет открытый вопрос. Память не переносит согласие между волнами и эпиками.
    const sid = agents.get(key)?.sessionId || null;
    const current = () => (epicOfKey(key) || "") === epic && (waveOfAgent(key) || "") === wave;
    const ask = () => {
        const safe = hasSafeDefault(q) && !singleDecision(q);
        addOwnerQuestion({ id: ibId(), kind: "ownerq", tree: key, epic, wave, sources: { [key]: sourceId }, text: q, at: Date.now(), safe, sid });
        logEvent("owner.question", { tree: key, safe, n: (q.match(/^\s*\d+[.)]\s/gm) || []).length || 1, chars: q.length, brief: brief(q) });
    };
    const respond = (message, kind, delay, partial = false) => {
        if (manualOrch() && isOrch(key)) return ask();
        setTimeout(async () => {
            if (!current()) return;
            try {
                const a = await ensureAgent(key);
                await a.rt?.sessionReady?.();
                if (!a.dead && !a.busy && !a.stopping && (!sid || a.sessionId === sid) && current() &&
                    (kind !== "auto-owner" || settings.autoOwnerUntil > Date.now())) {
                    deliver(a, message, kind, { owner: true });
                    return;
                }
            } catch (e) { console.error("ответ слоту:", e.message); }
            if (!partial && current()) { ask(); saveInbox(); }
        }, delay);
    };
    if (!DRY && epic && wave && !singleDecision(q)) {
        const prev = recallAnswer(ownerAnswers().filter(a => a.epic === epic && a.tree === key && a.wave === wave && a.q === q), q);
        if (prev) {
            const ago = new Date(Number(prev.at) || Date.now()).toLocaleDateString("ru-RU");
            logEvent("owner.reuse", { tree: key, q: brief(q), at: Number(prev.at) || 0 });
            respond(ownerReuseText(prev, ago), "owner-memory", 1200);
            return;
        }
    }
    // Режим «без владельца»: на вопросы с рекомендуемым вариантом отвечает автоответ; вопросы без рекомендации и вопросы
    // только для человека остаются карточкой.
    if (q && !DRY && (settings.autoOwnerUntil || 0) > Date.now()) {
        const ans = autoAnswer(q);
        if (ans) {
            logEvent("auto.owner", { tree: key, skipped: ans.skipped.length });
            respond(ans.text, "auto-owner", 1500, !!ans.skipped.length);
            if (!ans.skipped.length)
                return;
        }
    }
    ask();
}

// ───────────────────────────── вливы и планы ─────────────────────────────

// Красное относится к версии, на которой запустили гард. Смена кода
// требует новой проверки и сама по себе не даёт зелёного результата.
export function guardStatus(j, t) {
    if (!j) return "none";
    if (j.status !== "fail") return jobFresh(j, t);
    return staleRed(j,t.fp) || (!j.fpStart && j.fpEnd && t.fp && j.fpEnd !== t.fp) ? "stale" : "fail";
}

/**
 * Вливы в staging, новые первыми: merge-коммиты первой линии плюс вливы веток с боковой линии staging за 45 дней (их видно
 * только без --first-parent). Боковые берутся лишь по STAGING_MERGE_RE, чтобы подтягивание staging в ветку не сошло за влив.
 */
export async function stagingMerges() {
    const rows = (out) => (out ? out.split("\n").filter(Boolean).map((l) => {
        const [sha, ct, subject] = l.split("\t");
        return { sha, ct: Number(ct) * 1000, subject: subject || "" };
    }) : []);
    const fp = rows((await git(MAIN, ["log", "staging", "--merges", "--first-parent", "--format=%H%x09%ct%x09%s", "-400"])).out);
    const side = rows((await git(MAIN, ["log", "staging", "--merges", "--since=45.days", "--format=%H%x09%ct%x09%s"], 60000)).out)
        .filter((x) => STAGING_MERGE_RE.test(x.subject));
    const seen = new Set(fp.map((x) => x.sha));
    return [...fp, ...side.filter((x) => !seen.has(x.sha))].sort((a, b) => b.ct - a.ct);
}

/** Все вливы ветки дерева (новые первыми): ветка из темы merge-коммита совпадает целиком, а не подстрокой. */
export const treeMerges = (t, merges) => (t.branch ? merges.filter((x) => branchOfMerge(x.subject) === t.branch) : []);

/**
 * Влив дерева в staging → запись из stagingMerges или null. У поезда ветка общая на все вагоны, поэтому берётся влив
 * с номером вагона дерева: прошлые вливы той же ветки — другие вагоны. Одна функция для снимка и станций «В staging»,
 * «На стенде», «В проде», чтобы страница и вердикт не показывали разные вливы.
 */
export function treeMerge(t, merges) {
    if (!t.branch || ["staging", "main", "HEAD"].includes(t.branch))
        return null;
    return treeMerges(t, merges).find((x) => !t.train || wavesOfMerge(x.subject).includes(t.wagon)) || null;
}

export const STAGING_MERGE_RE = /^(?:merge: (?:dev|hotfix)\/|Merge branch '(?:dev|hotfix)\/[^']+' into staging)/;

export const orchDirOf = (t) => {
    const o = treeByKey(isOrch(t.key) ? t.key : orchOfKey(t.key));
    return (o && o.path) || (TREES[0] && TREES[0].path) || null;
};

/**
 * Файл плана WV-NNNN в первой из папок bases, где он есть: <папка>/.claude/plans/waves/WV-NNNN*.md. Одна функция на все
 * поиски плана — раньше их было три, и одна из них принимала за план любой файл с номером волны (заметку, картинку).
 */
function findPlan(num, bases) {
    for (const base of bases.filter(Boolean)) {
        try {
            const d = path.join(base, ".claude", "plans", "waves"), f = fs.readdirSync(d).find((x) => x.toUpperCase().startsWith(num) && x.endsWith(".md"));
            if (f)
                return path.join(d, f);
        }
        catch { }
    }
    return null;
}

/** Файл плана волны: сначала в папке слота, потом в основной папке, потом в папке эпика оркестратора. */
export function planFileOf(t) {
    const num = (t.wave || "").toUpperCase();
    return num ? findPlan(num, [t.path, MAIN, orchDirOf(t)]) : null;
}

/** План вагона поезда: сначала папка эпика — планы вагонов пишет оркестратор, в ветку поезда они не попадают. */
export function wagonPlanFile(t, wave) {
    const num = String(wave || "").toUpperCase();
    return /^WV-\d{4}$/.test(num) ? findPlan(num, [orchDirOf(t), t.path, MAIN]) : null;
}

export function planIsStubOf(t) {
    try {
        const f = t && planFileOf(t);
        return !!f && planIsStub(fs.readFileSync(f, "utf8"));
    }
    catch {
        return false;
    }
}

/** План есть: файл WV-NNNN в одной из папок или раздел «**WV-NNNN» в плане эпика (_EPIC/MASTER) — волна описана там. */
export function planExists(t) {
    const num = (t.wave || "").toUpperCase();
    if (!num)
        return false;
    if (planFileOf(t))
        return true;
    const orchWaves = path.join(orchDirOf(t) || "", ".claude", "plans", "waves");
    try {
        return fs.readdirSync(orchWaves).filter((f) => /^(_EPIC|MASTER).*\.md$/i.test(f))
            .some((f) => fs.readFileSync(path.join(orchWaves, f), "utf8").toUpperCase().includes(`**${num}`));
    }
    catch {
        return false;
    }
}

// ───────────────────────────── вердикт проверок и станции дерева ─────────────────────────────

/**
 * Вердикт проверок и станции дерева для снимка: заполняет t.verdict, t.stages, t.regress, t.review, t.suites, t.conflict и др.
 * Порядок важен: сначала отпечаток кода и вагон поезда (от них свежесть всех прогонов и ключ ручных отметок), потом проверки,
 * потом быстрые пути (только спеки, разведка, вагон без тестов) переписывают вердикт, и в конце — перенос проверок влитой
 * ветки и сами станции.
 */
export async function withStages(t, merges) {
    if (!t.exists)
        return t;
    t.fp = await codeFp(t.path);
    if (t.train)
        await applyTrain(t);
    const auto = {};
    // Влив этой ветки; у поезда — только влив с номером вагона дерева: прошлые вливы той же ветки — другие вагоны.
    const m = treeMerge(t, merges);
    if (planExists(t))
        auto.plan = "найден файл плана волны";
    {
        const re = await redEvidence(t);
        t.redEvidence = re.applies ? { done: re.done, suspicious: re.suspicious, tests: re.testFiles.length } : null;
        if (re.applies && re.done)
            auto.red =
                "красный тест: " +
                re.testFiles.length +
                " тест. файл(ов), " +
                (re.order === "tests-first"
                    ? "тесты раньше кода"
                    : re.seq === "red-green"
                      ? "красный → зелёный"
                      : "красный прогон был");
    }
    if (t.ahead > 0)
        auto.impl = `коммитов впереди staging: ${t.ahead}`;
    else if (t.dirtyTracked > 0)
        auto.impl = `изменено файлов: ${t.dirtyTracked} (не закоммичено)`;
    else if (t.dirtyUntracked > 0)
        auto.impl = "новых файлов: " + t.dirtyUntracked + " (не закоммичено)";
    else if (m)
        auto.impl = "код влит в staging";
    if (t.ahead > 0 && !t.dirtyTracked && !t.dirtyUntracked)
        auto.commit = `коммитов впереди staging: ${t.ahead}, дерево чистое`;
    else if (m)
        auto.commit = "влито в staging";
    t.deps = await depsOf(t.key).catch(() => []);
    const bn = await buildNeed(t);
    t.buildNeeded = bn.needed;
    t.buildWhat = bn.what;
    const hasCode = t.ahead > 0 || t.dirtyTracked > 0 || t.dirtyUntracked > 0;
    t.hasCode = hasCode;
    {
        const oq = inboxCards().find(x => waitsForOwner(x, t.key));
        t.ownerQ = oq ? oq.text : null;
    }
    if (!bn.needed && t.exists && hasCode)
        auto.build = notRequired("сборка не нужна: правка не касается областей со сборкой");
    const bj = [...jobList()].reverse().find((j) => j.tree === t.key && j.task === "build" && ["ok", "fail"].includes(j.status));
    let bfresh = bj && bj.status === "ok" ? jobFresh(bj, t) : "no";
    // Код менялся после сборки, но не в её входах (тесты, документы): сборка годна, отметка сборки переносится на новый код.
    if (bj && bj.status === "ok" && bfresh !== "ok" && bj.snap && bj.fpStart && bj.fpStart === bj.fpEnd && buildStampOf(t.key,t.path)?.job === bj.id) {
        const cur = await curSnapOf(t).catch(() => null);
        if (cur && [...new Set([...Object.keys(bj.snap), ...Object.keys(cur)])].filter(buildInput).every((f) => (bj.snap[f] || "—") === (cur[f] || "—"))) {
            bfresh = "ok";
            if (t.fp && (buildStampOf(t.key,t.path) || {}).fp !== t.fp)
                setBuildStamp(t.key, { fp: t.fp, at: Date.now(), job: bj.id, carried: true });
        }
    }
    if (bn.needed && bfresh === "ok" && buildStampOf(t.key,t.path)?.fp !== t.fp) bfresh = "stale";
    // Прогон на удалённой машине собирает там сам: его зелёный итог на этом коде засчитывает и сборку.
    if (bn.needed && bfresh !== "ok") {
        const rj = [...jobList()].reverse().find((j) => j.tree === t.key && j.runOn && j.runOn !== "local" && DIST_TASKS.has(j.task) && j.status === "ok");
        if (rj && jobFresh(rj, t) === "ok") {
            bfresh = "ok";
            auto.build = "сборка шла на удалённой машине перед прогоном " + rj.id + " на текущем коде";
        }
    }
    if (bn.needed && bfresh === "ok" && !auto.build)
        auto.build = "сборка зелёная на текущем коде: " + bn.what;
    // Пресеты задачи, которые не нашли ни одной спеки, снимаются до подсчёта: иначе станция «Тесты» ждала бы их вечно.
    try {
        await pruneDeadPresets(t);
    }
    catch (e) {
        console.error("пресеты без спек:", e.message);
    }
    // Тесты волны: пресеты слота, иначе тесты по умолчанию из конфига (без ввода), иначе первый гард — чтобы станции было что ждать.
    let scopePlan;
    delete t.planError;
    const planFile = t.train ? wagonPlanFile(t, t.wagon) : planFileOf(t);
    t.reviewDocs = hasCode && !t.readOnly ? await reviewDocs(t.path) : "";
    delete t.syncedReview;
    t.proofChecks = [];
    t.presets = PRESETS[t.key] || [];
    if (!t.readOnly && t.kind === "slot" && planFile) {
        try {
            const after = t.train ? t.wagons?.find(w => w.wave === t.wagon)?.after : t.after;
            const plan = fs.readFileSync(planFile, "utf8");
            t.presets = waveChecks(plan, t.wagon || t.wave, PROJECT.tasks, t.presets,
                t.train ? t.trainArea : t.area, after);
            if (factory("proof")) {
                if (!t.train && hasCode) scopePlan = plan;
                const last = jobList().findLast(j => belongsToWave(j,t) && j.audit?.complete && j.status === "ok");
                if (last && last.fpEnd!==t.fp && !reviewProof(last,last.reviewScope) && !t.dirtyTracked && !t.dirtyUntracked)
                    t.syncedReview = await syncedReview({data:DATA,t,file:planFile,review:last,jobs:jobList(),preview:true});
                const audited = t.fp && last && last.fpEnd === t.fp && last.fpStart === last.fpEnd && sameDocs(last,t.reviewDocs) ? last.audit : null;
                t.proofChecks = proofChecks(plan,t,jobList(),proofNeeds(plan,t),audited);
            }
        } catch (e) { t.planError = "План волны — " + e.message.slice(0, 170); }
    }
    const entries0 = t.presets.length ? t.presets : TEST_DEFAULT.length ? TEST_DEFAULT : GUARDS.slice(0, 1).map((task) => ({ task, input: "" }));
    t.defaultChecks = !t.presets.length && !t.readOnly && !t.train ? entries0 : [];
    const taskIds = entries0.map((p) => p.task);
    const last = (id) => [...jobList()].reverse().find((j) => j.tree === t.key && j.task === id && ["ok", "fail"].includes(j.status));
    // Прогон-ответ по задаче: падение по признакам сбоя окружения (ENV_FAIL_RE) не считается — это не ответ о коде.
    const answerOf = (id, input) => verdictJob({ jobs: [...jobList()].reverse().filter((j) => j.tree === t.key && !(j.status === "fail" && ENV_FAIL_RE.test(j.summary || ""))),
        task: id, input, fp: t.fp, covers: input ? j => jobCovers(j, { task:id, input }) : null, fresh: (j) => jobFresh(j, t) === "ok" });
    const L = suiteLedger(t), cur = await curSnapOf(t), entries = entries0;
    t.suites = [];
    const states = entries.map((p) => {
        const exact = t.proofChecks.find(x => x.task === p.task && x.input === (p.input || ""));
        if (exact) return exact.state;
        const j = answerOf(p.task, p.input || "");
        // Красный прогон на коде, который потом менялся, — «stale», а не «fail»: агент мог уже починить. Красное только от staging
        // (те же спеки красные на самом staging) ветке не вменяется.
        let st = !j ? "none" : j.status === "fail" ? (j.fpEnd && j.fpEnd !== t.fp ? "stale" : onlyStagingRed(j.id) ? "ok" : "fail") : jobFresh(j, t);
        const es = SUITE_FAM[p.task] ? entrySuites(t, p, L, cur) : null;
        if (es) {
            t.suites.push({ kind: "tests", task: p.task, input: p.input || "", state: es.state, fam: es.fam, ...suitesPublic(es) });
            if (st !== "ok")
                st = es.state === "ok" ? "ok" : es.state === "fail" ? "fail" : st;
        }
        return st;
    });
    for (const p of t.proofChecks) states.push(p.state);
    let tv = states.includes("fail") ? "fail" : !states.length ? "notneeded" : states.every((x) => x === "ok") ? "green"
        : states.includes("none") ? "none" : states.includes("nobuild") ? "nobuild" : "stale";
    // Зелёное при уже идущем прогоне той же задачи — ещё не итог: ждём новый результат.
    const pendingTest = tv === "green" && jobList().find((j) => j.tree === t.key && ["running", "queued", "waiting"].includes(j.status) && entries.some((p) => p.task === j.task));
    if (pendingTest)
        tv = "stale";
    t.verdict = {
        tests: tv,
        build: !bn.needed
            ? "notneeded"
            : bfresh === "ok"
              ? "ok"
              : !bj
                ? "none"
                : bj.status === "fail"
                  ? "fail"
                  : "stale",
        note: pendingTest
            ? `Ждём результат ${pendingTest.task} (${pendingTest.id}). Повторный запуск не нужен.`
            :
            tv === "nobuild"
                ? "тесты зелёные, но без сборки на этом коде: dist мог быть от старого кода. Соберите и прогоните заново."
                : tv === "stale"
                  ? "зелёные тесты шли на другом коде: файлы менялись после прогона. Прогоните заново."
                  : "",
        bnote:
            bn.needed && bj && bj.status === "ok" && bfresh !== "ok"
                ? "сборка была на другом коде: файлы менялись после неё. Соберите заново."
                : "",
    };
    const missing = t.proofChecks.filter(x => x.state === "none");
    if (missing.length && tv === "none") t.verdict.note = "Нужен точный прогон по плану — " + missing.map(p => p.task + (p.input ? "=" + p.input : "")).join(", ");
    if (tv === "green") {
        const reused = [...new Set(t.proofChecks.map(p => p.reused).filter(Boolean))];
        auto.tests = `зелёные на текущем коде: ${taskIds.join(", ")}` +
            (reused.length ? " · по неизменным входам зачтены " + reused.join(", ") : "");
    }
    else if (tv === "notneeded")
        auto.tests = notRequired("нет настроенных тестов для этого слота");
    {
        // Просьбы перепрогнать (строки ПРОГНАТЬ): пока не выполнены, станция не пройдена. После коммита и доклада ГОТОВО волна
        // заморожена — просьба уходит поезду влива, а отметка остаётся.
        const pend = (testReqsOf(t.key) || []).filter((r) => ["todo", "run", "stale"].includes(reqItemStatus(t.key, r, t).status));
        const frozen = pend.length ? frozenAfterCommit(t.key, t.fp) : "";
        applyReqs(t, auto, pend, frozen);
        // Кнопке «Тесты» — что именно просили прогнать: пресет волны может быть другим фильтром, и тогда просьба не
        // выполнится никогда — кнопка скажет «уже зелёные на этом коде», а станция «Тесты» останется стоять (02.12.2026, Т3).
        t.reqs = frozen ? [] : pend.filter((r) => r.task !== "build" && !GUARD_REQ.has(r.task)).map((r) => ({ task: r.task, input: r.input || "" }));
    }
    const base = t.readOnly ? null : await git(t.path, ["merge-base", "staging", "HEAD"]);
    if (base && (!base.ok || !base.out)) throw Error("Не определена база регресса");
    const touched = t.readOnly ? [] : await touchedFiles(t.path, base.out);
    // Проверяем границы до очереди прогонов. Полный аудит снимка остаётся обязательным.
    if (scopePlan && !t.planError) {
        try { scopeCheck(scopePlan,t.wave,touched); }
        catch (e) { t.planError = "План волны — " + e.message.slice(0,170); }
    }
    Object.defineProperty(t,"changedForMerge",{value:touched,configurable:true});
    const diff = !touched.length ? null : await git(t.path, ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "-U0", base.out, "--"], 30000, true);
    t.touched = touched.filter((f) => !/__tests__\//.test(f));
    {
        // Станции-проверки по характеру правки: включаются, только когда файлы этого рода затронуты.
        // Не касается — станция пройдена с оговоркой; касается — стоит и ждёт отметки (авто-проверки у неё нет).
        const has = (re) => t.touched.some((f) => re.test(f));
        const patch = diff?.out || "";
        t.risk = changeRisk(touched, patch, { readOnly: t.readOnly, unknown: !!t.dirtyUntracked || diff?.ok === false });
        if (t.risk.elevated && !t.presets.length) t.defaultChecks = entries0;
        if (auto.plan) auto.plan += " · " + riskLabel(t.risk);
        if (["docs","style","read"].includes(t.risk.kind))
            auto.red = notRequired(t.risk.reason + " — проверка результата без искусственного падения");
        if (t.risk.kind === "docs" && !t.presets.length && !t.proofChecks.length && !t.planError && !t.reqs?.length) {
            t.verdict.tests = "notneeded";
            t.verdict.note = "";
            t.defaultChecks = [];
            auto.tests = notRequired("только документация, обязательных тестов в плане нет");
        }
        const secretHits = scanSecrets(patch);
        auto.secrets = has(/(^|\/)(\.env($|\.)|credentials|secrets?|id_rsa|id_ed25519|\.pem$|\.p12$)/i) || secretHits.length ? "" : notRequired("секретов в правке нет");
        if (secretHits.length) t.secretHits = secretHits;
        const badWords = scanReadability(patch, PROJECT.stations.copyTerms);
        auto.copy = has(/(^|\/)src\/content\//) || has(/(^|\/)(copy|texts|messages|i18n|locales)(\/|\.)/i) || badWords.length ? "" : notRequired("читательских текстов не касались");
        if (badWords.length) t.badWords = badWords;
        const mig = migrationRollback(patch);
        auto.migrations = mig.touched ? (mig.ok ? "миграции обратимы: найден down/rollback" : "") : notRequired("миграций и SQL нет");
        const ui = screensTouched(t.touched);
        auto.a11y = ui ? "" : notRequired("экранов не касались — доступность не проверяется");
        auto.perf = ui || has(/(^|\/)(vite|astro|webpack|rollup)\.config\.|(^|\/)package\.json$/) ? "" : notRequired("бандл и страницы не трогались");
        auto.rollback = notRequired("решается перед выкатом в прод");
    }
    t.prodTouched = productFiles(touched).length;
    t.accTouched = touched.some((f) => ACC_SPEC_RE.test(f));
    {
        // гард нужен только при правке продуктового кода (пути областей конфига) или спек приёмки
        const need = !!(t.prodTouched || t.accTouched || t.risk.elevated);
        const gs = GUARDS.map((id) => answerOf(id)), gst = gs.map(j => need ? guardStatus(j, t) : "ok");
        t.verdict.guards =
            t.readOnly || !GUARDS.length || (!need && !gs.some(Boolean))
                ? "notneeded"
                : gst.includes("fail")
                  ? "fail"
                  : gst.every((x) => x === "ok")
                    ? "green"
                    : gst.includes("none")
                      ? "none"
                      : "stale";
        {
            const red = gs.find((j, i) => gst[i] === "fail");
            if (t.verdict.guards === "fail" && red) {
                t.verdict.gfailJob = red.id;
                // Сторож простоя может очистить историю шагов. Стабильное падение всё равно требует правки.
                t.verdict.guardFailedAt = !red.infra && !red.envFail && red.fpStart === red.fpEnd ? red.fpEnd : "";
                t.verdict.gfail = "гарды красные на этом коде (" + red.id + "): " + String(red.summary || "").replace(/\s+/g, " ").slice(0, 220);
            }
        }
        t.verdict.gnote = t.verdict.guards === "stale" ? "После проверки код изменился. Нужен новый прогон гардов." : "";
        if (t.verdict.guards === "green")
            auto.guards = need ? "гарды зелёные на текущем коде: " + GUARDS.map(label).join(", ")
                : notRequired("продуктовый код не тронут — гарды не нужны (их проверит поезд влива)");
        else if (t.verdict.guards === "notneeded")
            auto.guards = notRequired(t.readOnly ? "слоту разведки гарды не нужны"
                : !GUARDS.length ? "в конфиге проекта нет гардов" : "продуктовый код не тронут — гарды не нужны");
    }
    {
        // Регресс — соседи по тронутым путям. Красное, которое есть и на самом staging (сверка прогоном staging), унаследовано и
        // ветке не вменяется; упавшие спеки, прошедшие позже на этом же коде, — зелёные.
        // Риск определяет строгость ревью. Радиус регресса определяется связями кода.
        const plan = t.readOnly || t.risk.kind === "docs" || (!t.risk.elevated && specOnlyOf(touched, hasCode))
            ? [] : await regressForTree(touched, t.path, t.fp, {base:base.out, force:diff?.ok === false});
        // Идущий пакет задерживает ревью, но не отменяет доказательства других пакетов.
        const readyForReuse = pendingTest ? planReady({...t, verdict: {...t.verdict, tests: "green"}}) : planReady(t);
        const byTask = new Map();
        const reuse = factory("proof") && readyForReuse ? await regressionReuse(t,base?.out,plan,jobList(),byTask) : new Map();
        const stgSets = plan.some((it) => BASE_TASKS.has(it.task)) ? await stagingSpecSets().catch(() => null) : null;
        const calc = (it) => {
            const j = [...jobList()].reverse().find((k) => k.tree === t.key && jobCovers(k, it) && ["ok", "fail", "running", "queued", "waiting"].includes(k.status));
            let st = !j ? "none" : ["running", "queued", "waiting"].includes(j.status) ? "run" : j.status === "fail" ? "fail" : jobFresh(j, t), base = null, inh = null;
            if (j && j.status === "fail") {
                const fl = failingSpecs(j.id);
                if (fl.length && specsPassedSince(fl, t.key, t.fp, j.endedAt || 0)) {
                    st = "ok";
                    base = "упавшие спеки набора (" + fl.length + ") прошли позже на нынешнем коде";
                }
            }
            if (st === "fail" && j.fpEnd && j.fpEnd !== t.fp)
                st = "stale";
            if (st === "fail" && BASE_TASKS.has(it.task)) {
                const mine = failingSpecs(j.id);
                const b = mine.length && mine.every((f) => inheritedRed(j, f)) ? null : stagingBase(it, mine, stgSets);
                if (mine.length && mine.every((f) => inheritedRed(j, f))) {
                    st = "inherited";
                    inh = mine;
                }
                else if (b && b.virtual)
                    base = b.why;
                else if (!b)
                    base = "сверка со staging поставлена в очередь";
                else if (!FINAL.includes(b.status))
                    base = "сверка со staging идёт (" + b.id + ")";
                else if (b.status === "ok")
                    base = "на staging этот набор зелёный: красное принесла ветка";
                else {
                    const theirs = failingSpecs(b.id);
                    if (!theirs.length)
                        base = "сверка со staging не удалась, до тестов не дошла (" + b.id + "): " + String(b.summary || "").slice(0, 120);
                    else if (mine.length && mine.every((f) => theirs.includes(f))) {
                        st = "inherited";
                        inh = mine;
                    }
                    else
                        base = "на staging тоже красно, но у ветки упало другое: " + mine.filter((f) => !theirs.includes(f)).join(", ");
                }
            }
            return { j, st, base, inh };
        };
        t.regress = plan.map((it) => {
            let { j, st, base, inh } = calc(it);
            const prior = reuse.get(it);
            if (prior && st !== "run" && st !== "fail" && !(j?.fpEnd === t.fp && j.fpStart === t.fp))
                return {...it,label:(TASKS[it.task] || {}).label || it.task,status:"ok",jobId:prior[0],reused:prior.join(", "),
                    base:"Тесты прошли на проверенном снимке ("+prior+"). Правка их не затрагивает."};
            if (SUITE_FAM[it.task]) {
                const es = entrySuites(t, it, L, cur, byTask.get(it.task));
                if (es) {
                    t.suites.push({ kind: "regress", task: it.task, input: it.input || "", state: es.state, fam: es.fam, ...suitesPublic(es) });
                    if (!["ok", "inherited", "run"].includes(st) && es.state === "ok")
                        st = "ok";
                    else if (["ok", "inherited"].includes(st) && es.state === "stale")
                        st = "stale";
                }
            }
            return { ...it, label: (TASKS[it.task] || {}).label || it.task, status: st, jobId: j ? j.id : null, base, inherited: inh };
        });
        const rs = t.regress.map((x) => (x.status === "inherited" ? "ok" : x.status));
        t.verdict.regress = !rs.length ? "notneeded" : rs.includes("fail") ? "fail" : rs.every((x) => x === "ok") ? "green" : rs.includes("run") ? "run" : rs.includes("none") ? "none" : "stale";
        if (!DRY && factory("proof") && readyForReuse && PROJECT_HOOKS.regressionDelta) {
            saveRegression(DATA,t,base?.out,jobList()).catch(e=>console.warn("Не сохранился снимок регресса",t.key,e.message));
        }
        t.verdict.rnote =
            t.verdict.regress === "fail"
                ? "регресс красный: " +
                  t.regress
                      .filter((x) => x.status === "fail")
                      .map((x) => x.label + (x.input ? " " + x.input : ""))
                      .join(", ")
                : t.verdict.regress === "stale" || t.verdict.regress === "nobuild"
                  ? "регресс шёл на другом коде: прогоните заново"
                  : "";
        {
            const inh = t.regress.filter((x) => x.status === "inherited");
            if (inh.length)
                t.verdict.rnote = (t.verdict.rnote ? t.verdict.rnote + "; " : "") + "красное унаследовано от staging, не от ветки: " + inh.map((x) => x.inherited.join(", ")).join("; ");
        }
        if (t.verdict.regress === "green")
            auto.regress = "соседи зелёные на текущем коде (красное staging не в счёт): " + t.regress.map((x) => x.label + (x.input ? " " + x.input : "")).join("; ");
        else if (t.verdict.regress === "notneeded" && hasCode)
            auto.regress = t.readOnly ? notRequired("слоту разведки регресс не нужен") : notRequired("тронутые пути не задевают соседей");
    }
    {
        // Ревью: последний прогон ревьюера; если у него нет вердикта (оборвался), берётся последний с вердиктом на том же коде.
        const rAll = [...jobList()].reverse().filter((j) => belongsToWave(j, t) && ["ok", "fail"].includes(j.status));
        const last = rAll[0], withVerdict = rAll.find((j) => j.review && j.review.verdict);
        const rj = last && !last.audit && !(last.review && last.review.verdict) && withVerdict && withVerdict.fpEnd === last.fpEnd && sameDocs(withVerdict, t.reviewDocs) ? withVerdict : last;
        const rv = rj && rj.review;
        if (hasCode && t.kind === "slot" && !t.readOnly && (!t.train || t.wagon))
            t.reviewScope = await reviewScope(t, planFile);
        const sameSubject = !t.reviewScope || rj?.reviewScope === t.reviewScope;
        const sameSnapshot = !!rv?.verdict && sameDocs(rj, t.reviewDocs) && !!t.fp && rj.fpStart === rj.fpEnd && rj.fpEnd === t.fp;
        const synced = !!t.syncedReview && t.syncedReview.review===rj?.id;
        let rf = synced || (sameSubject && sameSnapshot);
        let carried = [];
        // «ЗА» переживает правки только тестов и документов: смысл кода, который смотрел ревьюер, не менялся.
        if (!rj?.audit && sameSubject && !rf && rv && rv.verdict === "ЗА" && sameDocs(rj, t.reviewDocs) && rj.fpStart === rj.fpEnd && rj.snap && cur) {
            const moved = changedBetween(rj.snap, cur);
            if (moved.every((f) => SPEC_RE.test(f) || DOC_RE.test(f))) {
                rf = true;
                carried = moved;
            }
        }
        t.reviewProofIssue = "";
        if (factory("proof") && hasCode && !t.readOnly && t.kind === "slot" && (!t.train || t.wagon)) {
            t.reviewProofIssue = reviewProof(rj,synced ? rj.reviewScope : t.reviewScope) || (rf ? "" : "После ревью изменился код или документация");
            if (t.reviewProofIssue && rv?.verdict === "ЗА") rf = false;
        }
        t.review = rj
            ? {
                  verdict: (rv && rv.verdict) || null,
                  fresh: rf,
                  disputed: rf && confirmedDispute(rj),
                  // При уточнении плана передаём автору замечания к неизменному коду.
                  // Зачёт ревью по-прежнему требует совпадения плана и базы.
                  pendingFeedback: !sameSubject && sameSnapshot && !rj.reported && rj.status === "fail" && rv.verdict !== "ЗА",
                  // Правка по ревью может вернуть код к более ранней версии с ошибкой типов.
                  ...(rj.reported && !rj.cancelled && rj.status==="fail" && ["ВОПРОСЫ","ПРОТИВ"].includes(rv?.verdict) &&
                      t.fp && rj.fpStart && rj.fpStart===rj.fpEnd && rj.fpEnd!==t.fp ? {afterFix:rj.id} : {}),
                  ...(!sameSubject && sameSnapshot && rj.audit?.base && rj.audit.base===base?.out ? {feedbackBase:base.out} : {}),
                  jobId: rj.id,
                  ...(!rv?.verdict && withVerdict?.review?.verdict==="ЗА" && withVerdict.audit?.base && rj.audit?.base &&
                      withVerdict.audit.base!==rj.audit.base ? {previousBaseApproval:withVerdict.id} : {}),
                  preflightBlock: preflightBlock(rj,t),
                  ...preparationRecovery(rj,t),
                  reported: !!rj.reported,
                  reportedAt: rj.reportedAt || null,
                  text: rv ? String(rv.text || "").slice(0, 1500) : "",
              }
            : null;
        const missing = factory("proof") && t.reviewScope && returnedProof(DATA,t);
        if (missing) t.review = {verdict:null,fresh:false,reported:true,preflightBlock:"До ревью передано автору: "+missing};
        if (t.readOnly)
            auto.review = notRequired("разведке ревью не нужно");
        else if (rf && rv && rv.verdict === "ЗА")
            auto.review = synced ? "Правки волны совпадают с ревью «ЗА» после синхронизации staging" : carried.length
                ? "независимый ревьюер «ЗА» (" +
                  rj.id +
                  "); после него менялись только тесты и документы: " +
                  carried.slice(0, 4).join(", ") +
                  (carried.length > 4 ? " …" : "")
                : "независимый ревьюер «ЗА» на нынешнем коде";
    }
    // Быстрый путь: правка только спек (и документов) не задевает соседей и не требует сборки и ревью; спеки приёмки идут на
    // стенде, поэтому и станция «Тесты» не нужна.
    t.specOnly = !t.risk.elevated && specOnlyOf(touched, hasCode);
    if (t.specOnly && t.verdict) {
        t.verdict.regress = "notneeded";
        t.verdict.rnote = "";
        auto.regress = notRequired("быстрый путь: правка только спек — соседей не задевает");
        t.buildNeeded = false;
        if (t.verdict.build !== "ok") {
            t.verdict.build = "notneeded";
            t.verdict.bnote = "";
        }
        auto.build = auto.build || notRequired("быстрый путь: правка только спек — сборка не нужна");
        if (t.reviewDocs === "") auto.review = auto.review || notRequired("быстрый путь: правка только спек — ревью не нужно");
        if (!t.presets.length && touched.every((f) => ACC_SPEC_RE.test(f) || DOC_RE.test(f))) {
            t.verdict.tests = "notneeded";
            t.verdict.note = "";
            auto.tests = notRequired("быстрый путь: спеки приёмки идут на стенде, а не здесь");
        }
    }
    t.summary = S.summaries[t.key]
        ? { ...S.summaries[t.key], src: "agent" }
        : t.ahead > 0
          ? {
                text: (await git(t.path, ["log", "--format=%s", "-3", "staging..HEAD"])).out
                    .split("\n")
                    .filter(Boolean)
                    .join(" · "),
                src: "commits",
            }
          : null;
    // Конфликт со staging — пробным слиянием merge-tree в фоне: снимок не ждёт git, результат кешируется по ветке, последнему
    // коммиту, коду и дереву staging, а готовый ответ перестраивает только это дерево.
    if (t.ahead > 0 && t.branch && !["staging", "main", "HEAD"].includes(t.branch)) {
        const ck = t.branch + "|" + ((t.last && t.last.sha) || "") + "|" + t.fp + "|" + stagingTreeSha();
        if (!stgConflict.has(ck)) {
            stgConflict.set(ck, null);
            withGitPriority(() => git(MAIN, ["merge-tree", "--write-tree", "--name-only", "staging", t.branch], 60000, true)).then((r) => {
                const ls = String(r.out || "").split(/\r?\n/);
                const files = [];
                for (const l of ls.slice(1)) {
                    if (!l.trim())
                        break;
                    files.push(l.trim());
                }
                stgConflict.set(ck, r.ok ? [] : files.length ? files : ["(см. git merge-tree)"]);
                rebuildOne(t.key).catch(() => { });
            });
        }
        t.conflict = stgConflict.get(ck);
    }
    if (t.readOnly && t.verdict) {
        t.verdict.tests = "notneeded";
        t.verdict.note = "";
        auto.tests = notRequired("слоту разведки тесты не нужны: кода он не пишет");
    }
    // У вагона без своих тестов станция «Тесты» не нужна; гарды поезда — отдельная станция.
    if (t.train && !t.presets.length && !t.proofChecks.length && !t.risk.elevated && t.verdict) {
        t.verdict.tests = "notneeded";
        t.verdict.note = "";
        auto.tests = notRequired("у вагона " + (t.wagon || "") + " нет своих тестов — станция не нужна (гарды — своя станция)");
    }
    t.syncAsk = syncAskOf(t.key);
    t.syncMark = syncMarkOf(t.key);
    if (!t.train)
        t.firstCommitAt = await firstCommitAt(t.path, m ? m.sha + "^1.." + m.sha + "^2" : t.ahead > 0 ? "staging..HEAD" : "", m ? m.sha : t.path + "|" + ((t.last && t.last.sha) || ""));
    mergedCarry(t, auto, m);
    // Влив есть, но впереди staging снова коммиты — волну открыли заново (reopened): станция «В staging» не пройдена.
    const landed = mergeLanded(t, m);
    if (m) {
        t.merge = { sha: m.sha, ct: m.ct, all: treeMerges(t, merges).map((x) => x.sha) };
        if (landed)
            auto.staging = `влито: ${m.sha.slice(0, 10)}`;
        else
            t.reopened = { ahead: t.ahead, sha: m.sha.slice(0, 10) };
    }
    if (t.train) {
        t.trainMerges = treeMerges(t, merges).map((x) => x.sha);
        const lastDep = [...jobList()].reverse().find((j) => j.task === "deploy-staging" && j.status === "ok");
        // Вагоны на стенде: все их вливы были до начала последнего удачного выката стенда.
        t.standWaves = lastDep ? (t.wagons || []).map((w) => w.wave).filter((wv) => {
            const mm = treeMerges(t, merges).filter((x) => wavesOfMerge(x.subject).includes(wv));
            return mm.length && mm.every((x) => x.ct <= lastDep.startedAt);
        }) : [];
    }
    if (landed) {
        const dep = jobList().find((j) => j.task === "deploy-staging" && j.status === "ok" && j.startedAt >= m.ct);
        if (dep)
            auto.stand = `стенд выкачен запуском ${dep.id}`;
        if (t.train) {
            if (wagonAccepted(t.key, t.wagon))
                auto.accept = "вагон " + t.wagon + " принят в приёмке";
        }
        else {
            const e = accEntry(accKey(t));
            if (e && e.verdict === "accepted")
                auto.accept = "принято в приёмке" + (e.sentAt ? ", итоги отправлены" : "");
        }
        if ((await git(MAIN, ["merge-base", "--is-ancestor", m.sha, "main"])).ok)
            auto.prod = "слияние ветки есть в main";
    }
    const mk = S.manual[manualKeyOf(`${t.key}|${t.branch}`)] || {};
    dropEmptyChecks(t, auto, mk);
    if (t.planError && !landed) {
        t.verdict.tests = "fail";
        t.verdict.note = t.planError;
        auto.tests = { outcome: "failed", hint: t.planError };
    }
    if (mk.review === true && mk.review_stamp)
        t.manualReviewStamp = await manualReviewStamp(t.path);
    t.stationResults = deriveStationResults(t, auto, mk, landed);
    t.stages = t.stationResults.filter((x) => !x.optional);
    return t;
}

// ───────────────────────────── правила вердикта ─────────────────────────────

const GUARD_REQ = new Set(GUARDS);

/**
 * Невыполненные просьбы перепрогнать (pend) снимают авто-отметки «Сборка» и «Тесты» и ставят вердикт «requested».
 * frozen — волна закоммичена и доложена: отметки остаются, в пояснении — «проверит поезд влива». Просьбы про гарды
 * «Тесты» не держат (у гардов своя станция); build — просьба пересобрать, а не перепрогнать.
 */
export function applyReqs(t, auto, pend, frozen) {
    const name = (r) => ((TASKS[r.task] || {}).label || r.task) + (r.input ? " " + r.input : "");
    const pb = pend.filter((r) => r.task === "build"), pt = pend.filter((r) => r.task !== "build" && !GUARD_REQ.has(r.task));
    if (pb.length && frozen) {
        t.verdict.bnote = "просили пересобрать после коммита: " + pb.map(name).join(", ") + " — проверит поезд влива";
    }
    else if (pb.length) {
        delete auto.build;
        t.verdict.build = "requested";
        t.verdict.bnote = "попросили пересобрать: " + pb.map(name).join(", ");
    }
    if (pt.length && frozen) {
        t.verdict.note = "просили перепрогнать после коммита: " + pt.map(name).join(", ") + " — проверит поезд влива";
    }
    else if (pt.length) {
        delete auto.tests;
        t.verdict.tests = "requested";
        t.verdict.note = "попросили перепрогнать: " + pt.map(name).join(", ");
    }
}

/** Влив считается состоявшимся, только если своего кода впереди staging нет: доделка после влива — волна открыта. */
export const mergeLanded = (t, m) => !!m && !(t.ahead > 0);

/**
 * Влитая ветка без доделки (ни коммитов впереди, ни правок): проверки шли до влива, вердикт — зелёный, пояснения сняты.
 * Свои авто-отметки сильнее «влито»; «не нужна» остаётся «не нужна».
 */
export function mergedCarry(t, auto, m) {
    if (!(m && !(t.ahead > 0) && !t.dirtyTracked && !t.dirtyUntracked))
        return;
    const v = t.verdict;
    for (const k of ["tests", "guards", "regress"])
        if (v[k] !== "notneeded")
            v[k] = "green";
    if (v.build !== "notneeded")
        v.build = "ok";
    v.note = v.gnote = v.bnote = v.rnote = "";
    v.merged = true;
    for (const k of ["build", "tests", "guards", "regress", "review", "secrets", "copy", "a11y", "perf", "migrations"])
        auto[k] = auto[k] || "влито в staging: проверки шли до влива";
    for (const k of ["plan", "red", "impl", "commit"])
        auto[k] = auto[k] || "влито в staging: станция пройдена до влива";
}

/**
 * Оптимистичная отметка влива сразу после него, до следующего снимка: страница не показывает влитую ветку «невлитой»
 * несколько секунд. Снимок потом сверит по git. Ручные отметки не трогаются.
 */
export function markMergedTree(t, { sha = null, at = Date.now() } = {}) {
    if (!t || t.kind !== "slot" || !(t.ahead > 0))
        return t;
    const clean = !t.dirtyTracked && !t.dirtyUntracked, v = { ...(t.verdict || {}) };
    if (clean) {
        for (const k of ["tests", "guards", "regress"])
            if (v[k] !== "notneeded")
                v[k] = "green";
        if (v.build !== "notneeded")
            v.build = "ok";
        v.note = v.gnote = v.bnote = v.rnote = "";
        v.merged = true;
    }
    const carry = clean ? ["build", "tests", "guards", "regress", "review"] : [];
    const update = (s) => s.done || s.source === "manual" ? s
        : s.id === "staging" ? { ...s, done: true, outcome: "passed", source: "auto", hint: "влито: " + (sha ? sha.slice(0, 10) : "только что") + " (снимок ещё сверит)" }
            : carry.includes(s.id) ? { ...s, done: true, outcome: "passed", source: "auto", hint: "влито в staging: проверки шли до влива" } : s;
    const stages = (t.stages || []).map(update);
    const stationResults = t.stationResults?.map(update);
    return { ...t, ahead: 0, verdict: v, stages, ...(stationResults ? { stationResults } : {}),
        conflict: null, merge: { sha, ct: at, all: [sha, ...((t.merge && t.merge.all) || [])].filter(Boolean), optimistic: true } };
}

/**
 * Пустая ветка (ни коммитов, ни правок, не влита) — авто-отметки проверок снимаются: зелёное staging — не «Гарды» и не
 * «Тесты» этой волны. Закоммиченное, влитое и отмеченное вручную не трогается.
 */
export function dropEmptyChecks(t, auto, mk) {
    if (!t.hasCode && !t.readOnly && !auto.commit && !auto.staging && !mk.commit && !mk.staging)
        for (const k of ["build", "guards", "tests", "review", "regress"])
            delete auto[k];
}

/**
 * Правка трогает экраны? По предмету, а не по расширению: любая нетстовая правка во фронтенд-приложениях
 * (разметка, стили, композаблы) включает «Доступность» и «Перф». Раньше смотрели только .vue/.tsx/… — правка
 * .css или композабла оставляла станции «нечего проверять» (дыра 04.12).
 */
export function screensTouched(touched = []) {
    const screens = (f) =>
        /^apps\/(storefront|landing|support|admin)\//.test(f) &&
        !/(^|\/)(__tests__|tests?|docs?)\//.test(f) &&
        !/\.md$/i.test(f);
    return touched.some(screens) || touched.some((f) => /\.(astro|tsx|jsx|vue|svelte|css|scss|sass|less)$/i.test(f));
}

/** Станции модулей: без включённого модуля их у ветки нет (ревью, стенд, приёмка, прод, сайт). */
export const STATION_MODULE = { review: "review", stand: "release", prod: "release", site: "release", accept: "accept" };
export const stationOn = (id) => !STATION_MODULE[id] || enabled(STATION_MODULE[id]);

/** Явное решение о неприменимости. Текст можно менять, он не влияет на допуск. */
export const notRequired = (hint) => ({ outcome: "not_required", hint });

/** Полный набор результатов для допуска. UI скрывает неприменимые станции независимо от проверок. */
export function deriveStationResults(t, auto, mk, landed = false) {
    // Строгий отчёт обязателен и при ручной отметке на том же снимке.
    if (!landed && t.reviewProofIssue) {
        const hint = t.reviewProofIssue + (mk.review === true ? ". Ручная отметка сохранена, для влива нужен отчёт ревьюера" : "");
        auto = { ...auto, review: { outcome: "failed", hint } };
    }
    return STATIONS.map((s) => {
        if (!stationOn(s.id))
            return { id: s.id, label: s.label, done: true, optional: true, source: "none", ...notRequired("модуль отключён") };
        if (PROJECT.stations.beforeBuild.includes(s.id)) {
            const state = earlyState(jobList(), t.key, s.id, t.fp);
            const optional = !t.hasCode || t.readOnly;
            const outcome = optional ? "not_required" : state.done ? "passed" : state.outcome || "pending";
            return { id: s.id, label: s.label, ...state, outcome, source: state.done ? "auto" : "none", optional };
        }
        const staleReview = s.id === "review" && mk.review === true && !(t.manualReviewStamp && t.manualReviewStamp === mk.review_stamp);
        const staleCheck = codeBoundStage(s.id) && mk[s.id] === true && !(t.fp && t.fp === mk[s.id + "_fp"]);
        const staleMark = staleReview || staleCheck;
        const man = staleMark ? undefined : mk[s.id], entry = auto[s.id];
        const a = typeof entry === "string" ? entry : entry?.hint || "";
        const result = entry && typeof entry === "object" ? entry.outcome : entry ? "passed" : "pending";
        const failed = t.verdict?.[s.id] === "fail" || (s.id === "review" && t.review?.fresh && t.review?.verdict === "ПРОТИВ");
        const outcome = entry?.outcome === "failed" ? "failed"
            : man === true ? "overridden" : man === false ? "failed"
                : result === "pending" && failed ? "failed" : result;
        const optional = outcome === "not_required";
        const done = ["passed", "not_required", "overridden"].includes(outcome);
        const q = s.id === "plan" && !!t.ownerQ;
        const noteKey = { tests: "note", build: "bnote", guards: "gnote", regress: "rnote" }[s.id];
        return {
            id: s.id,
            label: s.label,
            outcome,
            done,
            optional,
            q,
            source: man === true || man === false ? "manual" : a ? "auto" : "none",
            hint: q
                ? "вопрос владельцу: " + t.ownerQ.slice(0, 600)
                : man === true && outcome === "overridden"
                  ? "отмечено вручную"
                  : man === false
                    ? `снято вручную${a ? " (авто: " + a + ")" : ""}`
                    : a ||
                      (s.id === "secrets" && t.secretHits ? "в диффе похоже на секрет: " + t.secretHits.join(", ") : "") ||
                      (s.id === "copy" && t.badWords ? "в тексте: " + t.badWords.join(", ") : "") ||
                      (staleReview ? "ручное ревью устарело: откройте текущий дифф" : "") ||
                      (staleCheck ? "ручная отметка устарела: проверьте текущий код" : "") ||
                      t.verdict?.[noteKey] ||
                      `не пройдено · авто: ${s.how}`,
        };
    });
}

export function stagesOf(t, auto, mk) {
    return deriveStationResults(t, auto, mk).filter((x) => !x.optional);
}

export const SUMMARY_FILE = path.join(DATA, "summaries.json");

/** Конфликт со staging, найденный не здесь (например, при попытке влива), — сразу в кеш конфликтов и в снимок дерева. */
export function noteConflict(key, files) {
    const t = snapNow() && snapNow().trees.find((x) => x.key === key);
    if (!t || !t.branch)
        return;
    stgConflict.set(t.branch + "|" + ((t.last && t.last.sha) || "") + "|" + t.fp + "|" + stagingTreeSha(), files && files.length ? files : ["(см. git merge-tree)"]);
    rebuildOne(key).catch(() => { });
}

export const stgConflict = new Map();

// ───────────────────────────── содержимое станции по клику ─────────────────────────────

export async function commitFor(t) {
    const blocks = [];
    if (t.dirtyTracked || t.dirtyUntracked) {
        const files = await workChanges(t.path).catch(() => []);
        for (const f of files)
            if (f.untracked && f.add == null) {
                try {
                    const p = path.join(t.path, f.path), st = fs.statSync(p);
                    if (st.isFile() && st.size < 2e6)
                        f.add = fs.readFileSync(p, "utf8").split(String.fromCharCode(10)).length;
                }
                catch { }
            }
        const add = files.reduce((n, f) => n + (f.add || 0), 0), del = files.reduce((n, f) => n + (f.del || 0), 0);
        blocks.push({ kind: "kv", items: [["не закоммичено", t.dirtyTracked + " изменённых, " + t.dirtyUntracked + " новых файлов · +" + add + " −" + del + " строк"]] });
        if (files.length)
            blocks.push({ kind: "files", title: "Изменения в рабочем дереве", files });
    }
    if (t.ahead)
        blocks.push({ kind: "commits", title: "Коммиты впереди staging", commits: t.commits || [] });
    if (!blocks.length)
        blocks.push({ kind: "empty", text: "В ветке нет ни коммитов, ни изменений." });
    return { blocks, actions: t.dirtyTracked ? [{ id: "agent-commit", label: "Коммит силами агента" }] : [] };
}

export function guardsFor(t) {
    if (t.readOnly)
        return { blocks: [{ kind: "empty", text: "Слот только читает код (разведка): гарды перед слиянием ему не нужны, станция отмечена как не требуемая." }], actions: [] };
    const blocks = [];
    if (t.verdict && t.verdict.gnote)
        blocks.push({ kind: "empty", text: t.verdict.gnote });
    if (!GUARDS.length)
        blocks.push({ kind: "empty", text: "В конфиге проекта гардов нет (stations.guards и задачи с gate: true)." });
    for (const id of GUARDS) {
        const j = lastOf(t.key, id), def = TASKS[id] || { label: id };
        if (t.prodTouched === 0 && !t.accTouched && !j) {
            blocks.push({
                kind: "job",
                job: { status: "none", label: def.label, input: "" },
                text: "Не нужен: продуктовый код волны не тронут (только тесты, спеки, документы). Гарды проверит поезд влива.",
            });
            continue;
        }
        if (!j) {
            blocks.push({ kind: "job", job: { status: "none", label: def.label, input: "" }, text: "Не запускали." });
            continue;
        }
        const txt = readLogFull(j.id), p = parseTestLog(txt, id), bad = ["fail", "interrupted"].includes(j.status);
        blocks.push({ kind: "tests", job: jobBrief(j), totals: p.totals, passed: p.passed, failed: p.failed, names: p.names, text: bad ? failureExcerpt(txt) : "" });
    }
    return { blocks, actions: GUARDS.length ? [{ id: "run-guards", label: "Запустить гарды: " + GUARDS.map(label).join(", ") }] : [] };
}

export const TEST_FILE = SPEC_RE;
export const DOC_ONLY = DOC_RE;
export const redCache = new Map();

/**
 * Улики красного теста по истории ветки и прогонам тестов волны (с кешем по состоянию дерева и списку прогонов).
 * order — что появилось раньше в коммитах: тесты или код; seq — был ли красный прогон до зелёного.
 * done — улики есть; suspicious — тесты есть, но первый же прогон зелёный и порядка «тест → код» нет (ложная зелень?).
 */
export async function redEvidence(t) {
    if (!t.exists || isOrch(t.key) || t.readOnly)
        return { applies: false };
    const tasks = new Set((t.presets || PRESETS[t.key] || []).map((p) => p.task));
    const runs = jobList().filter((j) => j.tree === t.key && tasks.has(j.task) && ["ok", "fail"].includes(j.status)).sort((a, b) => a.queuedAt - b.queuedAt);
    const key = [t.key, t.tree, t.dirtyTracked, t.dirtyUntracked, t.ahead, runs.map((j) => j.id + j.status).join(",")].join("|");
    const hit = redCache.get(t.key);
    if (hit && hit.key === key)
        return hit.v;
    const [diff, untr, log] = await Promise.all([
        git(t.path, ["diff", "--name-only", "staging"], 60000),
        untrackedShim(t.path),
        git(t.path, ["log", "--reverse", "--name-only", "--format=@@%h", "staging..HEAD"], 60000),
    ]);
    const all = [...new Set((diff.out + "\n" + untr.out).split("\n").map((x) => x.trim()).filter(Boolean))];
    const testFiles = all.filter((f) => TEST_FILE.test(f)), srcFiles = all.filter((f) => !TEST_FILE.test(f) && !DOC_ONLY.test(f));
    let order = "unknown", firstTest = -1, firstSrc = -1;
    const commits = [];
    let cur = null;
    for (const l of (log.out || "").split("\n")) {
        if (l.startsWith("@@")) {
            cur = { sha: l.slice(2), files: [] };
            commits.push(cur);
        }
        else if (l.trim() && cur)
            cur.files.push(l.trim());
    }
    commits.forEach((c, i) => {
        if (firstTest < 0 && c.files.some((f) => TEST_FILE.test(f)))
            firstTest = i;
        if (firstSrc < 0 && c.files.some((f) => !TEST_FILE.test(f) && !DOC_ONLY.test(f)))
            firstSrc = i;
    });
    if (firstTest >= 0 && (firstSrc < 0 || firstTest <= firstSrc))
        order = "tests-first";
    else if (firstTest >= 0 && firstSrc >= 0)
        order = "source-first";
    else if (testFiles.length && !srcFiles.length)
        order = "tests-only";
    let seq = "none";
    if (runs.length) {
        const firstRun = runs[0];
        const laterOk = runs.slice(1).some((j) => j.status === "ok");
        seq = firstRun.status === "ok" ? "green-first" : laterOk ? "red-green" : "red-only";
    }
    const done = testFiles.length > 0 && (order === "tests-first" || seq === "red-green" || seq === "red-only");
    const suspicious = testFiles.length > 0 && seq === "green-first" && order !== "tests-first" && order !== "tests-only";
    const v = {
        applies: true,
        testFiles,
        srcCount: srcFiles.length,
        order,
        seq,
        runs: runs.map((j) => ({ id: j.id, status: j.status, label: j.label, at: j.endedAt || j.queuedAt })),
        done,
        suspicious,
    };
    redCache.set(t.key, { key, v });
    return v;
}

export const RED_WORD = {
    "tests-first": "тесты появились раньше кода (по коммитам)",
    "tests-only": "пока в ветке только тесты, кода ещё нет — самое время прогнать их красными",
    "source-first": "код появился раньше тестов (или в том же коммите): порядок «тест, потом код» не соблюдён",
    unknown: "коммитов с тестами и кодом ещё нет — порядок по истории не определить",
};
export const SEQ_WORD = {
    "red-green": "был красный прогон, потом зелёный — как и должно быть",
    "red-only": "первый прогон красный (пока не починено) — это хороший знак",
    "green-first": "САМЫЙ ПЕРВЫЙ прогон сразу зелёный: тест мог не проверять ничего",
    none: "прогонов тестов этой ветки в дашборде ещё не было",
};

/** Станция «Красный тест»: вердикт по уликам, файлы, прогоны и кнопка «докажи красный» — вопрос агенту из red-proof-ask. */
export async function redFor(t) {
    const e = await redEvidence(t);
    if (!e.applies)
        return { blocks: [{ kind: "empty", text: "Для этого слота красный тест не применим (нет кода или это оркестратор)." }] };
    const verdict = e.done
        ? "Улики есть: красный тест, судя по истории, был."
        : e.suspicious
          ? "ПОДОЗРЕНИЕ НА ЛОЖНУЮ ЗЕЛЕНЬ: тесты есть, но первый же прогон зелёный, и порядка «тест → код» в истории нет."
          : !e.testFiles.length
            ? "В ветке нет тестовых файлов — красному тесту не из чего родиться."
            : "Улик пока недостаточно: прогоните тесты волны и посмотрите, был ли красный.";
    const blocks = [
        { kind: "pre", title: "Вердикт", text: verdict },
        {
            kind: "kv",
            items: [
                ["тестовых файлов в ветке", String(e.testFiles.length)],
                ["файлов кода (не тесты, не доки)", String(e.srcCount)],
                ["порядок по истории", RED_WORD[e.order]],
                ["история прогонов", SEQ_WORD[e.seq]],
            ],
        },
    ];
    if (e.testFiles.length)
        blocks.push({ kind: "files", title: "Тестовые файлы", files: e.testFiles.map((p) => ({ path: p, code: "T", status: "тест" })), scope: "work" });
    if (e.runs.length)
        blocks.push({ kind: "pre", title: "Прогоны волны по порядку", text: e.runs.map((r) => (r.status === "ok" ? "✓ зелёный  " : "✗ красный  ") + r.id + "  " + r.label).join("\n") });
    blocks.push({
        kind: "pre",
        title: "Как доказать красный честно",
        text:
            "1. Тест написан ДО кода и запущен: он обязан упасть, и упасть по смыслу (не из-за опечатки в " +
            "импорте).\n2. После реализации тот же тест становится зелёным.\n3. Если тест зелёный с первого раза " +
            "— он, скорее всего, ничего не проверяет. Проверка: временно сломать реализацию (убрать условие, " +
            "поменять константу) — тест обязан покраснеть.\nАвтоматического прогона «на базе без реализации» " +
            "дашборд не делает: зависимости и сборка слота смешались бы с базой, и красный вышел бы ложным.",
    });
    const ask = prompt("red-proof-ask");
    return { blocks, actions: [{ id: "ask-red", label: "→ Агенту: докажи красный" }, { id: "run-tests", label: "Запустить тесты волны" }], askText: ask };
}

export const READ_CAP = 90000;

export function readText(p, cap = READ_CAP) {
    try {
        const s = fs.readFileSync(p, "utf8");
        return s.length > cap ? s.slice(0, cap) + "\n… (обрезано, файл " + s.length + " знаков)" : s;
    }
    catch {
        return null;
    }
}

/** Лог прогона без цветовых кодов; длинный — хвост: причина падения обычно в конце. */
export function readLogFull(id, cap = 3000000) {
    try {
        const s = fs.readFileSync(logPath(id), "utf8");
        return (s.length > cap ? s.slice(-cap) : s).replace(ANSI, "");
    }
    catch {
        return "";
    }
}

/** Разбор лога прогона задачи (parsers.mjs): { passed, failed, totals, names }. */
export const parseTestLog = (text, taskId) => parseTaskLog(text, taskId);

export function jobBrief(j) {
    if (!j)
        return null;
    return {
        id: j.id,
        status: j.status,
        label: j.label,
        input: j.input || "",
        sec: j.startedAt ? Math.round(((j.endedAt || Date.now()) - j.startedAt) / 1000) : null,
        at: j.endedAt || j.startedAt || j.queuedAt,
        summary: j.summary || "",
        code: j.code,
        peakMB: j.peakMB || null,
    };
}

export const lastOf = (treeKey, taskId) => [...jobList()].reverse().find((j) => j.tree === treeKey && j.task === taskId && ["ok", "fail", "interrupted", "running"].includes(j.status));

export function planFor(t) {
    const wave = (t.wave || "").toUpperCase();
    const num = /WV-(\d+)/.exec(wave);
    if (!num)
        return { blocks: [{ kind: "empty", text: "У ветки нет номера волны в названии, плана не найти." }] };
    const dirs = [path.join(t.path, ".claude", "plans", "waves"), path.join(MAIN, ".claude", "plans", "waves"), path.join(orchDirOf(t) || "", ".claude", "plans", "waves")];
    const blocks = [];
    for (const d of dirs) {
        let names = [];
        try {
            names = fs.readdirSync(d);
        }
        catch {
            continue;
        }
        const f = names.find((n) => n.toUpperCase().startsWith(wave) && n.toLowerCase().endsWith(".md"));
        if (f) {
            blocks.push({ kind: "doc", title: "План волны · " + f, path: fwd(path.join(d, f)), text: readText(path.join(d, f), 400000), open: true });
            break;
        }
    }
    if (!blocks.length) {
        const d = dirs[2];
        let names = [];
        try {
            names = fs.readdirSync(d);
        }
        catch { }
        const order = (n) => (/^_EPIC/i.test(n) ? 0 : 1);
        for (const n of names.filter((x) => /^(_EPIC|MASTER).*\.md$/i.test(x)).sort((a, b) => order(a) - order(b))) {
            const src = readText(path.join(d, n), 400000);
            if (!src)
                continue;
            const hits = src.split("\n").filter((l) => l.toUpperCase().includes(wave)).length;
            if (!hits)
                continue;
            blocks.push({
                kind: "doc",
                title: (/^_EPIC/i.test(n) ? "Эпик" : "MASTER") + " · " + n + " · упоминаний " + wave + ": " + hits,
                path: fwd(path.join(d, n)),
                text: src,
                highlight: wave,
                open: !blocks.length,
            });
        }
    }
    return {
        blocks: blocks.length
            ? blocks
            : [
                  {
                      kind: "empty",
                      text: "Плана волны " + wave + " не нашла ни в ветке, ни в основной папке, ни в эпике.",
                  },
              ],
        actions: blocks.length ? [{ id: "annot-plan", label: "✎ Разметить план → агенту / одобрить" }] : [],
    };
}

export async function codeFor(t) {
    const [work, br] = await Promise.all([workChanges(t.path), branchChanges(t.path)]);
    const sum = (a) => a.reduce((x, f) => ({ add: x.add + (f.add || 0), del: x.del + (f.del || 0) }), { add: 0, del: 0 });
    const rows = (a) => a.map((f) => ({ path: f.path, code: f.code, status: f.status, add: f.add, del: f.del, untracked: !!f.untracked }));
    const w = sum(work), b = sum(br);
    const blocks = [
        {
            kind: "kv",
            items: [
                [
                    "не закоммичено",
                    work.length +
                        " файл(ов), +" +
                        w.add +
                        " / −" +
                        w.del +
                        (work.some((f) => f.untracked) ? " (в новых файлах строки не посчитаны)" : ""),
                ],
                ["в ветке против staging", br.length + " файл(ов), +" + b.add + " / −" + b.del],
                ["коммитов впереди staging", String(t.ahead)],
            ],
        },
    ];
    if (work.length)
        blocks.push({ kind: "files", title: "Не закоммичено", files: rows(work), scope: "work" });
    if (br.length)
        blocks.push({ kind: "files", title: "Закоммичено в ветке", files: rows(br), scope: "branch" });
    if (t.commits && t.commits.length)
        blocks.push({ kind: "commits", title: "Коммиты ветки", commits: t.commits });
    return { blocks, actions: [{ id: "diff", label: "Открыть дифф и коммит" }, ...(br.length ? [{ id: "annot-diff", label: "✎ Ревью владельца по строкам диффа" }] : [])] };
}

export async function buildFor(t) {
    const need = await buildNeed(t), j = lastOf(t.key, "build");
    const blocks = [{ kind: "kv", items: [["нужна ли сборка", need.needed ? "да: " + need.what : "нет — правка не касается областей со сборкой"], ["как собирается", buildHow()]] }];
    if (j) {
        const txt = readLogFull(j.id), tail = txt.split(/\r?\n/).filter((l) => l.trim()).slice(-30).join("\n");
        blocks.push({ kind: "job", job: jobBrief(j), text: j.status === "ok" ? "Последние строки лога:\n" + tail : failureExcerpt(txt) });
    }
    else
        blocks.push({ kind: "empty", text: "Сборку ещё не запускали." });
    return { blocks, actions: need.needed ? [{ id: "run-build", label: "Запустить сборку" }] : [] };
}

export function testsFor(t) {
    const presets = t.presets || PRESETS[t.key] || [], ids = presets.length ? presets.map((p) => ({ task: p.task, input: p.input })) : [];
    for (const g of GUARDS)
        ids.push({ task: g });
    const blocks = [];
    for (const it of ids) {
        const j = lastOf(t.key, it.task), def = TASKS[it.task];
        if (!def)
            continue;
        if (!j) {
            blocks.push({ kind: "job", job: { status: "none", label: def.label, input: it.input || "" }, text: "Не запускали." });
            continue;
        }
        const txt = readLogFull(j.id), p = parseTestLog(txt, it.task);
        const bad = ["fail", "interrupted"].includes(j.status);
        blocks.push({ kind: "tests", job: jobBrief(j), totals: p.totals, passed: p.passed, failed: p.failed, names: p.names, text: bad ? failureExcerpt(txt) : "" });
    }
    return { blocks, actions: [{ id: "run-tests", label: "Запустить тесты волны" }] };
}

// merges — список вливов (тест передаёт свой); по умолчанию — из git.
export async function stagingFor(t, merges = null) {
    const m = treeMerge(t, merges || (await stagingMerges()));
    if (!m)
        return {
            blocks: [
                {
                    kind: "empty",
                    text:
                        "Ветка ещё не влита в staging." +
                        (t.dirtyTracked
                            ? " В слоте " + t.dirtyTracked + " незакоммиченных файлов — сначала коммит."
                            : t.ahead
                              ? " Готова к вливанию (коммитов впереди: " + t.ahead + ")."
                              : " В ветке нет коммитов."),
                },
            ],
            actions: t.ahead && !t.dirtyTracked ? [{ id: "merge", label: "Влить в staging…" }] : [],
        };
    const st = await git(MAIN, ["show", "--stat", "--format=%h %s%n%an · %cr", m.sha], 60000);
    return { blocks: [{ kind: "kv", items: [["слияние", m.sha.slice(0, 10)], ["когда", new Date(m.ct).toLocaleString("ru-RU")]] }, { kind: "pre", title: "Что вошло", text: st.out.slice(0, 6000) }] };
}

export async function standFor(t, merges = null) {
    const m = treeMerge(t, merges || (await stagingMerges()));
    const dep = [...jobList()].reverse().find((j) => j.task === "deploy-staging" && ["ok", "fail", "running"].includes(j.status));
    const chk = checklistOf(chkKey(t.key, t.branch)), ag = agents.get(t.key), pending = !!(ag && !ag.dead && ag.capture && ag.capture.kind === "stand-checklist");
    const blocks = [{ kind: "kv", items: [["адрес стенда", STAND_URL || "не задан (release.stand.url)"], ["слияние ветки в staging", m ? "есть, " + new Date(m.ct).toLocaleString("ru-RU") : "нет"]] }];
    if (dep) {
        const txt = readLogFull(dep.id);
        blocks.push({ kind: "job", job: jobBrief(dep), text: dep.status === "ok" ? "Последние строки:\n" + txt.split(/\r?\n/).filter((l) => l.trim()).slice(-15).join("\n") : failureExcerpt(txt) });
    }
    else
        blocks.push({ kind: "empty", text: "Выкат на стенд из дашборда ещё не запускали." });
    blocks.unshift({ kind: "checklist", text: chk ? chk.text : "", at: chk ? chk.at : null, pending, tree: t.key });
    return {
        blocks,
        actions: [
            { id: "ask-checklist", label: chk ? "Обновить чек-лист у агента" : "Запросить чек-лист у агента" },
            { id: "deploy-staging", label: "Выкатить staging на стенд…" },
        ],
        links: STAND_URL ? [{ label: "Открыть стенд", url: STAND_URL }] : [],
    };
}

export async function prodFor(t, merges = null) {
    const m = treeMerge(t, merges || (await stagingMerges()));
    let inMain = false;
    if (m)
        inMain = (await git(MAIN, ["merge-base", "--is-ancestor", m.sha, "main"])).ok;
    const rel = [...jobList()].reverse().find((j) => j.task === "release" && ["ok", "fail", "running"].includes(j.status));
    const main = await git(MAIN, ["log", "main", "--first-parent", "--format=%h %s · %cr", "-3"]);
    const blocks = [
        {
            kind: "kv",
            items: [["ветка в main", !m ? "не влита даже в staging" : inMain ? "да, выкачена" : "нет, ждёт выката"]],
        },
        { kind: "pre", title: "Последнее в проде", text: main.out },
    ];
    if (rel)
        blocks.push({ kind: "job", job: jobBrief(rel), text: rel.status === "ok" ? "" : failureExcerpt(readLogFull(rel.id)) });
    return { blocks, actions: inMain ? [] : m ? [{ id: "release", label: "Выкат в прод…" }] : [] };
}

export function siteFor(t) {
    const mk = S.manual[manualKeyOf(t.key + "|" + t.branch)] || {};
    return {
        blocks: [
            {
                kind: "kv",
                items: [
                    [
                        "что это",
                        "последняя станция: после выката вы своими глазами проверяете результат на живом сайте",
                    ],
                    ["что проверить", "то, что меняла волна; главный сценарий; нет ли ошибок в журнале или консоли"],
                    ["автоматика", "проверка после выката — команда release.prod.verify из конфига проекта"],
                ],
            },
            { kind: "note", text: mk.site_note || "" },
        ],
        note: true,
    };
}

/** Штамп ручного ревью охватывает фиксированные коммиты источника и базы; грязное дерево не принимается. */
export async function manualReviewStamp(cwd, run = git) {
    const [status, head, base] = await Promise.all([
        run(cwd, ["status", "--porcelain", "--untracked-files=all"]),
        run(cwd, ["rev-parse", "HEAD"]),
        run(cwd, ["rev-parse", "refs/heads/staging"]),
    ]);
    const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
    if (!status.ok || status.out || !head.ok || !base.ok || !oid.test(head.out) || !oid.test(base.out)) return "";
    return head.out + ":" + base.out;
}

async function manualReviewInfo(t) {
    const stamp = await manualReviewStamp(t.path);
    const unavailable = { blocks: [{ kind: "empty", text: "Нет полного диффа для ручного ревью. Нужна чистая ветка и доступная база." }] };
    if (!stamp) return unavailable;
    const [head, base] = stamp.split(":");
    const diff = await git(t.path, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", base + "..." + head, "--"], 30000);
    if (!diff.ok || !diff.out || diff.out.length > 120000 || await manualReviewStamp(t.path) !== stamp)
        return unavailable;
    return { reviewStamp: stamp, blocks: [{ kind: "pre", title: "Дифф " + head.slice(0, 12), text: diff.out }] };
}

/** Содержимое станции по клику: общая часть (отметка, источник, идущий прогон) и блоки станции. */
export async function stationInfo(t, id) {
    const st = (t.stages || []).find((x) => x.id === id);
    const run = jobList().find((j) => j.tree === t.key && j.task === id && !FINAL.includes(j.status));
    const base = {
        id,
        label: (STATIONS.find((x) => x.id === id) || {}).label || id,
        done: !!(st && st.done),
        source: st ? st.source : "none",
        hint: st ? st.hint : "",
        running: run ? { id: run.id, label: run.label, status: run.status } : null,
    };
    let r;
    switch (id) {
        case "plan":
            r = planFor(t);
            break;
        case "red":
            r = await redFor(t);
            break;
        case "impl":
            r = await codeFor(t);
            break;
        case "build":
            r = await buildFor(t);
            break;
        case "tests":
            r = testsFor(t);
            break;
        case "guards":
            r = guardsFor(t);
            break;
        case "review":
            if (t.reviewProofIssue && !base.done) {
                const rv = t.review;
                const blocks = [{ kind: "pre", title: "Независимое ревью", text: t.reviewProofIssue }];
                if (rv?.jobId) blocks.push({ kind: "pre", title: rv.jobId + (rv.fresh ? "" : " · устарело"), text: rv.text || rv.verdict || "Нет вердикта" });
                const actions = [{ id: "diff", label: "Изменения" }];
                if (!run && !(rv?.fresh && rv.verdict)) actions.unshift({ id: "run-review", label: "Запустить ревью" });
                r = { blocks, actions };
            } else r = await manualReviewInfo(t);
            break;
        case "commit":
            r = await commitFor(t);
            break;
        case "staging":
            r = await stagingFor(t);
            break;
        case "stand":
            r = await standFor(t);
            break;
        case "prod":
            r = await prodFor(t);
            break;
        case "site":
            r = siteFor(t);
            break;
        default: r = { blocks: [] };
    }
    return { ...base, ...r, ...(codeBoundStage(id) ? { codeStamp: t.fp || "" } : {}) };
}
