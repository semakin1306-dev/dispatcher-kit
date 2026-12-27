// Сравнение манифеста выполняется в рабочем потоке. Сломанный, добавленный,
// удалённый или недоступный манифест нельзя считать косметической правкой.
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import fs from "node:fs";
import path from "node:path";

const meta = new Set(["version","description","keywords","author","contributors","homepage","bugs","repository","license"]);
const manifest = /(^|\/)package\.json$/;
const global = /^(?:package\.json|pnpm-lock\.yaml|yarn\.lock|package-lock\.json|pnpm-workspace\.yaml)$/;
export function metadataOnly(before, after) {
    if (![before,after].every(x=>x && typeof x==="object" && !Array.isArray(x))) return false;
    return [...new Set([...Object.keys(before),...Object.keys(after)])].every(k=>meta.has(k) || isDeepStrictEqual(before[k],after[k]));
}

function cosmetic(dir,file,base) {
    try {
        // Сам корень может открываться по ссылке. Внутри дерева по ссылкам не переходим.
        const root = fs.realpathSync(dir);
        const abs = path.resolve(root,file);
        if (!abs.startsWith(root+path.sep) || fs.realpathSync(abs)!==abs || !fs.statSync(abs).isFile()) return false;
        const git = (...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8",stdio:"pipe",timeout:5000}).trim();
        const sha = base || git("merge-base","staging","HEAD");
        if (!/^[a-f0-9]{40,64}$/.test(sha)) return false;
        return metadataOnly(JSON.parse(git("show",sha+":"+file)),JSON.parse(fs.readFileSync(abs,"utf8")));
    } catch { return false; }
}

// Каждый путь исключается из общего радиуса только при наличии проверяемой
// связи с тестами. Для неизвестных путей применяются обычные правила.
export function regressionScope(files,dir,base,hook,resolve) {
    const paths = [], domains = new Map(), classified = new Map();
    let wide = false;
    for (const file of files) {
        if (manifest.test(file) && cosmetic(dir,file,base)) continue;
        if (global.test(file)) wide = true;
        const rule = hook?.({file,dir});
        if (!rule?.task || !rule.marker || !rule.reason) { paths.push(file); continue; }
        if (!classified.has(rule)) classified.set(rule,resolve(rule.task,rule.marker));
        const hits = classified.get(rule);
        if (!hits?.length) { paths.push(file); continue; }
        if (!domains.has(rule.task)) domains.set(rule.task,{specs:new Set(),reasons:new Set()});
        const entry = domains.get(rule.task);
        for (const name of hits) entry.specs.add(name);
        entry.reasons.add(rule.reason);
    }
    return {paths,domains,wide};
}
