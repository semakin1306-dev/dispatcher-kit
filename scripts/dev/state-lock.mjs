import fs from "node:fs";
import path from "node:path";

const sleepWord = new Int32Array(new SharedArrayBuffer(4));

/** Межпроцессная блокировка на локальном диске. Чужой или брошенный lock автоматически не удаляется. */
export function withStateLock(file, run, { waitMs = 350 } = {}) {
    const lock = file + ".lock", end = Date.now() + waitMs;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let fd;
    for (;;) {
        try { fd = fs.openSync(lock, "wx", 0o600); break; }
        catch (e) {
            // Windows может вернуть EPERM, пока удаление предыдущей блокировки ещё завершается.
            if (e.code !== "EEXIST") {
                if (process.platform !== "win32" || e.code !== "EPERM") throw e;
                // При нулевом ожидании журнал сразу использует свой запасной сегмент.
                if (waitMs > 0 && Date.now() >= end) throw e;
            }
            if (Date.now() >= end) {
                const busy = new Error("Файл занят: " + path.basename(lock) + ". Повторите позже; брошенный lock требует сверки.");
                busy.code = "DISPATCHER_STATE_BUSY";
                throw busy;
            }
            Atomics.wait(sleepWord, 0, 0, Math.max(0, Math.min(20, end - Date.now())));
        }
    }
    try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + "\n");
        return run();
    }
    finally {
        try { fs.closeSync(fd); }
        finally { fs.unlinkSync(lock); }
    }
}
