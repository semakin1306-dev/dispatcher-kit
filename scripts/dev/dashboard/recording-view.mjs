import { writeAtomicSync } from "./store.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

// Playwright пишет черновики раньше, чем завершается обработка видео.
export function recordingBusy(jobs, dir) {
    return (jobs || []).some(j => j.accRecord && ["running","waiting"].includes(j.status)
        && path.resolve(j.accRecord) === path.resolve(dir));
}

export function videoCaption(item, caption) {
    const text = String(caption || item.auto?.title || item.todo || item.expect || item.id || "")
        .replace(/^(?:\s*\[[^\]]+\])+\s*/, "").replace(/\s+/g," ").trim();
    const first = text.split(/[.!?]\s/)[0].replace(/[.]$/, "");
    if (first.length <= 78) return first;
    return first.slice(0, 76).replace(/\s+\S*$/, "").replace(/[,.:]$/, "") + "…";
}

// Имя video.webm повторяется в каждой папке. Сопоставляем весь путь внутри волны.
export function recordingKey(file, wave) {
    const parts = file.split(/[\\/]/);
    const index = parts.lastIndexOf(wave);
    return parts.slice(index >= 0 ? index + 1 : 0).join("/");
}

// У теста API может быть трасса без единого кадра. При опросе панели повторно архив не читаем.
const indexes = new Map();
export function frameNames(zip) {
    try {
        const { mtimeMs, size } = fs.statSync(zip);
        const cached = indexes.get(zip);
        if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.frames;
        const result = spawnSync("unzip", ["-l", zip], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 5000 });
        if (result.status !== 0) return [];
        const time = name => Number(name.match(/-(\d+)\.jpeg$/)?.[1] || 0);
        const frames = (result.stdout.match(/resources\/page@[\w-]+\.jpeg/g) || []).sort((a, b) => time(a) - time(b));
        if (indexes.size >= 256) indexes.delete(indexes.keys().next().value);
        indexes.set(zip, { mtimeMs, size, frames });
        return frames;
    } catch { return []; }
}

// Из трассы сохраняем только признак входа, без адресов и содержимого страницы.
export function loginScreen(trace) {
    let last = "";
    for (const line of trace.split("\n")) {
        if (!line.includes("frameUrl")) continue;
        try {
            const snap = JSON.parse(line).snapshot;
            if (snap?.isMainFrame && /^https?:/.test(snap.frameUrl)) last = new URL(snap.frameUrl).pathname;
        } catch { /* неполная строка трассы */ }
    }
    return /\/(?:auth|login|sign-in|signin)(?:\/|$)/i.test(last);
}

const loginCache = new Map();
export function loginRecording(dir) {
    const zip = path.join(dir, "trace.zip");
    try {
        const { mtimeMs, size } = fs.statSync(zip);
        const cached = loginCache.get(zip);
        if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.login;
        const trace = spawnSync("unzip", ["-p", zip, "*.trace"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 5000 });
        const login = trace.status === 0 && loginScreen(trace.stdout);
        if (loginCache.size >= 512) loginCache.delete(loginCache.keys().next().value);
        loginCache.set(zip, { mtimeMs, size, login });
        return login;
    } catch { return false; }
}

// testInfo.attach({body}) оставляет PNG внутри JSON. Имя из отчёта служит только подписью.
export function visualAttachments(report, dir) {
    const out = [];
    function visit(suite) {
        for (const spec of suite.specs || []) {
            const id = /\[кадр (i\d+[a-z]?)\]/i.exec(spec.title)?.[1];
            const source = /\[(i\d+[a-z]?)\]/i.exec(spec.title)?.[1];
            if (!id || !source) continue;
            for (const test of spec.tests || []) {
                const result = test.results?.at(-1);
                if (result?.status !== "passed") continue;
                for (const a of result.attachments || []) {
                    if (a.contentType !== "image/png" || typeof a.body !== "string" || a.body.length > 12e6 || out.length >= 24) continue;
                    const image = Buffer.from(a.body, "base64");
                    if (image.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") continue;
                    const name = ".frame-" + createHash("sha256").update(image).digest("hex") + ".png";
                    const file = path.join(dir, name);
                    if (!fs.existsSync(file)) writeAtomicSync(file, image, { mode: 0o600 });
                    if (!out.some(r => r.id === id && r.file === file && r.source === source))
                        out.push({ id, source, file, name, label: String(a.name || "").slice(0, 80) });
                }
            }
        }
        for (const sub of suite.suites || []) visit(sub);
    }
    visit(report);
    return out;
}
