// Проверка живого дерева в отдельном потоке. Состав файлов и исключения
// задаёт диспетчерская. Никаких записей в рабочую папку или индекс.
import { parentPort, workerData } from "node:worker_threads"
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { matchAny } from "./path-globs.mjs"

export function scan({root,files,exclusions},index) {
    const real=fs.realpathSync(root)
    const sum=createHash("sha256")
    const scopes=exclusions.map(exclude=>({exclude,sum:createHash("sha256")}))
    const buffer=Buffer.allocUnsafe(128*1024)
    for (const f of [...new Set(files)].sort()) {
        if (!f || path.isAbsolute(f) || f.split("/").some(x=>!x || x===".." || x===".git"))
            throw Error("Недопустимый путь снимка")
        const src=path.join(real,f)
        let st
        try { st=fs.lstatSync(src) } catch (e) { if(e.code==="ENOENT") continue; throw e }
        if (!st.isFile() || fs.realpathSync.native(src)!==src) throw Error("Для снимка нужен обычный файл без ссылок: "+f)
        const hash=createHash("sha256")
        const fd=fs.openSync(src,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
        try {
            const opened=fs.fstatSync(fd)
            if (!opened.isFile() || opened.ino!==st.ino || opened.dev!==st.dev) throw Error("Файл изменился при открытии: "+f)
            for (;;) {
                const n=fs.readSync(fd,buffer,0,buffer.length,null)
                if (!n) break
                hash.update(buffer.subarray(0,n))
            }
        } finally { fs.closeSync(fd) }
        const line=JSON.stringify([f,!!(st.mode & 0o111),hash.digest("hex")])
        index?.set(f,line)
        sum.update(line)
        for (const scope of scopes) if (!matchAny(f,scope.exclude)) scope.sum.update(line)
    }
    return {content:sum.digest("hex"),hashes:scopes.map(s=>s.sum.digest("hex"))}
}
if (parentPort && workerData?.proofScan) parentPort.postMessage(scan(workerData))
