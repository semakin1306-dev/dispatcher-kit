/** Шаблон пути области (`apps/api/**`, `src/*.ts`, `README.md`) → регулярка. */
export function globRe(glob) {
    let g = String(glob).replace(/\\/g, "/").replace(/^\/+/, ""), re = "";
    for (let i = 0; i < g.length; i++) {
        const c = g[i];
        if (c === "*" && g[i + 1] === "*") {
            i++;
            if (g[i + 1] === "/") {
                i++;
                re += "(?:.*/)?";
            }
            else
                re += ".*";
        }
        else if (c === "*")
            re += "[^/]*";
        else if (c === "?")
            re += "[^/]";
        else
            re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp("^" + re + "$");
}
const globCache = new Map();
/** Подходит ли путь под один из шаблонов. */
export function matchAny(file, globs) {
    return globs.some((g) => {
        let re = globCache.get(g);
        if (!re)
            globCache.set(g, (re = globRe(g)));
        return re.test(file);
    });
}
