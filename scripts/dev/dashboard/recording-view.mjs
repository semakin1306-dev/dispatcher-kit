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
