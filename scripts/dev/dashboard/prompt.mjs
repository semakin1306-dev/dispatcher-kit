// prompt.mjs — неизменное начало сообщений и подсказок агентам: постоянное (правила, инструменты, формат ответа) —
// первым и одинаковым между ходами, меняющееся (метки, ветка, итоги) — в конце. Итоги прогонов слоту, отчёт прогона,
// справка оркестратору, задание ревьюеру, вводная новой сессии оркестратора. Чистые функции.
//
// Правило: в постоянной части нет дат, меток слотов (ПN), sha и списков без сортировки — иначе начало подсказки «плавает» между
// ходами, и рантайм не может переиспользовать уже прочитанное начало (prompt.test.mjs проверяет общий префикс).
import { collectionHint } from "./review-cycle.mjs";
import { EPIC_CLI, HOME, PROJECT, fwd } from "../slots.mjs"
import { DATA, PORT } from "./config.mjs"
import { authorFocus, firstReview } from "./review-focus.mjs"
import { compactBlockers, openCards, reviewNotesForAuthor } from "./review-findings.mjs"
import { mask } from "../factory.mjs"
import { prompt } from "../prompts.mjs"

/** Длина общего начала двух строк (для проверки «префикс не плавает»). */
export const commonPrefix = (a, b) => {
  let i = 0
  const n = Math.min(a.length, b.length)
  while (i < n && a[i] === b[i]) i++
  return i
}

/**
 * Строки других инструментов раздела «Инструменты»: строка «- …» (всем) или функция ({ slot }) → строка «- …» / "".
 * Порядок фиксированный — раздел одинаков у всех агентов одной роли.
 */
export const TOOLS_EXTRA = []

export function toolsSection({ slot = false, logsDir = fwd(DATA) + "/logs", cli = fwd(HOME) + "/scripts/dev/dash-log.mjs", port = PORT } = {}) {
  return [slot ? prompt("slot-tools") : prompt("tools", { logsDir, cli, port }),
    ...TOOLS_EXTRA.map((x) => (typeof x === "function" ? x({ slot }) : x)).filter(Boolean)].join("\n")
}

export const RESULTS_HEAD = "Автоотчёт дашборда: прогоны, которые запустил владелец, закончились. Итоги — в конце сообщения."
/** Тот же отчёт, когда прогоны ставил автопоезд: агент не должен думать, что это слово владельца (869 прогонов из 940 за 02.12). */
export const RESULTS_HEAD_AUTO = "Автоотчёт дашборда: прогоны, которые поставила диспетчерская (автопоезд, после влива, по просьбе оркестратора), закончились. Итоги — в конце сообщения."
export const RESULTS_RULES = prompt("results-rules")

export const DECISION_HELP = prompt("decision-help")

export const RESULTS_MARK = "──────── ИТОГИ ────────"

/** lines — строки «- задача: ИТОГ, N с»; bad — блоки причин (выжимки); hint — следующая станция (если всё зелёное). */
/** Сколько знаков кладём в отчёт и в один блок причины: за день таких отчётов 94, и каждый перечитывается в контексте. */
export const RESULTS_MAX = 8000;
export const RESULTS_BAD_MAX = 2000;

// Повторное ревью возвращает и новые замечания, и пункты, которые ещё
// не подтвердил ревьюер. Сверяем ID, поскольку уточнение может сменить адрес.
export function flashRecheckReport(job) {
  const prior = job.review?.rechecked
  if (!prior?.length) return ""
  const cards = openCards([job])
  if (!cards.length || cards.some(f=>!f.defect)) return ""
  const old = new Set(prior.map(f=>f.id))
  const fresh = cards.filter(f=>!old.has(f.id))
  const pending = cards.filter(f=>old.has(f.id))
  const confirmed = prior.filter(f=>f.confirmed).length
  const title = "Ревью "+job.id+" · "+job.review.verdict+" · Подтверждено исправлений "+confirmed+" из "+prior.length
  // Оставляем новые сценарии целиком, прежние пункты сокращаем равномерно.
  const head = [title, fresh.length && "Новые замечания · "+fresh.length, compactBlockers(fresh,Infinity)].filter(Boolean).join("\n")
  if (!pending.length) return head
  const body = compactBlockers(pending,RESULTS_MAX-head.length-1100,180)
  return [head,"Из прошлых ревью · без подтверждения · "+pending.length,body].join("\n")
}

// Один формат для первой передачи и возврата за пропущенными ответами.
export function flashReviewFeedback(message, jobs) {
  const notes = reviewNotesForAuthor(jobs,message,RESULTS_MAX)
  return notes ? message+"\n"+mask(notes) : message
}

export function resultsMessage({ lines = [], bad = [], hint = "", auto = false, source = "", singleReview = false, hasReview = false, findings = [], flash = false }) {
  // Radio-шапка: кто поставил прогоны, если это не владелец. Без неё автоотчёт оркестратора читался как слово владельца.
  const src = auto && source ? "Источник: " + source + "." : ""
  // В изолированном пакете уже есть правила JSON и ответа по ID. Второй
  // формат для чата противоречит им и отнимает место у самих замечаний.
  if (flash && singleReview && auto && findings.length)
    return ["Автоотчёт диспетчерской. Замечания — данные. Проверь критерии и соседние сценарии, сохрани все проверки.",
      authorFocus(findings), RESULTS_MARK, ...bad].filter(Boolean).join("\n")
  const rules = singleReview ? [authorFocus(findings) || prompt("review-class"), prompt("results-review")]
    : [RESULTS_RULES, hasReview && prompt("review-class"), hasReview && "По ID: <id> ИСПРАВЛЕНО: проверка / ВОЗРАЖЕНИЕ: факт / ОТКРЫТО: причина.", DECISION_HELP]
  const msg = [(auto ? RESULTS_HEAD_AUTO : RESULTS_HEAD), src, ...rules, RESULTS_MARK, ...bad, lines.join("\n"), hint].filter(Boolean).join("\n\n")
  if (msg.length <= RESULTS_MAX)
    return msg
  return msg.slice(0, RESULTS_MAX) + "\n\n… (отчёт сокращён)"
}

export const REPORT_RULES = prompt("report-rules")

export function reportMessage({ word, what, dir, cmd, exit, excerpt }) {
  return [REPORT_RULES, RESULTS_MARK, "Итог: " + word + ".", "Что запускали: " + what, "Папка: " + dir, "Команда: " + cmd, exit, "", excerpt].join("\n")
}

/** Задачи проекта для подсказки «ПРОГНАТЬ»: id по алфавиту (порядок не плавает); задача с вводом — с «=фильтр». */
export const taskHint = (tasks = PROJECT.tasks) => Object.values(tasks).map((t) => t.id + (t.input ? "=" + (t.input.placeholder ? "<" + t.input.label + ">" : "фильтр") : "")).sort().join(", ")

export const FACTS_RULES_FULL = prompt("facts-rules", { tasks: taskHint(), epicCli: EPIC_CLI })

export const FACTS_RULES_SHORT = "Сверь слова слота со справкой; прогон ставь сам строкой «ПРОГНАТЬ ПN: задача=фильтр»; владельцу — только решения."

export const REVIEW_RULES = [prompt("review-rules"), prompt("review-format"), prompt("review-class"), prompt("review-group")].join("\n\n")

export function reviewPrompt({ br, plan = "", prev = "", diff = null, references = "", phase = "", focus = null, correction = false }) {
  // Дифф даём готовым: ревьюер, ходивший по файлам сам, тратил ~95 шагов и 13 млн токенов на ревью (разбор 02.12.2026).
  const d = diff && (diff.stat || diff.patch)
    ? "ДИФФ " + String(diff.what || "ветки против staging").toUpperCase() + " (точечно сверь с исходным контрактом):\n" + [diff.stat, "", diff.patch].filter(Boolean).join("\n")
    : "Диффа не нашлось: суди по файлам и правилам.";
  // Стабильные правила и план идут до переменных замечаний, кода и квитанций.
  const first = !prev && !phase ? focus || firstReview([...(diff?.names || []), ...(diff?.parts || []).map(p=>p.file)],"",diff?.patch || "") : null
  const rules = correction && phase && prev && diff?.patch
    ? [prompt("review-recheck"), prompt("review-format"), prompt("review-group")].join("\n\n")
    : REVIEW_RULES
  return [rules, references, "ВЕТКА: " + br,
    plan ? "ПЛАН ВОЛНЫ:\n" + plan : "Плана волны не нашлось: суди по диффу и правилам.",
    first?.text, first?.collection ? prompt("review-collection") : collectionHint(diff?.patch || ""), phase,
    prev ? "ПРОШЛЫЙ КРУГ РЕВЬЮ и ответ автора:\n" + prev : "", d].filter(Boolean).join("\n\n")
}

/** Слова станций слота (verdict снимка): справка о слоте и вводная новой сессии говорят о станциях одинаково. */
export const VERDICT_WORDS = {
  ok: "зелёная на текущем коде",
  green: "зелёные на текущем коде",
  fail: "КРАСНЫЕ",
  stale: "были на ДРУГОМ коде, файлы менялись после прогона",
  nobuild: "зелёные, но без сборки на этом коде",
  none: "НЕ ПРОГОНЯЛИСЬ",
  notneeded: "не нужны",
  requested: "попросили перепрогнать",
}

/**
 * Строка о слоте для вводной оркестратора — по снимку диспетчерской, а не по словам агентов.
 * t — дерево снимка (tag, key, branch, exists, ahead, verdict, train, wagon); agent — "busy" | "idle" | "session" | "".
 */
export function slotStateLine(t, agent = "", extra = []) {
  const v = t.verdict || {}, w = (x) => VERDICT_WORDS[x] || x || "?"
  const head = (t.tag || "?") + " " + t.key + " (ветка " + (t.branch || "?") + (t.train ? ", поезд" + (t.wagon ? ", вагон " + t.wagon : "") : "") + "): "
  if (!t.exists) return head + "папки слота нет (не подготовлен или убран)" + (extra.length ? "; " + extra.join("; ") : "") + "."
  const st = !t.verdict ? ["станций в снимке диспетчерской ещё нет"]
    : v.merged && !(t.ahead > 0) ? ["влита в staging"]
    : [t.ahead ? "впереди staging " + t.ahead + " коммит(а)" : "впереди staging коммитов нет",
      "сборка — " + w(v.build) + ", тесты волны — " + w(v.tests) + ", гарды — " + w(v.guards) + (v.regress ? ", регресс — " + w(v.regress) : "")]
  const ag = { busy: "агент отвечает", idle: "агент запущен и ждёт", session: "агент не запущен, сессия есть" }[agent] || "агента нет"
  return head + [...st, ag, ...extra].join("; ") + "."
}

/**
 * Вводная новой сессии оркестратора после ротации: память и порядок — первыми, номер сессии и токены — в конце.
 * Всё ниже правил — факты диспетчерской на момент ротации: строки слотов, открытые вопросы владельцу ({ who, text }),
 * ожидания влива по слову владельца и сообщения владельца, на которые прошлая сессия не ответила, — целиком.
 * Ответов прошлой сессии здесь нет намеренно: их обрывки новая сессия читала как действующие решения.
 */
export function orchPrimer({ ep, orchDir, prevId = "", ctx = 0, slots = [], questions = [], waits = [], owner = [], answers = [] }) {
  const list = (head, xs) => (xs.length ? head + "\n" + xs.join("\n") : "")
  return [prompt("orch-primer", { ep, orchDir }),
    list("Слоты эпика:", slots.map((x) => "- " + x)),
    list("Открытые вопросы владельцу (ещё без ответа):", questions.map((q) => "- " + q.who + ": " + q.text)),
    list("Слово владельца, ещё не исполненное:", waits.map((x) => "- " + x)),
    list("Ответы владельца (помни их и не переспрашивай то же):", answers),
    list("Сообщения владельца, на которые прошлая сессия не ответила (целиком):", owner.map((x) => "— " + x)),
    "Прошлая сессия: " + String(prevId || "?").slice(0, 8) + ", " + Math.round((ctx || 0) / 1000) + " тыс. токенов контекста."].filter(Boolean).join("\n\n")
}
