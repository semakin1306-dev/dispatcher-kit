// Индекс строится по исходникам, без загрузки модулей проекта. Рёбра ведут от зависимости к потребителям.
import path from "node:path";
const ext = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
const stem = f => f.replace(ext, "");
const links = /(?:\bfrom\s*|\b(?:require|import)\s*\(\s*|\bimport\s*|\bexport\s*\*\s*from\s*)["']([^"'\r\n]+)["']/g;

export function importImpact(files, specs, changed, read, roots) {
    const reverse = new Map(), test = new Set(specs);
    let incomplete = false;
    const edge = (dep, user) => {
        if (!reverse.has(dep)) reverse.set(dep, new Set());
        reverse.get(dep).add(user);
    };
    for (const file of files) {
        if (!ext.test(file)) continue;
        const text = read(file);
        if (text == null) { incomplete = true; continue; }
        for (const m of text.matchAll(links)) {
            const ref = m[1].split("?")[0];
            const candidates = ref.startsWith(".") ? [path.posix.join(path.posix.dirname(file),ref)] :
                /^[@~]\//.test(ref) ? roots.flatMap(r => [path.posix.join(r,ref.slice(2)),path.posix.join(r,"src",ref.slice(2))]) : [];
            for (const name of candidates) edge(stem(name),file);
        }
    }
    const hits = new Set(), unknown = [];
    for (const source of changed) {
        const queue = [source], seen = new Set(queue);
        let covered = false;
        for (const f of queue) {
            if (test.has(f)) { hits.add(f); covered = true; }
            const base = stem(f);
            for (const dep of [base,base.replace(/\/index$/, "")])
                for (const next of reverse.get(dep) || []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
        }
        if (!covered) unknown.push(source);
    }
    return { hits: [...hits], unknown, incomplete };
}
