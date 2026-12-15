import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync, spawnSync } from "node:child_process"
import { installSlotHooks, slotWave, gitDirOf } from "./commit-msg.mjs"
const script = fileURLToPath(new URL("./reword-chain.mjs", import.meta.url))
const branch = "dev/tr-demo", from = "WV-0052", to = "WV-0051"
function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wave-"))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const main = path.join(tmp, "main"), dir = path.join(tmp, "slot")
  fs.mkdirSync(main)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, "empty"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "a", GIT_COMMITTER_NAME: "b" }
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = "t@example.com"
  for (const k of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) delete env[k]
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trimEnd()
  const g = (...args) => git(dir, ...args)
  function add(cwd, name) {
    fs.writeFileSync(path.join(cwd, name), name)
    git(cwd, "add", name)
    git(cwd, "commit", "-qm", name)
  }
  git(main, "init", "-qb", "staging")
  add(main, "base")
  git(main, "worktree", "add", "-qb", branch, dir, "staging")
  installSlotHooks(dir, { wave: from })
  add(dir, "first")
  const first = g("rev-parse", "HEAD")
  for (const n of ["second", "third", "fourth"]) {
    add(main, n)
    g("merge", "--no-ff", "-qm", "Merge branch 'staging' into " + branch + "\n\nWave: " + from, "staging")
  }
  const tip = g("rev-parse", "HEAD")
  const run = (mode, top = tip) => spawnSync(process.execPath, [script, dir, branch, first, top, from, to, mode], { env, encoding: "utf8" })
  return { dir, g, run, first, tip, main, add, wave: () => slotWave(gitDirOf(dir)).cur }
}
test("три слияния со staging, неизменные деревья, родители и подписи, резервная метка", t => {
  const { g, run, tip, wave } = setup(t)
  const before = g("log", "--first-parent", "--format=%T %an %cn %B", "staging..HEAD")
  const parents = () => g("rev-parse", "HEAD^2", "HEAD^1^2", "HEAD~2^2", "HEAD~4", "staging")
  const ext = parents()
  const dry = run("--dry-run")
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(g("rev-parse", "HEAD"), tip)
  assert.equal(wave(), from)
  assert.equal(g("tag"), "")
  const res = run("--apply")
  assert.equal(res.status, 0, res.stderr)
  assert.equal(g("log", "--first-parent", "--format=%T %an %cn %B", "staging..HEAD"), before.replaceAll(from, to))
  assert.equal(g("rev-parse", g("tag")), tip)
  assert.equal(parents(), ext)
  assert.equal(wave(), to)
  assert.equal(g("status", "--porcelain"), "")
})
test("отказ до резервной метки при изменении дерева, вершины, публикации или обычном потомке", t => {
  const { g, run, dir, add, wave, tip } = setup(t)
  const bad = (re, top) => {
    const res = run("--apply", top)
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, re)
    assert.equal(g("tag"), "")
    assert.equal(wave(), from)
  }
  fs.writeFileSync(path.join(dir, "dirty"), "x")
  bad(/Грязный/)
  fs.unlinkSync(path.join(dir, "dirty"))
  g("fetch", "-q", ".", "HEAD:refs/remotes/demo/test")
  bad(/опубликованный/)
  g("branch", "-r", "-d", "demo/test")
  assert.equal(g("rev-parse", "HEAD"), tip)
  add(dir, "extra")
  bad(/Вершина изменилась/)
  bad(/Не автослияние/, g("rev-parse", "HEAD"))
})
test("отказ хука не публикует переписанную цепочку", t => {
  const { main, g, run, tip, wave } = setup(t)
  fs.writeFileSync(path.join(main, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho veto >&2\nexit 1\n", { mode: 0o755 })
  const res = run("--apply")
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /veto/)
  assert.equal(g("rev-parse", branch), tip)
  assert.equal(wave(), from)
  g("rebase", "--abort")
  assert.equal(g("rev-parse", "HEAD"), tip)
})
