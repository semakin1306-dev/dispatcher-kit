import { factory } from "../factory.mjs";
import { createHash } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import path from "node:path";
import { git, untrackedList } from "./git.mjs";

// Для ревью важны и новые документы до git add. Служебные записи агента не меняют предмет проверки.
export async function reviewDocs(dir) {
    try {
        const base = await git(dir, ["merge-base", "staging", "HEAD"]);
        if (!base.ok || !base.out) return null;
        const [diff, loose] = await Promise.all([
            git(dir, ["diff", "--no-renames", "--name-only", "-z", base.out], 60000, true),
            untrackedList(dir),
        ]);
        if (!diff.ok || !loose.ok) return null;
        const files = [...new Set([...diff.out.split("\0"), ...loose.files])].filter(f =>
            (factory("proof") && f.startsWith(".claude/execution-logs/")) ||
            (!/^(?:\.claude|\.codex)\//.test(f) && (/^docs\//.test(f) || /\.md$/i.test(f)))).sort();
        if (!files.length) return "";
        const hash = createHash("sha256");
        for (const file of files) {
            const p = path.join(dir, file);
            let value;
            try {
                const stat = await lstat(p);
                if (!stat.isFile()) return null;
                value = createHash("sha256").update(await readFile(p)).digest("hex");
            } catch (e) {
                if (e.code !== "ENOENT") throw e;
                value = "deleted";
            }
            hash.update(JSON.stringify([file, value]));
        }
        return hash.digest("hex");
    } catch { return null; }
}

export function sameDocs(job, docs) {
    return typeof docs === "string" && (job.reviewDocs ?? "") === docs &&
        (job.reviewDocsEnd === undefined ? job.reviewDocs === undefined : job.reviewDocsEnd === docs);
}
