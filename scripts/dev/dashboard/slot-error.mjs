import { mask } from "../factory.mjs"
import { cleanLines, guardReason } from "./digest.mjs"

// В сводке Jest часто остаётся только expect(...). Забираем обе стороны
// сравнения до обрезки, в том числе если между ними много одинаковых полей.
function comparison(lines) {
  const start = lines.findIndex(l => /^\s*-?\s*Expected(?:\s|:)/i.test(l))
  if (start < 0) return ""
  const part = lines.slice(start, start + 80)
  const end = part.findIndex((l,i) => i && /^\s*(?:at |>|FAIL |[-+]?\s*Expected\b)/.test(l))
  const diff = part.slice(0, end < 0 ? part.length : end)
  const side = sign => diff.filter(l => l.trimStart().startsWith(sign)).slice(0,3)
  const rows = [...side("-"), ...side("+")]
  if (!rows.length) return diff.slice(0,4).join("\n").slice(0,700)
  return rows.map(l => l.trim().slice(0,150)).join("\n")
}

export function slotError(raw, summary, limit = 2000) {
  const lines = cleanLines(mask(raw))
  const excerpt = mask(summary).split("\n").filter(l => !/⤷ Полный лог|dash-log\.mjs|SECURITY_OVERRIDE/.test(l)).join("\n")
  const detail = guardReason(lines) || comparison(lines)
  return [detail && !excerpt.includes(detail) ? detail : "", excerpt].filter(Boolean).join("\n").slice(0,limit)
}
