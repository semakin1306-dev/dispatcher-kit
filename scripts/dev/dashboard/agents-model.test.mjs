// agents-model.test.mjs — модель конкретного слота (переопределение роли slot): её берут при запуске агента,
// и только у того слота, которому она назначена; оркестратор живёт на модели роли.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-agent-model-"));
process.env.DASH_DATA = path.join(TMP, "data");
process.env.DASH_DRY = "1";
process.env.DISPATCHER_WT = path.join(TMP, "wt");
process.env.DASH_EPIC_FILE = path.join(TMP, "epics.json");
delete process.env.DASH_TEST_MODEL;
fs.mkdirSync(process.env.DASH_DATA, { recursive: true });
fs.mkdirSync(process.env.DISPATCHER_WT, { recursive: true });
const ROUTE = '["opencode-go-key","deepseek-v4.1-flash"]';
fs.writeFileSync(process.env.DASH_EPIC_FILE, JSON.stringify({
    active: "e1",
    epics: [{
        id: "e1", title: "Эпик", status: "open",
        orch: { branch: "dev/e1", path: path.join(TMP, "e1") },
        agent: { runtimes: { orch: "acp", slot: "opencode" }, models: { orch: ROUTE, slot: "opencode/mimo-v2.6-flash-free" } },
        slots: [
            { slot: "wv-test", title: "Тестовый слот", model: ROUTE },
            { slot: "wv-plain", title: "Обычный слот" },
            { slot: "wv-rt", title: "Слот со своим харнесом", runtime: "opencode" },
        ],
    }],
}));

let A, PROJECT;
before(async () => {
    A = await import("./agents.mjs");
    ({ PROJECT } = await import("../slots.mjs"));
});

test("слот с назначенной моделью: modelFor берёт её, остальные — модель роли", () => {
    assert.equal(A.slotModel("wv-test"), ROUTE);
    assert.equal(A.slotModel("wv-plain"), "");
    assert.equal(A.modelFor("wv-test"), ROUTE);
    assert.equal(A.modelFor("wv-plain"), "opencode/mimo-v2.6-flash-free", "без своего — модель роли из настроек эпика");
});

test("оркестратор и бэклог модель слота не берут", () => {
    assert.equal(A.slotModel("orchestrator@e1"), "");
    assert.equal(A.slotModel("backlog"), "");
});

test("явно переданная модель сильнее модели слота", () => {
    assert.equal(A.modelFor("wv-test", '["plusvibe","deepseek-v4.1-flash-1017"]'), '["plusvibe","deepseek-v4.1-flash-1017"]');
});

test("харнес слота: назначенный в записи сильнее харнеса роли", () => {
    assert.equal(A.slotRuntime("wv-rt"), "opencode");
    assert.equal(A.slotRuntime("wv-plain"), "");
    assert.equal(A.runtimeNameFor("wv-rt"), "opencode");
    assert.equal(A.runtimeNameFor("wv-plain"), "opencode", "харнес эпика сильнее конфига проекта");
    assert.equal(A.runtimeNameFor("orchestrator@e1"), "acp", "харнес оркестратора из настроек эпика");
});

test("настройки эпика: модель и харнес эпика в силе, пока у слота нет своих", () => {
    assert.equal(A.epicModelOf("wv-plain"), "opencode/mimo-v2.6-flash-free");
    assert.equal(A.runtimeNameFor("wv-plain"), "opencode");
    assert.equal(A.epicModelOf("orchestrator@e1"), ROUTE);
    assert.equal(A.runtimeNameFor("orchestrator@e1"), "acp");
    // свой харнес слота сильнее эпика
    assert.equal(A.runtimeNameFor("wv-rt"), "opencode");
});

test("Пульт: свой чат правит саму диспетчерскую — папка установки, роль оркестратора, та же модель Go", async () => {
    const { DESK_KEY } = await import("./desk-rules.mjs");
    const { ROOT } = await import("./config.mjs");
    assert.equal(A.agentCwd(DESK_KEY), ROOT, "папка чата — корень диспетчерской, а не проект");
    assert.equal(A.modelFor(DESK_KEY), A.DEFAULT_MODEL.orch, "модель роли оркестратора (DeepSeek Flash Go)");
    assert.equal(A.runtimeNameFor(DESK_KEY), (PROJECT.agent.runtimes && PROJECT.agent.runtimes.orch) || PROJECT.agent.runtime, "харнес оркестратора");
    const p = A.agentSystemPrompt(DESK_KEY);
    assert.match(p, /диспетчерск/i, "подсказка про правку самой диспетчерской");
    assert.ok(p.includes(ROOT.replace(/\\/g, "/")), "в подсказке папка установки");
});
