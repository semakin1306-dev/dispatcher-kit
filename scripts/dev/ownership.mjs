// ownership.mjs — какие рабочие копии (git worktree) репозитория проекта создала диспетчерская, а какие нет. Одно правило
// для всех, кто убирает папки: уборка лишних слотов (dashboard/worktree-hygiene.mjs) и `epic.mjs close --remove-worktrees`.
//
// Зачем отдельное правило: у репозитория бывают и чужие копии — человек завёл свою рядом или внутри папки слотов, а в
// лёгком режиме основная папка проекта сама лежит в папке слотов (`_staging`). Уборка, которая судит только по «не нужно
// открытому эпику», прятала бы такую копию в stash и удаляла её. Поэтому «моё» — это узкий список, а всё остальное чужое.
//
// Моё — только прямые дети папки слотов:
//   · служебные папки: имя с `_` (`_main`, `_staging`, `_backlog` …) и `regress-*` (папка поезда `regress-train`) —
//     их ведёт сама диспетчерская, уборка их не трогает никогда;
//   · папки слотов, поездов и оркестраторов: только с записанной при создании отметкой Git. Реестр защищает открытые папки, но не доказывает владение.
// Основная папка проекта и всё вне папки слотов — не моё, где бы ни лежало. Пути сравниваются по файловой системе (paths.mjs).
import path from "node:path"
import fs from "node:fs"
import { execFileSync } from "node:child_process"
import { canonPath } from "./paths.mjs"

/** Имя папки (и ключ) нового слота: wv<NNNN>-<два первых слова слага>. */
export const slotDirName = (num, slug) => "wv" + num + "-" + String(slug).split("-").slice(0, 2).join("-")
/** Приставка имени слота поезда (tr-<область>[полоса]-<эпик>, train-rules.mjs). */
export const TRAIN_PREFIX = "tr-"
/** Имя папки оркестратора эпика по умолчанию. */
export const orchDirName = (id) => "epic-" + id

const SERVICE_RE = /^(_[^\\/]+|regress-[a-z0-9-]+)$/

/** Чей путь: main — основная папка; outside — вне папки слотов; service — служебная; slot — слот, поезд или
 *  оркестратор диспетчерской; foreign — в папке слотов, но не по её правилу. Только slot может быть убран. */
export const OWN = Object.freeze({ MAIN: "main", OUTSIDE: "outside", SERVICE: "service", SLOT: "slot", FOREIGN: "foreign" })

// Имя прямого ребёнка папки root (оба пути уже канонические) или null. Строкой, а не path.dirname: у корня диска «c:/»
// dirname дал бы «c:», и папка слотов в корне диска не узнала бы своих детей.
function childOf(c, root) {
  const r = root.endsWith("/") ? root : root + "/"
  return c.startsWith(r) && c.length > r.length && !c.slice(r.length).includes("/") ? c.slice(r.length) : null
}

// Отметка живёт в собственном административном каталоге связанной копии и исчезает при её удалении.
function markerPath(p) {
  const args = ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"]
  const [dir, common, top] = execFileSync("git", args, { cwd: p, encoding: "utf8", timeout: 10000 }).trimEnd().split(/\r?\n/)
  const parent = path.join(common, "worktrees")
  if (canonPath(top) !== canonPath(p) || !childOf(canonPath(dir), canonPath(parent))) {
    throw new Error("не связанная рабочая копия")
  }
  return path.join(dir, "dispatcher-owned-v1")
}

export function markOwnedWorktree(p) {
  fs.writeFileSync(markerPath(p), canonPath(p) + "\n", { flag: "wx", mode: 0o600 })
}

export function isOwnedWorktree(p) {
  try {
    const file = path.join(p, ".git")
    if (!fs.lstatSync(file).isFile()) return false
    const m = /^gitdir: (.+?)[\r\n]*$/.exec(fs.readFileSync(file, "utf8"))
    if (!m) return false
    const dir = path.resolve(p, m[1])
    const original = fs.readFileSync(path.join(dir, "gitdir"), "utf8").trimEnd()
    return canonPath(path.resolve(dir, original)) === canonPath(file)
      && fs.readFileSync(path.join(dir, "dispatcher-owned-v1"), "utf8") === canonPath(p) + "\n"
  } catch { return false }
}

/**
 * Чей это путь рабочей копии. ctx: { wtRoot, main }.
 * Порядок проверок важен: основная папка — первой, она может лежать и в папке слотов (`_staging`).
 */
export function ownerOf(p, { wtRoot, main, isOwned = isOwnedWorktree }) {
  const c = canonPath(p)
  if (main && c === canonPath(main)) return OWN.MAIN
  const name = childOf(c, canonPath(wtRoot))
  if (!name) return OWN.OUTSIDE
  if (SERVICE_RE.test(name)) return OWN.SERVICE
  return isOwned(p) ? OWN.SLOT : OWN.FOREIGN
}

/**
 * Разбор списка рабочих копий ({ p, … }) на лишние и чужие. Лишняя — slot, не нужная ни одному открытому эпику и не из
 * «оставить» (keep — имена в папке слотов). Чужие (outside, foreign) возвращаются, чтобы их можно было показать, но не
 * убирать; основная и служебные не попадают никуда.
 */
export function splitWorktrees(list, epics, { wtRoot, main, keep = [], isOwned = isOwnedWorktree }) {
  const live = new Set()
  for (const e of epics || []) {
    if (e.status === "closed" || e.repo) continue
    for (const s of e.slots || []) live.add(canonPath(path.join(wtRoot, s.slot)))
    if (e.orch && e.orch.path) live.add(canonPath(e.orch.path))
  }
  for (const k of keep || []) live.add(canonPath(path.join(wtRoot, k)))
  const extra = [], foreign = []
  for (const w of list) {
    const own = ownerOf(w.p, { wtRoot, main, isOwned })
    if (own === OWN.SLOT && !live.has(canonPath(w.p))) extra.push({ ...w, own })
    else if (own === OWN.OUTSIDE || own === OWN.FOREIGN) foreign.push({ ...w, own })
  }
  return { extra, foreign }
}
