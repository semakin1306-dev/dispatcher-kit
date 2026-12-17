import assert from "node:assert/strict"
import { test } from "node:test"
import { childEnv, prepHelperEnv } from "./child-env.mjs"
import { onceEnv, runOnce, runtime } from "./index.mjs"

test("окружение роли: ключ провайдера не попадает обычной задаче или другому агенту", () => {
  const env = { Path: "bin", OPENAI_API_KEY: "test-only", CI: "1", UNKNOWN: "not-forwarded", LC_ALL: "C" }
  assert.deepEqual({ ...childEnv("job", { env }) }, { Path: "bin", CI: "1", LC_ALL: "C" })
  assert.deepEqual({ ...childEnv("agent", { runtime: "codex", env }) }, { Path: "bin", OPENAI_API_KEY: "test-only", LC_ALL: "C" })
  assert.equal(childEnv("agent", { runtime: "claude", env }).OPENAI_API_KEY, undefined)
})
test("секреты контроллера не проходят даже через явно заданные переменные", () => {
  const env = {
    PATH: "/bin", PROJ_FIXTURE: "allowed", dispatcher_secret_tag: "blocked",
    DISPATCHER_JOB_FORWARD_ENV: "PROJ_FIXTURE,dispatcher_secret_tag",
    DISPATCHER_AGENT_FORWARD_ENV: "PROJ_FIXTURE,dispatcher_secret_tag",
  }
  const extra = { FORCE_COLOR: "0", DiSpAtChEr_SeCrEt_Tag: "blocked" }
  assert.deepEqual({ ...childEnv("job", { env, extra }) }, { PATH: "/bin", PROJ_FIXTURE: "allowed", FORCE_COLOR: "0" })
  const acp = onceEnv(runtime("acp"), extra, env)
  assert.deepEqual({ ...acp }, { PATH: "/bin", PROJ_FIXTURE: "allowed", FORCE_COLOR: "0" })
})
test("без гарантии режима только для чтения разовый агент не запускается", async () => {
  const spawnFn = () => assert.fail("небезопасный запуск")
  for (const name of ["acp", "opencode", "claude"]) {
    const r = await runOnce({ prompt: "тест", readOnly: true, rt: runtime(name), spawnFn })
    assert.equal(r.ok, false)
    assert.match(r.err, /не обеспечивает/)
  }
  const rt = { ...runtime("codex"), onceCommand: () => ({ args: ["exec"], env: {} }) }
  assert.match((await runOnce({ prompt: "тест", rt, spawnFn })).err, /не подтверждает/)
})


test("только внутренний помощник получает проектный контекст; команда проекта его не наследует", () => {
  const env = { DISPATCHER_PROJECT: "project.json", DASH_DATA: "data", DISPATCHER_JOB_FORWARD_ENV: "EXPLICIT_FLAG", EXPLICIT_FLAG: "1" }
  const helper = prepHelperEnv({ env, extra: { DISPATCHER_SECRET_BOUNDARY_TEST: "fixture" } })
  assert.equal(helper.DISPATCHER_PROJECT, "project.json")
  assert.equal(helper.DASH_DATA, "data")
  assert.equal(Object.hasOwn(helper, "DISPATCHER_SECRET_BOUNDARY_TEST"), false)
  assert.deepEqual({ ...childEnv("job", { env: helper }) }, { EXPLICIT_FLAG: "1" })
})
