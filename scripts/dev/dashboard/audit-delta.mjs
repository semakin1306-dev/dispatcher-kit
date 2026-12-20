// Сверяем две полные копии, включая новые файлы, удаления и отменённые правки.
import { execFile } from "node:child_process"
import path from "node:path"
import { promisify } from "node:util"
import { verifyCopy } from "./audit-tree.mjs"

const exec = promisify(execFile)
export async function snapshotDelta(current, before) {
    if (!/^[a-f0-9]{64}$/.test(before) || before === current.content ||
        path.basename(current.dir) !== current.content) return null
    const cwd = path.dirname(current.dir)
    try {
        await verifyCopy({dir:path.join(cwd,before),content:before})
        await exec("git", ["diff","--no-index","--no-ext-diff","--no-textconv","--no-renames","-U4","--",before,current.content],
            {cwd,timeout:30000,maxBuffer:2 ** 20})
    } catch (e) {
        if (e.code !== 1 || e.stderr || !e.stdout || e.stdout.includes("\ufffd") || /^Binary files /m.test(e.stdout)) return null
        // Убираем хеши каталогов только из заголовков, сохраняя строки исходного кода.
        return e.stdout.replace(/^(diff --git |--- |\+\+\+ ).*$/gm, line =>
            line.replace("a/"+before+"/","a/").replace("b/"+current.content+"/","b/"))
    }
    return null
}
