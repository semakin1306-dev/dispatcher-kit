// spec-list.mjs — список спек задачи в папке и разбор фильтра в спеки. Общий слой для «есть ли спеки под фильтр»
// (epics.mjs, taskSpecMatches) и для «что уже зелёное или в работе на этом коде» (regress.mjs). Отдельный модуль,
// чтобы не заводить цикл epics ↔ regress.
//
// Фильтры задач двух пород: шаблон-регулярка (jest, `--testPathPattern`, имена через `|`) и список подстрок
// (storefront-vitest-filter и родня: «подстрока спеки, через запятую»). Разбираем оба вида одинаково: совпадение —
// если подходит регулярка ИЛИ любая из подстрок.
import fs from "node:fs"
import path from "node:path"

const SPEC_RE = /\.(spec|test)\.[cm]?[jt]sx?$|_test\.go$|(^|[\\/])test_[^\\/]*\.py$|_test\.py$/;
const SPEC_SKIP = new Set(["node_modules", "dist", "build", "vendor", "target", "__pycache__", ".venv", ".git"]);
export const specCache = new Map();

/** Все спеки задачи в её папке (cwd задачи, иначе корень папки). Кэш 30 с: обход дерева не бесплатный. */
export function taskSpecs(dir, taskId, project) {
    const t = project && project.tasks && project.tasks[taskId], root = path.join(dir, (t && t.cwd) || ""), k = root;
    const hit = specCache.get(k);
    if (hit && Date.now() - hit.at < 30e3)
        return hit.v;
    const out = [], walk = (d, depth) => {
        let es = [];
        try {
            es = fs.readdirSync(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of es) {
            if (SPEC_SKIP.has(e.name) || e.name.startsWith("."))
                continue;
            const p = path.join(d, e.name);
            if (e.isDirectory()) {
                if (depth < 12)
                    walk(p, depth + 1);
            }
            else if (SPEC_RE.test(e.name))
                out.push(p.replace(/\\/g, "/"));
        }
    };
    walk(root, 0);
    specCache.set(k, { at: Date.now(), v: out });
    return out;
}

/** Спеки задачи под фильтр; null — у задачи нет ввода-фильтра или ввод пуст. */
export function specsMatching(dir, taskId, input, project) {
    const t = project && project.tasks && project.tasks[taskId];
    if (!t || !t.input)
        return null;
    const raw = String(input || "").trim();
    if (!raw)
        return null;
    let re = null;
    try {
        re = new RegExp(raw);
    }
    catch {
        re = null;
    }
    const names = [...new Set(raw.split(/[,|]/).map((s) => s.trim()).filter(Boolean))];
    return taskSpecs(dir, taskId, project).filter((p) => (re && (re.test(p) || re.test(p.replace(/\//g, "\\")))) || names.some((n) => p.includes(n)));
}
