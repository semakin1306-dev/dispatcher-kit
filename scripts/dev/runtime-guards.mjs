import { factory } from "./factory.mjs"
export function feature(name) {
  if (factory("proof") && ["audit","quality","attempts"].includes(name)) return true
  if (factory("routing") && ["route","routes","memory","attempts"].includes(name)) return true
  if (factory("sandbox") && ["isolate","attempts"].includes(name)) return true
  if (factory("xray") && ["index","audit"].includes(name)) return true
  const keys = (process.env.DASH_RELIABILITY || "").split(",")
  return keys.includes("1") || keys.includes(name) || (name === "attempts" && keys.includes("isolate"))
}

const allowed = new Set(("PATH HOME USER USERNAME USERPROFILE SHELL SYSTEMROOT WINDIR COMSPEC PATHEXT APPDATA LOCALAPPDATA TMP TEMP TMPDIR LANG TERM TZ "+
  "CODEX_HOME OPENAI_API_KEY OPENAI_BASE_URL HTTPS_PROXY HTTP_PROXY NO_PROXY ALL_PROXY SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS XDG_CONFIG_HOME").split(" "))
export function codexEnv(env) {
  return feature("isolate") ? Object.fromEntries(Object.entries(env).filter(([k]) => allowed.has(k.toUpperCase()) || /^LC_[A-Z]+$/.test(k))) : env
}
export function quotaHealth(q) {
  if (!q?.windows?.length) return "нет данных"
  if (q.stale) return "данные устарели"
  return q.windows.some(w => w.left <= 0) ? "лимит исчерпан" : "есть остаток"
}
