// blast.mjs — радиус правки волны: сколько областей и файлов задето, есть ли сквозной путь (packages/**) и какие
// сьюты надо прогнать целиком. Узкая правка проверяется регрессом по тронутым путям; широкая — полным набором сьютов
// проекта: правка через общий пакет задевает всех, кто его импортирует, и «соседи по области» этого не покажут.
//
// Пороги (по умолчанию): 4 области, 60 файлов, `packages/**` — сквозной путь. Переопределяются окружением
// DASH_BLAST_AREAS / DASH_BLAST_FILES и ключом проекта `blast` (project.mjs необязателен: без ключа — эти значения).
import { PROJECT } from "../slots.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { branchChanges } from "./changes.mjs";

/** Сквозные пути: правка в них видна всем областям. */
export const BLAST_CROSS = ["packages/**"];
export const BLAST_AREAS = Number(process.env.DASH_BLAST_AREAS) || 4;
export const BLAST_FILES = Number(process.env.DASH_BLAST_FILES) || 60;

/** Простой glob: `**` — любые папки, `*` — любые знаки внутри имени. Пути сравниваются через `/`. */
export function globHit(file, pattern) {
    const f = String(file || "").replace(/\\/g, "/");
    const p = String(pattern || "").replace(/\\/g, "/");
    const rx = p
        .split("**")
        .map((part) => part.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
        .join(".*");
    return new RegExp("^" + rx + "$").test(f);
}

const taskIds = (areas) => [...new Set(Object.values(areas).flatMap((a) => a.tasks || []))];

/**
 * Радиус правки: files — пути правки (любые написания), areas — области проекта.
 * → { files, count, areas: [id], cross: [путь], wide, why, suites }.
 * suites — задачи сьютов: у широкой правки все задачи областей (полный набор), у узкой — задачи задетых областей.
 */
export function blastRadius(files, { areas = PROJECT.areas, limits = {} } = {}) {
    const list = [...new Set((files || []).map((f) => String(f || "").replace(/\\/g, "/").trim()).filter(Boolean))];
    const cross = [...new Set(BLAST_CROSS)].filter((p) => list.some((f) => globHit(f, p)));
    const hit = Object.values(areas).filter((a) => list.some((f) => (a.paths || []).some((p) => globHit(f, p))));
    const maxAreas = Number(limits.areas) || BLAST_AREAS;
    const maxFiles = Number(limits.files) || BLAST_FILES;
    const why = [];
    if (hit.length > maxAreas)
        why.push("областей " + hit.length + " > " + maxAreas);
    if (list.length > maxFiles)
        why.push("файлов " + list.length + " > " + maxFiles);
    if (cross.length)
        why.push("сквозной путь: " + cross.join(", "));
    const wide = why.length > 0;
    return {
        files: list,
        count: list.length,
        areas: hit.map((a) => a.id),
        cross,
        wide,
        why: wide ? why.join("; ") : "",
        suites: wide ? taskIds(areas) : [...new Set(hit.flatMap((a) => a.tasks || []))],
    };
}

/** Радиус по ветке слота: правка против staging (committed + незакоммиченные файлы не считаются — вливают коммиты). */
export async function blastOf(cwd, opt = {}) {
    const changed = await branchChanges(cwd);
    const b = blastRadius(changed.map((x) => x.path), opt);
    const add = changed.reduce((n, x) => n + (x.add || 0), 0);
    const del = changed.reduce((n, x) => n + (x.del || 0), 0);
    return { ...b, diff: { add, del, files: changed.length } };
}

/** Строка отчёта для ленты, журнала и карточки. */
export const blastText = (b) =>
    (b.wide ? "широкий радиус: " + b.why : "узкий радиус") +
    " · областей " + b.areas.length + " · файлов " + b.count +
    (b.diff ? " · +" + b.diff.add + "/−" + b.diff.del : "") +
    (b.suites.length ? " · сьюты: " + b.suites.join(", ") : "");

// ───────────────────────────── CLI ─────────────────────────────
// node scripts/dev/blast.mjs [--dir <папка слота>] [--json]
const isMain = () => {
    const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
    return !!entry && import.meta.url === pathToFileURL(entry).href;
};
if (isMain()) {
    const args = process.argv.slice(2);
    const dir = (() => {
        const i = args.indexOf("--dir");
        return i >= 0 && args[i + 1] ? args[i + 1] : process.cwd();
    })();
    const b = await blastOf(dir).catch((e) => ({ error: e.message }));
    if (b.error) {
        console.error("радиус не посчитан: " + b.error);
        process.exit(2);
    }
    if (args.includes("--json"))
        console.log(JSON.stringify(b, null, 1));
    else {
        console.log(blastText(b));
        if (b.files.length)
            console.log("файлы: " + b.files.slice(0, 40).join(", ") + (b.files.length > 40 ? " …" : ""));
        if (b.wide)
            console.log("→ полный прогон: " + b.suites.join(", "));
    }
}
