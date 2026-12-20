// Вложенная песочница Codex может запросить отдельное разрешение даже на cat.
// Разбираем только фиксированные формы чтения обычных файлов внутри уже защищённого слота.
import fs from "node:fs"
import path from "node:path"
import { privateFile } from "./audit-tree.mjs"

export function literalRead(root, command) {
  if (!root || typeof command !== "string" || command.length > 2000 || /[\r\n]/.test(command)) return false
  const wrapper = /^\/bin\/bash -lc (['"])(.+)\1$/.exec(command)
  const line = wrapper ? wrapper[2] : command
  if (wrapper && line.includes(wrapper[1])) return false
  const match = /^(?:cat(?: -n)?|head -n [1-9]\d{0,2}|tail -n [1-9]\d{0,2}|rg -n [a-zA-Z_][\w.]{0,80}) (.+)$/.exec(line)
  if (!match) return false
  const names = match[1].split(" ")
  if (names.length > 8) return false
  let bytes = 0
  try {
    return names.every(name => {
      const quoted = name.startsWith("'") && name.endsWith("'")
      const rel = quoted ? name.slice(1,-1) : name
      if (!/^[a-zA-Z0-9_.\[][\w./@\[\]-]*\.(?:md|ts|tsx|js|mjs|vue|go|css|py|rs)$/.test(rel) ||
          (!quoted && /[\[\]]/.test(rel)) || rel.split("/").some(part => !part || (part.startsWith(".") && part !== ".claude")) || privateFile(rel)) return false
      const file = path.resolve(root,rel)
      if (!file.startsWith(root + path.sep) || fs.realpathSync(file) !== file) return false
      const stat = fs.lstatSync(file)
      bytes += stat.size
      return stat.isFile() && stat.nlink === 1 && bytes <= 512 * 1024
    })
  } catch { return false }
}
