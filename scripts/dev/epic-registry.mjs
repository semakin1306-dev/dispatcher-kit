import crypto from "node:crypto";
import fs from "node:fs";
import { withStateLock } from "./state-lock.mjs";
import { writeAtomicSync } from "./dashboard/store.mjs";

const bytesOf = (file) => {
    try { return fs.readFileSync(file); }
    catch (e) { if (e.code === "ENOENT") return null; throw e; }
};
const fingerprint = (bytes) => bytes === null ? null : crypto.createHash("sha256").update(bytes).digest("hex");
const empty = () => ({ active: null, epics: [] });
const encode = (reg) => JSON.stringify(reg, null, 2) + "\n";
const stale = (message) => Object.assign(new Error(message), { code: "DISPATCHER_STATE_STALE" });

/** Проверять исходный снимок внутри блокировки, прежде чем трогать реестр или связанные файлы. */
export function epicRegistry(file) {
    const loaded = new WeakMap(), pendingFile = file + ".pending";
    const pending = () => {
        const bytes = bytesOf(pendingFile);
        return bytes === null ? null : JSON.parse(bytes.toString("utf8"));
    };
    const verified = (bytes) => {
        if (bytes === null) return empty();
        try {
            const reg = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
            if (!reg || !Array.isArray(reg.epics)) throw new Error("нет списка эпиков");
            return reg;
        } catch (e) {
            throw new Error("Реестр эпиков не читается; исходный файл оставлен без изменений: " + e.message, { cause: e });
        }
    };
    function load() {
        const bytes = bytesOf(file), reg = verified(bytes);
        loaded.set(reg, fingerprint(bytes));
        return reg;
    }
    function clearCompleted(current) {
        const p = pending();
        if (!p) return;
        if (p.before !== p.after && p.after === current) { fs.unlinkSync(pendingFile); return; }
        throw stale("Незавершённая операция реестра: " + p.label + ". Проверьте Git и файлы; см. registry-status.");
    }
    function save(reg, { label = "", beforeWrite = null } = {}) {
        if (!loaded.has(reg)) throw stale("Реестр надо загрузить перед изменением.");
        return withStateLock(file, () => {
            const raw = bytesOf(file), current = fingerprint(raw);
            if (loaded.get(reg) !== current) throw stale("Реестр изменился в другом процессе. Перечитайте и повторите команду.");
            clearCompleted(current);
            const next = encode(reg), after = fingerprint(next);
            if (beforeWrite) {
                if (!label || after === current) throw new Error("Для операции с файлами нужны описание и изменение реестра.");
                writeAtomicSync(pendingFile, encode({ label, before: current, after, at: new Date().toISOString() }), { mode: 0o600 });
                beforeWrite();
            }
            if (raw !== null) writeAtomicSync(file + ".prev", raw);
            writeAtomicSync(file, next);
            loaded.set(reg, after);
            if (beforeWrite) fs.unlinkSync(pendingFile);
        });
    }
    function status() {
        const p = pending();
        const lock = bytesOf(file + ".lock");
        return { pending: p, committed: !!p && p.before !== p.after && p.after === fingerprint(bytesOf(file)), lock: lock?.toString().trim() || null };
    }
    /** Только после ручной сверки. Данные реестра и Git не изменяются. */
    function acknowledge() {
        return withStateLock(file, () => {
            const p = pending();
            if (!p) return false;
            fs.unlinkSync(pendingFile);
            return true;
        });
    }
    return { load, save, status, acknowledge };
}
