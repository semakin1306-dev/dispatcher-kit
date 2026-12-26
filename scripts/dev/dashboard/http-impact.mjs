// Связь файловых HTTP-маршрутов с тестами. Адрес может жить в общем клиенте,
// поэтому ссылки возвращаются в граф импортов, включая цепочки помощников.
const methods = /\bexport\s+(?:async\s+)?(?:function|const|let|var)\s+(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g;
const url = /(?:\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\s*\(\s*)?["'`](?:(?:https?:\/\/[^/"'`\s]+|\$\{[^}]+\}))?(\/[\w./:@%$\[\]{}-]*)(?=[?#"'`])/gi;
const parts = s => s.replace(/\/+$/, "").split("/").slice(1);
function templateMatches(segment, call) {
    const chunks = call.split('${value}');
    return chunks.length > 1 && segment.startsWith(chunks[0]) && segment.endsWith(chunks.at(-1));
}
const same = (route, call) => route.length === call.length && route.every((v,i) =>
    v === call[i] || /^\[[^/]+\]$/.test(v) || templateMatches(v, call[i]));

export function httpIndex() {
    const calls = new Map(), routes = new Map();
    function index(file, text) {
        const match = file.match(/^(?:.*\/)?api\/(.+)\/route\.[cm]?[jt]sx?$/);
        if (match) routes.set(file, { path: match[1], verbs: new Set([...text.matchAll(methods)].map(m=>m[1])) });
        for (const [,method,value] of text.replace(/\$\{[^{}\r\n]+\}/g, () => '${value}').matchAll(url)) {
            const segments = parts(value);
            if (!calls.has(segments.length)) calls.set(segments.length, []);
            calls.get(segments.length).push({file, segments, method:(method || "").toUpperCase()});
        }
    }
    function consumers(file, siblings = false) {
        const route = routes.get(file);
        if (!route) return [];
        const segments = route.path.split("/");
        if (siblings) {
            if (segments.length < 2) return [];
            segments.pop();
        }
        const result = new Set();
        for (const [n, rows] of calls) {
            if (siblings ? n < segments.length : n !== segments.length) continue;
            for (const call of rows) {
                if (!siblings && call.method && route.verbs.size && !route.verbs.has(call.method)) continue;
                if (same(segments, siblings ? call.segments.slice(0, segments.length) : call.segments))
                    result.add(call.file);
            }
        }
        return result;
    }
    return { index, consumers, routes };
}
