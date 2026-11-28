// split-rules.mjs — чистые правила деления задачи по машинам (шардирование): длительности сьютов из журнала прогона,
// число частей, корзины равной длительности, число процессов задачи на машине. Исполнитель — split.mjs.
//
// Задача делится, если в конфиге у неё есть `split` (project.mjs): mode "files" — файлы спек (из ввода-шаблона или из
// каталога) раскладываются по корзинам равной ожидаемой длительности; mode "shard" — встроенное деление раннера
// (vitest --shard=i/n): части получают DISPATCHER_SHARD=i/n и DISPATCHER_SHARD_ARG=--shard=i/n.

/** Длительность сьюта в строке журнала по умолчанию — jest: «PASS путь (12.3 s)», сводка jest-batch: «PASS путь  5 ✓ · 12с». */
export const DEFAULT_TIME_RE = String.raw`^\s*(?:PASS|FAIL)\s+(\S+)\s.*?(?:\((\d+(?:\.\d+)?)\s*s\)|·\s*(\d+(?:\.\d+)?)\s*с)\s*$`;

/** Журнал прогона → { файл: секунды } (последний замер сьюта в журнале). Имя — как в журнале (обычно путь от папки задачи). */
export function parseSuiteTimes(text, reSrc = DEFAULT_TIME_RE) {
    const re = new RegExp(reSrc), out = {};
    for (const line of String(text || "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
        const m = re.exec(line);
        if (!m)
            continue;
        const sec = Number(m[2] || m[3]);
        if (m[1] && Number.isFinite(sec))
            out[m[1]] = sec;
    }
    return out;
}

const base = (f) => String(f || "").replace(/\\/g, "/").split("/").pop();

/** Ожидаемая длительность файла: замер по пути, затем по имени файла; нет — средняя по известным (или dflt). */
export function timeOf(file, times = {}, avg = 0) {
    if (times[file] != null)
        return times[file];
    const b = base(file);
    for (const [k, v] of Object.entries(times))
        if (base(k) === b)
            return v;
    return avg;
}

export const avgTime = (times = {}, dflt = 10) => {
    const v = Object.values(times).filter((x) => Number.isFinite(x) && x > 0);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : dflt;
};

/**
 * Корзины равной длительности (жадно: самый долгий файл — в самую лёгкую корзину). → [{ files, sec }], без пустых;
 * порядок файлов в корзине — по имени (ввод части стабилен).
 */
export function bucketize(files, times = {}, k = 2) {
    const avg = avgTime(times);
    const list = [...new Set(files)].map((f) => ({ f, s: timeOf(f, times, avg) })).sort((a, b) => b.s - a.s || (a.f < b.f ? -1 : 1));
    const n = Math.max(1, Math.min(k, list.length)), bins = Array.from({ length: n }, () => ({ files: [], sec: 0 }));
    for (const x of list) {
        const b = bins.reduce((m, y) => (y.sec < m.sec ? y : m), bins[0]);
        b.files.push(x.f);
        b.sec += x.s;
    }
    return bins.filter((b) => b.files.length).map((b) => ({ files: b.files.sort(), sec: Math.round(b.sec) }));
}

/**
 * Делить ли и на сколько частей → { parts, why }. parts < 2 — не делить. places — сколько машин могут взять задачу
 * (своя дорожка, на связи); короче minSec или меньше minFiles файлов — не делить; каждой части — не меньше половины порога.
 */
export function splitCount({ files = 0, sec = 0, places = 1, minFiles = 6, minSec = 120, maxParts = 4, mode = "files" } = {}) {
    if (places < 2)
        return { parts: 1, why: "задачу может взять одна машина" };
    if (mode === "files" && files < minFiles)
        return { parts: 1, why: "файлов " + files + " — меньше порога " + minFiles };
    if (sec < minSec)
        return { parts: 1, why: "ожидается " + Math.round(sec) + " с — меньше порога " + minSec + " с" };
    const byTime = Math.max(1, Math.floor(sec / Math.max(1, minSec / 2)));
    const byFiles = mode === "files" ? Math.max(1, Math.floor(files / Math.max(1, Math.ceil(minFiles / 2)))) : Infinity;
    const parts = Math.max(1, Math.min(places, maxParts, byTime, byFiles));
    return { parts, why: parts > 1 ? "ожидается " + Math.round(sec) + " с, файлов " + files + ": частей " + parts : "делить не на что" };
}

/**
 * Число процессов задачи на машине (переменная machines.<id>.procs.env): задача на машине одна, а мест свободно ещё —
 * их память отдаётся ей: per × (свободных мест + своё), не больше max. Не одна — переменная не ставится (умолчание машины).
 */
export function procsFor({ cfg, places = 1, busy = 1 } = {}) {
    if (!cfg || !cfg.env || busy > 1)
        return null;
    const v = Math.min(cfg.max || 1, Math.max(1, (cfg.per || 1) * Math.max(1, places)));
    return v > (cfg.per || 1) ? { [cfg.env]: String(v) } : null;
}
