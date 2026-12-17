// Индекс строится по исходникам, без загрузки модулей проекта. Рёбра ведут от зависимости к потребителям.
import { httpIndex } from "./http-impact.mjs";
import path from "node:path";
const ext = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
const stem = f => f.replace(ext, "");
const links = /(?:\bfrom\s*|\b(?:require|import)\s*\(\s*|\bimport\s*|\bexport\s*\*\s*from\s*)["']([^"'\r\n]+)["']/g;

export function importImpact(files, specs, changed, read, roots) {
    const reverse = new Map(), test = new Set(specs);
    const http = httpIndex();
    let incomplete = false;
    const edge = (dep, user) => {
        if (!reverse.has(dep)) reverse.set(dep, new Set());
        reverse.get(dep).add(user);
    };
    for (const file of files) {
        if (!ext.test(file)) continue;
        const text = read(file);
        if (text == null) { incomplete = true; continue; }
        http.index(file,text);
        for (const m of text.matchAll(links)) {
            const ref = m[1].split("?")[0];
            const candidates = ref.startsWith(".") ? [path.posix.join(path.posix.dirname(file),ref)] :
                /^[@~]\//.test(ref) ? roots.flatMap(r => [path.posix.join(r,ref.slice(2)),path.posix.join(r,"src",ref.slice(2))]) : [];
            for (const name of candidates) edge(stem(name),file);
        }
    }
    function walk(start) {
        const seen = new Set(start);
        for (const f of seen) {
            const base = stem(f);
            for (const dep of [base,base.replace(/\/index$/, "")])
                for (const next of reverse.get(dep) || []) seen.add(next);
        }
        return seen;
    }
    const hits = new Set(), unknown = [], viaHttp = new Set(), modules = new Set(), paths = new Set();
    function collect(nodes, target) {
        let found = false;
        for (const f of nodes) if (test.has(f)) {
            found = true;
            hits.add(f);
            target.add(f);
        }
        return found;
    }
    const imported = new Set(), checkedRoutes = new Map();
    for (const source of changed) {
        const seen = walk([source]);
        let covered = collect(seen, imported);
        for (const file of seen) {
            if (!http.routes.has(file)) continue;
            if (checkedRoutes.has(file)) {
                if (checkedRoutes.get(file)) covered = true;
                continue;
            }
            const route = http.routes.get(file);
            checkedRoutes.set(file, false);
            if (collect(walk(http.consumers(file)), viaHttp)) {
                checkedRoutes.set(file, true);
                paths.add("/" + route.path);
                covered = true;
            } else if (collect(walk(http.consumers(file, true)), viaHttp)) {
                checkedRoutes.set(file, true);
                modules.add("/" + route.path.split("/").slice(0,-1).join("/"));
                covered = true;
            }
        }
        if (!covered) {
            // Отдельный модуль с собственной папкой тестов или импортами его соседей.
            const root = source.match(/^((?:.+?\/)?modules\/[^/]+)\//)?.[1];
            if (root && collect(walk([...files].filter(f => f.startsWith(root + "/"))), hits))
                modules.add(root);
            else unknown.push(source);
        }
    }
    return { hits: [...hits], unknown, incomplete, imports: imported.size,
        http: viaHttp.size, modules: [...modules], paths: [...paths] };
}
