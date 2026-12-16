// Отдельный переключатель для установок, где уже включены опыты v0.7.
import fs from "node:fs"
import path from "node:path"
export const factory = key => {
  const keys = (process.env.DASH_FACTORY || "").split(",").map(x => x.trim())
  return keys.includes("1") || keys.includes(key)
}

export function mask(text) {
  return String(text)
    .replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/g,"[закрытый ключ]")
    .replace(/(https?:\/\/)[^\s/@]+@/gi,"$1***@")
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{10,}/g,"***")
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi,"Bearer ***")
    .replace(/((?:[\w-]{0,80}(?:password|passwd|secret|token|api[_-]?key)|authorization)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi,"$1***")
}
export function scrub(value) {
  if (typeof value === "string") return mask(value)
  if (Array.isArray(value)) return value.map(scrub)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v]) =>
    [k,/(?:password|passwd|secret|token|api[_-]?key|authorization)$/i.test(k) ? "***" : scrub(v)]))
  return value
}
// Секрет может пересекать границу порций stdout. Сверхдлинную строку не пишем по частям.
export function safeLines(write) {
  let buf = "", skip = false, pem = false
  function line(s) {
    if (/-----BEGIN .*PRIVATE KEY-----/.test(s)) pem = true
    if (!skip) write(pem ? "[закрытый ключ]\n" : mask(s))
    if (/-----END .*PRIVATE KEY-----/.test(s)) pem = false
    skip = false
  }
  return chunk => {
    buf += chunk ?? ""
    let i
    while ((i = buf.indexOf("\n")) >= 0) { line(buf.slice(0,i+1)); buf = buf.slice(i+1) }
    if (buf.length > 262144) { if (!skip) write("[слишком длинная строка]\n"); skip = true; buf = "" }
    if (chunk == null && buf) { line(buf); buf = "" }
  }
}

export function diskState(dir,need=0,stat=fs.statfsSync) {
  const min = Number(process.env.DASH_MIN_FREE_MB || 1024)
  try {
    let at = path.resolve(dir)
    while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at)
    const s = stat(at)
    const free = Math.floor(s.bavail*s.bsize/1048576), required = Math.ceil(need/1048576)+min
    if (!Number.isFinite(required) || min < 1 || !Number.isFinite(free)) throw Error("Нет порога")
    return {free,required,ok:free >= required}
  } catch { return {ok:false,free:null,required:null} }
}
export function diskGate(dir,need=0) {
  if (!factory("disk")) return
  const d = diskState(dir,need)
  if (!d.ok) throw Error(d.free == null ? "Не удалось проверить диск" : "Мало места на диске, свободно "+d.free+" МиБ, требуется "+d.required+" МиБ")
}
