// Агент возвращает только номера из снимка. Пути, ветка, номер волны и запись Git принадлежат диспетчерской.
import { createHash } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import path from "node:path";
import { git } from "./git.mjs";
import { safeRel, SENSITIVE, withTrailer, workChanges } from "./changes.mjs";

export function commitPlan(text, files, wave) {
    const plan = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    if (!Array.isArray(plan.files) || !plan.files.length || plan.files.length > 600 || new Set(plan.files).size !== plan.files.length)
        throw new Error("нет однозначного списка файлов коммита");
    const paths = plan.files.map(i => {
        const f = Number.isInteger(i) && files[i - 1];
        if (!f || !safeRel(f.path) || SENSITIVE.test(f.path) || /[\r\n]/.test(f.path) || ["R", "C", "U"].includes(f.code))
            throw new Error("файл недоступен для автокоммита, проверьте список вручную");
        return f.path;
    });
    const msg = String(plan.message || "").trim();
    if (!/^WV-\d+$/i.test(wave) || msg.length > 1900 || !msg.split("\n")[0].includes(wave) ||
        /\0|^Wave:/im.test(msg) || msg.match(/\bWV-\d+\b/i)?.[0] !== wave)
        throw new Error("проверьте подпись и номер волны");
    return { paths, message: withTrailer(msg + "\n\nWave: " + wave) };
}

export async function fileStamp(cwd, files) {
    const hash = createHash("sha256");
    for (const f of files) {
        if (!safeRel(f.path)) throw new Error("неверный путь");
        hash.update(JSON.stringify([f.path, f.code, f.staged]));
        const name = path.join(cwd, f.path);
        const st = await lstat(name).catch(e => { if (e.code !== "ENOENT") throw e; });
        if (!st && f.code === "D") continue;
        if (!st?.isFile() || st.size > 32 * 1024 * 1024 || SENSITIVE.test(f.path)) throw new Error("проверьте файлы вручную");
        hash.update(String(st.mode)).update(createHash("sha256").update(await readFile(name)).digest());
    }
    return hash.digest("hex");
}

export async function writeSlotCommit({ cwd, branch, before, stamp, plan, allowed }) {
    const check = async () => {
        const head = await git(cwd, ["rev-parse", "HEAD"]), br = await git(cwd, ["branch", "--show-current"]);
        if (!head.ok || !br.ok || !before || head.out !== before || br.out !== branch || ["", "HEAD", "staging", "main"].includes(branch) || !allowed())
            throw new Error("коммит остановлен, проверьте ветку, паузу и HEAD");
    };
    await check();
    if (await fileStamp(cwd, await workChanges(cwd)) !== stamp) throw new Error("изменился состав или содержимое правок, требуется повторная проверка");
    for (const args of [["add", "--"], ["commit", "--only", "-m", plan.message, "--"]]) {
        await check();
        const r = await git(cwd, ["--literal-pathspecs", ...args, ...plan.paths], 180000);
        if (!r.ok) throw new Error((r.err || r.out || "ошибка git").slice(-800));
    }
}
