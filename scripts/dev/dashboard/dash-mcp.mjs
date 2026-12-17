// dash-mcp.mjs — сервер MCP протокола диспетчерской для агентов: состояние, лог прогона и радиус правки по запросу,
// а не вшитыми в подсказку тысячами знаков. Только чтение: изменяющих инструментов нет.
//
// Сервер — stdio JSON-RPC (MCP 2024-11-05 и новее): initialize, tools/list, tools/call, ping. Агент видит три инструмента:
// dash_state (сводка эпиков, поездов, станций и прогонов), dash_log (кусок лога прогона с grep) и blast (радиус правки
// ветки). Данные — из HTTP ядра на 127.0.0.1 (GET без токена) и из git папки агента.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mask } from "../factory.mjs";
import { DATA, PORT } from "./config.mjs";


export const PROTOCOL_VERSION = "2024-11-05";

/** Инструменты MCP: имя, описание и JSON-схема входа. Описания короткие — они читаются в каждом ходе. */
export const TOOLS = [
    {
        name: "dash_state",
        description: "Сводка диспетчерской: эпики, слоты со станциями, поезда, идущие прогоны, ждущие вопросы. Без аргументов — всё, с эпиком — один.",
        inputSchema: { type: "object", properties: { epic: { type: "string", description: "id эпика" } } },
    },
    {
        name: "dash_log",
        description: "Кусок лога прогона: строка и окно вокруг совпадения (grep), или хвост. Для разбора красного — сначала grep, весь лог не читать.",
        inputSchema: {
            type: "object",
            properties: {
                job: { type: "string", description: "номер прогона, jNNN" },
                grep: { type: "string", description: "шаблон (регулярное выражение)" },
                ctx: { type: "number", description: "строк вокруг совпадения, по умолчанию 3" },
                from: { type: "number", description: "с какой строки читать" },
                max: { type: "number", description: "предел знаков, по умолчанию 6000" },
            },
            required: ["job"],
        },
    },
    {
        name: "blast",
        description: "Радиус правки ветки: области, число файлов, сквозной путь и сьюты для полного прогона. Папка — по умолчанию папка агента.",
        inputSchema: { type: "object", properties: { dir: { type: "string", description: "папка слота" } } },
    },
];

const actorState = a => a ? { state: a.state, busy: a.busy, last: String(a.lastText || "").slice(0, 400) } : null;

/** Сжатая сводка состояния: странице нужны все поля, агенту — кто где стоит и что ждёт. */
export function compactState(s, epic = "") {
    const trees = (s.trees || []).filter((t) => !epic || t.epic === epic);
    return {
        now: s.now,
        activeEpic: s.activeEpic,
        epics: (s.epics || []).map((e) => ({ id: e.id, title: e.title, status: e.status, paused: !!e.pausedAt })),
        trees: trees.map((t) => ({
            key: t.key,
            epic: t.epic,
            branch: t.branch,
            wave: t.wave,
            wagon: t.wagon || "",
            ahead: t.ahead,
            dirty: { tracked: t.dirtyTracked, untracked: t.dirtyUntracked },
            running: !!t.running,
            stages: (t.stages || []).map((x) => ({ id: x.id, done: !!x.done, hint: x.hint || "", skipped: !!x.skipped })),
            agent: actorState(t.agent || s.agents?.[t.key]),
            next: t.next?.text || "",
            review: t.review ? { verdict: t.review.verdict, fresh: t.review.fresh } : null,
            train: t.train || null,
        })),
        train: s.train || null,
        jobs: (s.jobs || []).slice(-40).map((j) => ({ id: j.id, tree: j.tree, task: j.task, input: j.input, status: j.status, label: j.label, summary: String(j.summary || "").slice(0, 300) })),
        inbox: { questions: (s.inbox && s.inbox.questions || []).length, cards: (s.inbox && s.inbox.cards || []).length },
        queue: s.queue,
        pipeline: s.pipeline ? { staging: s.pipeline.staging, main: s.pipeline.main } : null,
        shard: s.shard || null,
    };
}

/** Описание MCP-сервера диспетчерской для рантаймов: команда, аргументы и env с портом, данными и конфигом проекта. */
export function dashMcpServers({ epic = "", port = PORT, data = DATA, project = process.env.DISPATCHER_PROJECT || "", node = process.execPath } = {}) {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "mcp-dash.mjs");
    return {
        dash: {
            command: node,
            args: [file],
            env: { ...(epic ? {DASH_LOG_EPIC:epic} : {}), DASH_PORT: String(port), DASH_DATA: data, ...(project ? { DISPATCHER_PROJECT: project } : {}) },
        },
    };
}

/** Описание MCP-сервера диспетчерской для рантаймов: команда, аргументы и env с портом, данными и конфигом проекта. */
/** HTTP GET к ядру: только чтение, без токена. */
async function getJson(path, { port = PORT, fetchFn = globalThis.fetch } = {}) {
    const r = await fetchFn("http://127.0.0.1:" + port + path);
    if (!r.ok)
        throw new Error("ядро ответило " + r.status + " на " + path);
    return r.json();
}

async function getText(path, { port = PORT, fetchFn = globalThis.fetch } = {}) {
    const r = await fetchFn("http://127.0.0.1:" + port + path);
    if (!r.ok)
        throw new Error("ядро ответило " + r.status + " на " + path);
    return r.text();
}

/** Предел числа в параметре инструмента. */
const clamp = (n, lo, hi, d) => (Number.isFinite(+n) ? Math.max(lo, Math.min(hi, +n)) : d);

/** Ответ инструмента: текст (JSON для состояния и радиуса, лог как есть). */
export async function callTool(name, args = {}, deps = {}) {
    const epic = deps.epic || process.env.DASH_LOG_EPIC;
    if (name === "dash_state") {
        if (epic) args = {...args,epic};
        const s = await getJson("/api/state" + (args.epic ? "?epic=" + encodeURIComponent(args.epic) : ""), deps);
        return { text: JSON.stringify(compactState(s, String(args.epic || "")), null, 1) };
    }
    if (name === "dash_log") {
        const id = String(args.job || "").trim();
        if (!/^j\d{1,7}$/.test(id))
            throw new Error("номер прогона — jNNN");
        if (epic) {
            const job = await getJson("/api/job/" + id, deps);
            if (job.epic !== epic) {
                // После переноса слота прежние запуски связаны с ним по ключу дерева.
                const state = await getJson("/api/state?epic=" + encodeURIComponent(epic),deps);
                if (!state.trees?.some(t => t.epic === epic && t.kind === "slot" && t.key === job.tree))
                    throw Error("Нет доступа к журналу другого эпика");
            }
        }
        const q = new URLSearchParams();
        if (args.grep) q.set("grep", String(args.grep));
        q.set("ctx", String(clamp(args.ctx, 0, 50, 3)));
        if (args.from !== undefined) q.set("from", String(clamp(args.from, 0, 1e9, 0)));
        q.set("max", String(clamp(args.max, 200, 60000, 6000)));
        return { text: mask(await getText("/api/log/" + id + "?" + q, deps)) };
    }
    if (name === "blast") {
        // Ленивый импорт: blast тянет снимок и git, а этот модуль стоит в цепочке запуска агента — цикл ни к чему.
        const { blastOf, blastText } = await import("./blast.mjs");
        const b = await blastOf(String(args.dir || process.cwd()), deps);
        return { text: blastText(b) + "\n" + JSON.stringify(b, null, 1) };
    }
    throw new Error("нет такого инструмента: " + name);
}

/** Разобрать одно сообщение JSON-RPC → ответ (или null для уведомления). */
export async function handleRpc(msg, deps = {}) {
    const id = msg && msg.id;
    const method = msg && msg.method;
    try {
        if (method === "initialize")
            return {
                jsonrpc: "2.0", id,
                result: {
                    protocolVersion: (msg.params && msg.params.protocolVersion) || PROTOCOL_VERSION,
                    capabilities: { tools: {} },
                    serverInfo: { name: "dispatcher-dash", version: "1" },
                },
            };
        if (method === "notifications/initialized" || method === "initialized")
            return null;
        if (method === "ping")
            return { jsonrpc: "2.0", id, result: {} };
        if (method === "tools/list")
            return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
        if (method === "tools/call") {
            const p = (msg.params || {});
            const out = await callTool(p.name, p.arguments || {}, deps);
            return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: out.text }] } };
        }
        return { jsonrpc: "2.0", id, error: { code: -32601, message: "метод не поддержан: " + method } };
    }
    catch (e) {
        return { jsonrpc: "2.0", id, error: { code: -32603, message: String((e && e.message) || e) } };
    }
}

/** Stdio-сервер: по строке на сообщение, ответ — одной строкой. */
export function serve({ input = process.stdin, output = process.stdout, deps = {} } = {}) {
    let buf = "";
    input.setEncoding("utf8");
    input.on("data", (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line)
                continue;
            let msg;
            try {
                msg = JSON.parse(line);
            }
            catch {
                output.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "не JSON" } }) + "\n");
                continue;
            }
            handleRpc(msg, deps).then((res) => { if (res) output.write(JSON.stringify(res) + "\n"); }).catch(() => { /* сервер не падает на одном сообщении */ });
        }
    });
}
