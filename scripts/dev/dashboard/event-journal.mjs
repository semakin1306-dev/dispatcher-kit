import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { withStateLock } from "../state-lock.mjs";
import { writeAtomicSync } from "./store.mjs";

const DAY = 86400e3;
const writer = String(process.pid) + "-" + crypto.randomBytes(6).toString("hex");
const segmentDir = (file) => file + ".segments";
const segmentPattern = /^(\d+)-(epic|global)-(\d+)-[a-f0-9]{12}\.jsonl$/;
const busyReported = new Set();
const segmentNames = (names) => names.filter((name) => segmentPattern.test(name)).sort((a, b) => b.localeCompare(a));
const oldSegment = (name, cut, epicCut) => {
    const [, day, scope] = segmentPattern.exec(name);
    const end = (Number(day) + 1) * DAY;
    return end <= Math.floor(Date.now() / DAY) * DAY && end < (scope === "epic" && epicCut != null ? Math.min(cut, epicCut) : cut);
};

/** При занятом или брошенном lock сразу пишем в собственный сегмент, не задерживая диспетчерскую. */
export function appendEvent(file, record) {
    const line = JSON.stringify(record) + "\n";
    try {
        withStateLock(file, () => fs.appendFileSync(file, line, { mode: 0o600 }), { waitMs: 0 });
        busyReported.delete(file);
    } catch (e) {
        if (e.code !== "DISPATCHER_STATE_BUSY") throw e;
        const dir = segmentDir(file), day = Math.floor(Date.now() / DAY);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.appendFileSync(path.join(dir, day + "-" + (record.epic ? "epic" : "global") + "-" + writer + ".jsonl"), line, { mode: 0o600 });
        if (!busyReported.has(file)) {
            busyReported.add(file);
            console.warn("events.jsonl.lock занят: события сохраняются в сегментах. Если lock брошен, см. docs/recipes/epic-registry-recovery.md");
        }
    }
}

function namesSync(file) {
    try { return segmentNames(fs.readdirSync(segmentDir(file))); }
    catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

async function namesAsync(file) {
    try { return segmentNames(await fs.promises.readdir(segmentDir(file))); }
    catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

function tailSync(file, limit) {
    let fd;
    try {
        fd = fs.openSync(file, "r");
        const size = fs.fstatSync(fd).size, n = Math.min(size, limit), b = Buffer.alloc(n);
        const read = fs.readSync(fd, b, 0, n, size - n);
        return { text: b.subarray(0, read).toString("utf8"), read, single: n === size };
    } catch (e) {
        if (e.code === "ENOENT") return { text: "", read: 0, single: true };
        throw e;
    } finally { if (fd !== undefined) fs.closeSync(fd); }
}

async function tailAsync(file, limit) {
    let fd;
    try {
        fd = await fs.promises.open(file, "r");
        const { size } = await fd.stat(), n = Math.min(size, limit), b = Buffer.alloc(n);
        const { bytesRead } = await fd.read(b, 0, n, size - n);
        return { text: b.subarray(0, bytesRead).toString("utf8"), read: bytesRead, single: n === size };
    } catch (e) {
        if (e.code === "ENOENT") return { text: "", read: 0, single: true };
        throw e;
    } finally { if (fd) await fd.close(); }
}

const linesOf = ({ text, single }) => {
    // Считывание хвоста может начать строку с середины. Не отбрасываем целое событие, если оно влезло в лимит.
    const lines = text.split("\n");
    if (!single && !lines[0].startsWith("{")) lines.shift();
    return lines.filter(Boolean);
};
function decode(main, extra) {
    const rows = [];
    let bad = 0;
    for (const line of [...linesOf(main), ...extra.flatMap(linesOf)]) {
        try {
            const value = JSON.parse(line);
            if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("не объект");
            rows.push(value);
        } catch { bad++; }
    }
    if (extra.length) rows.sort((a, b) => Number(a.at || 0) - Number(b.at || 0));
    // Первичные показания остаются в журнале. Поправка связана с одним вызовом и его исходными счётчиками.
    const fixes = new Map(rows.filter(r=>r.type==="review.usage.corrected" && r.callId).map(r=>[r.callId,r]));
    if (fixes.size) for (const e of rows) {
        const f=fixes.get(e.callId);
        if (!f || e.type!=="agent.service" || e.runtime!=="codex" || !e.continued || (e.accounting && e.accounting.basis!=="unverified") ||
            e.jobId!==f.jobId || e.key!==f.key || e.purpose!==f.purpose || !f.turnId || e.cw) continue;
        const fields=["in","cr","out"];
        if (!fields.every(k=>e[k]===f.total?.[k] && Number.isSafeInteger(f.base?.[k]) && f.base[k]>=0 && f.base[k]<=e[k]) ||
            f.base.cr>f.base.in || e.cr-f.base.cr>e.in-f.base.in) continue;
        for (const k of fields) e[k]-=f.base[k];
        e.accounting={basis:"turn",turnId:f.turnId,calls:f.calls,base:f.base,total:f.total};
    }
    return { rows, bad };
}

/** До двух хвостов указанного размера: основной файл и отдельный бюджет для сегментов. */
export function readEventJournal(file, bytes = 8e6) {
    const main = tailSync(file, bytes), extra = [];
    let budget = bytes;
    for (const name of namesSync(file)) {
        if (budget <= 0) break;
        const t = tailSync(path.join(segmentDir(file), name), budget);
        if (!t.read) continue;
        budget -= t.read;
        extra.unshift(t);
    }
    return decode(main, extra);
}

export async function readEventJournalAsync(file, bytes = 8e6) {
    const [main, names] = await Promise.all([tailAsync(file, bytes), namesAsync(file)]), extra = [];
    let budget = bytes;
    for (const name of names) {
        if (budget <= 0) break;
        const t = await tailAsync(path.join(segmentDir(file), name), budget);
        if (!t.read) continue;
        budget -= t.read;
        extra.unshift(t);
    }
    return decode(main, extra);
}

/** Основной файл заменяется под блокировкой; сегменты только дописываются до конца суток и потом удаляются целиком. */
export function trimJsonl(file, cut, { epicCut = null } = {}) {
    for (const name of namesSync(file)) {
        if (!oldSegment(name, cut, epicCut)) continue;
        try { fs.unlinkSync(path.join(segmentDir(file), name)); }
        catch (e) { if (e.code !== "ENOENT") throw e; }
    }
    return withStateLock(file, () => {
        let text;
        try { text = fs.readFileSync(file, "utf8"); }
        catch (e) { if (e.code === "ENOENT") return { dropped: 0, kept: 0 }; throw e; }
        const at = (l) => { try { const o = JSON.parse(l); return { t: Number(o.at) || null, ep: !!o.epic }; } catch { return { t: null, ep: false }; } };
        const lines = text.split("\n").filter(Boolean);
        const keep = lines.filter((l) => {
            const { t, ep } = at(l);
            return t == null || t >= (ep && epicCut != null ? Math.min(cut, epicCut) : cut);
        });
        if (keep.length === lines.length) return { dropped: 0, kept: lines.length };
        writeAtomicSync(file, keep.length ? keep.join("\n") + "\n" : "");
        return { dropped: lines.length - keep.length, kept: keep.length };
    }, { waitMs: 0 });
}
