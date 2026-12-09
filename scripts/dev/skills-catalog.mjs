// skills-catalog.mjs — каталог навыков диспетчерской: что есть, какая версия, куда разложено и где отстало.
// Идея bb/Orca: навык — единица каталога с версией, а не файл, который ищут руками. Без MCP: чтение папки skills/.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, fwd } from "./project.mjs";

export const SKILLS_SRC = path.join(HOME, "skills");
const MARK = "<!-- dispatcher-kit: навык диспетчерской, перезаписывается `node setup.mjs apply` -->";
const LINE = /^([A-Za-z][\w-]*):\s*(.*)$/;

/** Короткая версия навыка: первые 8 знаков sha256 от текста. Меняется от любой правки — видно, что установлено. */
export const versionOf = (text) => crypto.createHash("sha256").update(String(text)).digest("hex").slice(0, 8);

/** Заголовок навыка: name/description из frontmatter, строк и размера. Без YAML-библиотеки — поля плоские. */
export function skillMeta(text, name = "") {
    const s = String(text || ""), m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s), head = {};
    for (const line of (m ? m[1] : "").split(/\r?\n/)) {
        const x = LINE.exec(line.trim());
        if (x)
            head[x[1]] = x[2].trim().replace(/^["']|["']$/g, "");
    }
    return { name: head.name || name, description: head.description || "", lines: s.split("\n").length, version: versionOf(s) };
}

/** Текст для установки — тот же, что пишет setup/skills.mjs: путь дома вместо заглушки и метка «свой». */
export const installedText = (text, home = HOME) => String(text).split("<дом диспетчерской>").join(fwd(home)).replace(/\s*$/, "\n") + "\n" + MARK + "\n";

const statusOf = (file, want) => {
    let cur = null;
    try {
        cur = fs.readFileSync(file, "utf8");
    }
    catch {
        return "missing";
    }
    if (!cur.includes(MARK))
        return "foreign";
    return cur === want ? "same" : "outdated";
};

/** Каталог: [{name, description, version, lines, file, status:{runtime: same|outdated|missing|foreign}}]. */
export function skillCatalog({ src = SKILLS_SRC, runtimes = ["claude", "codex"], home = HOME, homes = {} } = {}) {
    const dirOf = (rt) => homes[rt] || (rt === "codex" ? path.join(os.homedir(), ".agents", "skills") : path.join(os.homedir(), ".claude", "skills"));
    const names = fs.existsSync(src) ? fs.readdirSync(src).filter((n) => fs.existsSync(path.join(src, n, "SKILL.md"))).sort() : [];
    return names.map((name) => {
        const file = path.join(src, name, "SKILL.md"), text = fs.readFileSync(file, "utf8"), meta = skillMeta(text, name), want = installedText(text, home);
        const status = {};
        for (const rt of runtimes)
            status[rt] = statusOf(path.join(dirOf(rt), name, "SKILL.md"), want);
        return { ...meta, name: meta.name || name, file: fwd(file), status };
    });
}

let CACHE = null;

/** Каталог с короткой памятью: страница просит его каждые пару секунд, а папка меняется редко. */
export function skillCatalogCached(opts = {}) {
    const key = JSON.stringify(opts);
    if (CACHE && CACHE.key === key && Date.now() - CACHE.at < 10000)
        return CACHE.value;
    const value = skillCatalog(opts);
    CACHE = { key, at: Date.now(), value };
    return value;
}

/** Одна строка на навык для терминала. */
export const catalogLine = (x) => `${x.name.padEnd(22)} ${x.version}  ${Object.entries(x.status).map(([k, v]) => k + ":" + v).join(" ")}  ${x.description.slice(0, 80)}`;
