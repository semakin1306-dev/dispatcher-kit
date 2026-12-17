// Совместимый минимум для дочерних процессов. По умолчанию окружение сервера не наследуется.
const keys = (s) => new Set(s.split(" "))
const base = keys(
  "PATH HOME USER LOGNAME USERNAME USERPROFILE HOMEDRIVE HOMEPATH SHELL SYSTEMROOT WINDIR COMSPEC PATHEXT " +
  "APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 TMP TEMP TMPDIR LANG LANGUAGE TERM TZ " +
  "XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS"
)
const proxy = keys("HTTP_PROXY HTTPS_PROXY NO_PROXY ALL_PROXY")
const provider = {
  claude: keys("ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL CLAUDE_CONFIG_DIR CLAUDE_CODE_OAUTH_TOKEN"),
  codex: keys("OPENAI_API_KEY OPENAI_BASE_URL CODEX_HOME"),
  acp: keys("DEEPSEEK_API_KEY POLZA_AI_API_KEY"),
  opencode: keys("OPENCODE_API_KEY OPENCODE_CONFIG OPENAI_API_KEY ANTHROPIC_API_KEY DEEPSEEK_API_KEY"),
}
const job = keys("CI GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL")
const transport = keys("SSH_AUTH_SOCK")
const forwardVar = { agent: "DISPATCHER_AGENT_FORWARD_ENV", job: "DISPATCHER_JOB_FORWARD_ENV", transport: "DISPATCHER_TRANSPORT_FORWARD_ENV" }
const notSecret = (key) => !/^DISPATCHER_SECRET_/i.test(key)
const isLocale = (k) => /^LC_[A-Z_]+$/.test(k)
const parseKeys = (s) => new Set(String(s || "").split(/[\s,]+/).filter(k => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).map(k => k.toUpperCase()))

/** extra: явно заданные параметры процесса; общий префикс секретов запрещён и для них. */
export function childEnv(role, { runtime = "", env = process.env, extra = {}, directNetwork = false } = {}) {
  const forward = parseKeys(env[forwardVar[role]])
  const safe = Object.create(null)
  for (const [k,v] of Object.entries(env)) {
    const u = k.toUpperCase()
    if (!notSecret(u) || v === undefined) continue
    const roleKey = role === "agent" ? Object.hasOwn(provider, runtime) && provider[runtime].has(u) || proxy.has(u) :
      role === "transport" ? transport.has(u) : job.has(u)
    if (base.has(u) || isLocale(u) || forward.has(u) || roleKey)
      safe[k] = v
  }
  for (const [k,v] of Object.entries(extra)) if (notSecret(k) && v !== undefined) safe[k] = v
  if (directNetwork) {
    for (const k of Object.keys(safe)) if (proxy.has(k.toUpperCase()) && k.toUpperCase() !== "NO_PROXY") delete safe[k]
    if (runtime === "acp" && env.DASH_ACP_PROXY) safe.HTTP_PROXY = safe.HTTPS_PROXY = env.DASH_ACP_PROXY
  }
  return safe
}


// Контекст диспетчерской нужен только собственному помощнику подготовки, не его проектным shell-командам.
const prepContext = keys(
  "DISPATCHER_PROJECT DISPATCHER_PROJECT_ID DISPATCHER_HOME DISPATCHER_MAIN DISPATCHER_WT DISPATCHER_BASH " +
  "DISPATCHER_SKILLS_DIR DISPATCHER_JOB_FORWARD_ENV DASH_DATA DASH_EPIC_FILE DASH_DRY NODE_TEST_CONTEXT SSH_AUTH_SOCK"
)
export function prepHelperEnv({ env = process.env, extra = {} } = {}) {
  const context = Object.fromEntries(Object.entries(env).filter(([k]) => prepContext.has(k.toUpperCase())))
  return childEnv("job", { env, extra: { ...context, ...extra } })
}
