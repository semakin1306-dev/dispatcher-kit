// dash-mcp.test.mjs — MCP-сервер диспетчерской: рукопожатие, список инструментов, сводка состояния и кусок лога.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-mcp-"));
process.env.DASH_DRY = "1";
process.env.DASH_DATA = DATA;
{
    const demo = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "fixtures", "project.demo.json"), "utf8"));
    const file = path.join(DATA, "project.json");
    fs.writeFileSync(file, JSON.stringify(demo));
    process.env.DISPATCHER_PROJECT = file;
    process.env.DISPATCHER_MAIN = path.join(DATA, "main");
    process.env.DISPATCHER_WT = path.join(DATA, "wt");
}
let M;
before(async () => {
    M = await import("./dash-mcp.mjs");
});

const reply = (body) => ({ ok: true, status: 200, text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => body });

test("рукопожатие и список инструментов: только чтение", async () => {
    const init = await M.handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.deepEqual(init.result.capabilities, { tools: {} });
    assert.equal(await M.handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
    const list = await M.handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.deepEqual(list.result.tools.map((t) => t.name), ["dash_state", "dash_log", "blast"]);
    assert.deepEqual(await M.handleRpc({ jsonrpc: "2.0", id: 3, method: "ping" }), { jsonrpc: "2.0", id: 3, result: {} });
    const no = await M.handleRpc({ jsonrpc: "2.0", id: 4, method: "nope" });
    assert.equal(no.error.code, -32601);
});

test("dash_state отдаёт сжатую сводку, а не всё состояние страницы", async () => {
    const state = {
        now: 5,
        epics: [{ id: "e1", title: "Эпик", status: "open" }],
        trees: [{
            key: "s1", epic: "e1", branch: "dev/wv-0001", ahead: 2, dirtyTracked: 0, dirtyUntracked: 0,
            stages: [{ id: "code", done: true }], agent: { state: "working", busy: true, lastText: "делаю" },
            review: { verdict: "ЗА", fresh: true },
        }],
        jobs: [{ id: "j1", tree: "s1", task: "be-jest", status: "ok", cmd: "очень длинная команда", prog: "{}" }],
        inbox: { questions: [1], cards: [] },
        queue: { build: 1 },
    };
    const r = await M.handleRpc({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "dash_state", arguments: {} } }, { port: 1, fetchFn: async () => reply(state) });
    const got = JSON.parse(r.result.content[0].text);
    assert.equal(got.trees[0].wave, undefined);
    assert.deepEqual(got.trees[0].stages, [{ id: "code", done: true, hint: "", skipped: false }]);
    assert.equal(got.jobs[0].cmd, undefined, "служебные поля прогона агенту не нужны");
    assert.equal(got.inbox.questions, 1);
});

test("dash_log проверяет номер прогона и просит у ядра кусок с grep", async () => {
    let seen = "";
    const deps = { port: 1, fetchFn: async (u) => { seen = String(u); return reply("строка\n◀ совпадение\nстрока"); } };
    const r = await M.handleRpc({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "dash_log", arguments: { job: "j42", grep: "FAIL", ctx: 2, max: 999 } } }, deps);
    assert.match(r.result.content[0].text, /совпадение/);
    assert.match(seen, /\/api\/log\/j42\?/);
    assert.match(seen, /grep=FAIL/);
    assert.match(seen, /ctx=2/);
    assert.match(seen, /max=999/);
    const bad = await M.handleRpc({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "dash_log", arguments: { job: "../x" } } }, deps);
    assert.match(bad.error.message, /jNNN/);
});

test("неизвестный инструмент — ошибка, сервер не падает", async () => {
    const r = await M.handleRpc({ jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "rm", arguments: {} } });
    assert.match(r.error.message, /нет такого инструмента/);
});

test("описание сервера для рантайма: команда node, свой файл и env порта", () => {
    const s = M.dashMcpServers({ port: 4788, data: "/tmp/d", project: "/tmp/p.json" });
    assert.equal(s.dash.command, process.execPath);
    assert.match(s.dash.args[0], /mcp-dash\.mjs$/);
    assert.deepEqual(s.dash.env, { DASH_PORT: "4788", DASH_DATA: "/tmp/d", DISPATCHER_PROJECT: "/tmp/p.json" });
});

test("Журнал своего эпика и перенесённого слота доступен только на чтение",async()=>{
    const epic="active", args={job:"j1"};
    let logReads=0;
    const run=(owner,tree)=>M.callTool("dash_log",args,{epic,fetchFn:async url=>{
        if(url.includes("/api/job/"))return reply({epic:owner,tree});
        if(url.includes("/api/state"))return reply({trees:[{epic,kind:"slot",key:"moved"}]});
        logReads++;
        return reply("FAIL unit.test.ts");
    }});
    assert.match((await run(epic,"a")).text,/FAIL/);
    assert.match((await run("old","moved")).text,/FAIL/);
    await assert.rejects(run("other","foreign"),/другого эпика/);
    assert.equal(logReads,2);
});
