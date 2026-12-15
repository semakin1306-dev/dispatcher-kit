// Исправление одной волны и только следующих за ней автоматических слияний staging.
// node reword-chain.mjs <папка> <ветка> <полный SHA первого> <полный SHA вершины> <откуда> <куда> --dry-run|--apply
// Публикацией управляет git rebase. Каждая подпись проходит обычный git commit с хуками.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { gitDirOf, writeSlotWave, slotWave } from "./commit-msg.mjs"

const script = fileURLToPath(import.meta.url)
const [dir, branch, first, tip, from, to, mode] = process.argv.slice(2)
const check = (v, msg) => { if (!v) throw Error(msg) }
const sha = v => /^[a-f0-9]{40}$/.test(v)
const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" }
for (const k of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) delete env[k]
const run = (args, opts = {}) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", ...opts })
const git = (...args) => run(args).trimEnd()
const raw = id => run(["cat-file", "commit", id])
const ref = "refs/heads/" + branch
const staging = "refs/heads/staging"
const clean = () => check(!git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"), "Грязный индекс или дерево")
const verifyHook = () => {
  const hooks = path.join(gitDirOf(dir), "dispatcher-hooks")
  check(path.resolve(dir, git("rev-parse", "--git-path", "hooks")) === hooks, "Нужны штатные хуки слота")
  const hook = path.join(hooks, "commit-msg")
  fs.accessSync(hook, fs.constants.X_OK)
  check(fs.readFileSync(hook, "utf8").includes("/commit-msg.mjs"), "Не найден хук диспетчерской")
}
function read(id) {
  const text = raw(id)
  const [head, ...parts] = text.split("\n\n")
  const msg = parts.join("\n\n")
  check(/^tree [a-f0-9]{40}(?:\nparent [a-f0-9]{40}){1,2}\nauthor [^\n]+\ncommitter [^\n]+$/.test(head), "Нестандартные заголовки " + id)
  const parents = [...head.matchAll(/^parent (.+)$/gm)].map(m => m[1])
  check(msg.endsWith("\n\nWave: " + from + "\n") && msg.match(/^\s*Wave:/gim)?.length === 1, "Неверная исходная волна " + id)
  const identity = role => {
    const line = head.split("\n").find(x => x.startsWith(role + " "))
    const [, name, email, date] = line.match(/^\w+ (.+) <([^>]+)> (\d+ [+-]\d+)$/)
    const key = "GIT_" + role.toUpperCase()
    return { [key + "_NAME"]: name, [key + "_EMAIL"]: email, [key + "_DATE"]: date }
  }
  return { id, head, parents, msg: msg.slice(0, -from.length - 1) + to + "\n", identity: { ...identity("author"), ...identity("committer") } }
}
function plan() {
  check(/^dev\/tr-[a-z0-9-]+$/.test(branch) && sha(first) && sha(tip), "Нужны ветка поезда и полные SHA")
  check([from, to].every(w => /^WV-\d{4}$/.test(w)) && from !== to, "Укажите две разные волны")
  check(git("rev-parse", ref) === tip, "Вершина изменилась")
  check(!git("for-each-ref", "--contains", first, "--format=%(refname)", "refs/remotes"), "Есть опубликованный коммит")
  const ids = git("rev-list", "--reverse", "--first-parent", staging + ".." + tip).split("\n")
  check(ids[0] === first && ids.at(-1) === tip && +git("rev-list", "--count", staging + ".." + tip) === ids.length, "Не совпала невлитая цепочка")
  const chain = ids.map(read)
  check(chain[0].parents.length === 1, "Первый коммит должен быть обычным")
  let base = chain[0].parents[0]
  git("merge-base", "--is-ancestor", base, staging)
  for (const [i, c] of chain.entries()) {
    if (!i) continue
    const [prev, ext] = c.parents
    check(prev === ids[i - 1] && ext && ext !== base && c.msg === "Merge branch 'staging' into " + branch + "\n\nWave: " + to + "\n", "Не автослияние staging")
    git("merge-base", "--is-ancestor", base, ext)
    git("merge-base", "--is-ancestor", ext, staging)
    base = ext
  }
  verifyHook()
  clean()
  return chain
}
function verify(chain, newTip) {
  let id = newTip
  for (let i = chain.length - 1; i >= 0; --i) {
    const c = chain[i], parent = git("rev-parse", id + "^1")
    const expected = i ? c.head.replace("parent " + c.parents[0], "parent " + parent) : c.head
    check(raw(id) === expected + "\n\n" + c.msg, "Нарушена структура или подпись " + c.id)
    id = parent
  }
  clean()
}
function replay(chain) {
  const gd = gitDirOf(dir)
  check(fs.existsSync(path.join(gd, "rebase-merge")) && !git("branch", "--show-current"), "Нужен промежуточный HEAD rebase")
  check(git("rev-parse", "HEAD") === chain[0].parents[0], "Сменилось основание")
  for (const [i, c] of chain.entries()) {
    check(slotWave(gd).cur === to, "Изменилась волна хука")
    if (i) git("merge", "--no-ff", "--no-commit", c.parents[1])
    else git("cherry-pick", "--no-commit", c.id)
    check(git("write-tree") === c.head.split("\n")[0].slice(5), "Не совпало дерево " + c.id)
    run(["commit", "--cleanup=verbatim", "-F", "-"], { input: c.msg, env: { ...env, ...c.identity } })
  }
  verify(chain, "HEAD")
  plan()
  check(slotWave(gd).cur === to, "Сменилась привязка")
}
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
function main() {
  if (mode === "--todo") {
    const todo = process.argv[9]
    check(path.resolve(todo) === path.join(gitDirOf(dir), "rebase-merge", "git-rebase-todo"), "Чужой план rebase")
    fs.writeFileSync(todo, "exec " + process.env.DK_WAVE_REPLAY + "\n")
    return
  }
  const chain = plan()
  if (mode === "--replay") return replay(chain)
  check(mode === "--dry-run" || mode === "--apply", "Укажите --dry-run или --apply")
  check(git("symbolic-ref", "HEAD") === ref, "Открыта другая ветка")
  const gd = gitDirOf(dir), old = slotWave(gd)
  check([from, to].includes(old.cur) && old.allowed.every(w => [from, to].includes(w)), "Хук другой волны")
  for (const file of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "index.lock"])
    check(!fs.existsSync(path.join(gd, file)), "Занято: " + file)
  for (const c of chain) console.log(c.id, c.head.split("\n")[0], c.parents.join(" "), from, "→", to)
  if (mode === "--dry-run") return
  const backup = "backup/wave-" + tip + "-" + Date.now()
  git("tag", backup, tip)
  console.log("Резервная метка", backup)
  const cmd = [process.execPath, script, path.resolve(dir), branch, first, tip, from, to].map(quote).join(" ")
  try {
    writeSlotWave(dir, { cur: to })
    plan()
    check(git("symbolic-ref", "HEAD") === ref, "Сменилась ветка")
    const args = ["rebase", "--interactive", "--verify", "--force-rebase", "--no-update-refs", "--no-autostash", "--no-autosquash", "--no-fork-point", chain[0].parents[0]]
    run(args, { env: { ...env, GIT_SEQUENCE_EDITOR: cmd + " --todo", DK_WAVE_REPLAY: cmd + " --replay" }, stdio: "inherit" })
    check(git("symbolic-ref", "HEAD") === ref && slotWave(gd).cur === to, "Проверьте ветку и привязку")
    verify(chain, "HEAD")
    console.log("Проверено", git("rev-parse", "HEAD"))
  } catch (e) {
    if (git("rev-parse", ref) === tip && slotWave(gd).cur === to) writeSlotWave(dir, old)
    console.error("Проверьте git status. При остановке rebase отмените его через git rebase --abort.")
    throw e
  }
}
main()
