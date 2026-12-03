// agent-settings.test.mjs — каталог выбора агента/провайдера и запись настроек в конфиг проекта на временном файле.
// Настоящий dispatcher.project.json не читается и не пишется: копия test/fixtures/project.demo.json в tmp.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS, catalog, current, save } from "./agent-settings.mjs";
import { loadProject } from "../project.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO = path.resolve(HERE, "../../../test/fixtures/project.demo.json");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dk-agent-settings-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

let n = 0;
const copy = () => {
    const f = path.join(TMP, "project-" + ++n + ".json");
    fs.copyFileSync(DEMO, f);
    return f;
};
const POLZA = '["polza","deepseek/deepseek-v4.1-flash"]';

test("каталог: четыре харнеса, у acp провайдеры каталога, у каждой модели маршрут — валидный JSON и подпись", () => {
    const c = catalog();
    assert.deepEqual(c.harnesses.map((h) => h.id), ["claude", "codex", "acp", "opencode"]);
    assert.deepEqual(c.harnesses.map((h) => h.label), ["Claude Code", "Codex CLI", "DeepSeek Harness", "opencode CLI"]);
    assert.deepEqual(c.providers.map((p) => p.id), ["deepseek", "deepseek-account", "polza", "plusvibe", "opencode", "opencode-go-key"]);
    assert.equal(c.providers.find((p) => p.id === "deepseek").requiresEnv, "DEEPSEEK_API_KEY");
    assert.equal(c.providers.find((p) => p.id === "polza").requiresEnv, "POLZA_AI_API_KEY");
    assert.equal(c.providers.find((p) => p.id === "deepseek-account").requiresEnv, undefined);
    assert.deepEqual(c.models.claude.map((m) => m.id), ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-haiku-5-5"]);
    assert.deepEqual(c.models.codex, []);
    const routes = c.models.acp.map((m) => JSON.parse(m.id));
    assert.ok(routes.length >= 5, "маршруты ACP на месте");
    assert.deepEqual(routes.slice(0, 5), [
        ["deepseek-official", "deepseek-v4-flash"],
        ["deepseek-account", "deepseek-flash"],
        ["deepseek-account", "deepseek-v4-pro"],
        ["polza", "deepseek/deepseek-v4.1-flash"],
        ["polza", "deepseek/deepseek-v4-pro"],
    ]);
    assert.ok(routes.every((r) => Array.isArray(r) && r.length === 2), "у каждого маршрута пара [провайдер, модель]");
    for (const m of c.models.acp) {
        assert.ok(m.label, "у маршрута " + m.id + " есть подпись");
        assert.equal(m.provider, JSON.parse(m.id)[0]);
        assert.equal(m.id, JSON.stringify(JSON.parse(m.id)), "маршрут — JSON-строка без лишних пробелов");
    }
    // Каталог — копия: правка ответа не меняет модуль для следующего запроса.
    c.models.acp[0].label = "кто-то поправил";
    assert.notEqual(MODELS.acp[0].label, "кто-то поправил");
});

test("current: провайдер acp — первый элемент маршрута слота, у прочих рантаймов пусто", () => {
    assert.equal(current({ agent: { runtime: "acp", models: { slot: POLZA } } }).provider, "polza");
    assert.equal(current({ agent: { runtime: "acp", models: { slot: '["deepseek-account","deepseek-v4-pro"]' } } }).provider, "deepseek-account");
    assert.equal(current({ agent: { runtime: "acp", models: { slot: "" } } }).provider, "");
    assert.equal(current({ agent: { runtime: "acp", models: { slot: "не маршрут" } } }).provider, "");
    assert.equal(current({ agent: { runtime: "acp", models: { slot: '["polza"]' } } }).provider, "", "не пара — не маршрут");
    assert.equal(current({ agent: { runtime: "claude", models: { slot: POLZA } } }).provider, "");
    assert.deepEqual(current({ agent: { runtime: "acp", bin: "dsh", proxy: "", models: { slot: POLZA, orch: POLZA, review: "" } } }),
        { runtime: "acp", provider: "polza", providers: { orch: "polza", slot: "polza", review: "" },
            runtimes: { orch: "acp", slot: "acp", review: "acp" }, bin: "dsh", proxy: "",
            models: { orch: POLZA, slot: POLZA, review: "" } });
    assert.deepEqual(current({ agent: { runtime: "claude", bin: "claude", proxy: "http://127.0.0.1:3129", models: { orch: "claude-opus-5-5" } } }),
        { runtime: "claude", provider: "", providers: {},
            runtimes: { orch: "claude", slot: "claude", review: "claude" }, bin: "claude",
            proxy: "http://127.0.0.1:3129", models: { orch: "claude-opus-5-5", slot: "", review: "" } });
    const solo = current({ agent: { runtime: "acp", models: { slot: POLZA } } });
    assert.equal(solo.models.reviewB, undefined, "ревьюер Б: без настройки роли в снимке нет");
});

test("save: меняет рантайм, bin и модели, пишет .prev, прочие ключи целы, loadProject проходит", () => {
    const f = copy(), before = fs.readFileSync(f, "utf8"), rawBefore = JSON.parse(before);
    const r = save({ runtime: "acp", provider: "polza", models: { slot: POLZA, orch: POLZA, review: "" } }, { file: f });
    assert.deepEqual(r, {
        ok: true,
        needsRestart: true,
        current: { runtime: "acp", provider: "polza", providers: { orch: "polza", slot: "polza", review: "" },
            runtimes: { orch: "acp", slot: "acp", review: "acp" }, bin: "dsh", proxy: "",
            models: { orch: POLZA, slot: POLZA, review: "" } },
    });
    assert.equal(fs.readFileSync(f + ".prev", "utf8"), before, "бэкап — прежний файл целиком");
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    assert.equal(raw.agent.runtime, "acp");
    assert.equal(raw.agent.bin, "dsh", "для acp бинарник по умолчанию — dsh");
    assert.deepEqual(raw.agent.models, { orch: POLZA, slot: POLZA, review: "" });
    for (const k of ["schema", "name", "repo", "areas", "deny", "protected", "slotPrepare", "tasks", "machines", "limits"])
        assert.deepEqual(raw[k], rawBefore[k], "ключ " + k + " не тронут");
    assert.equal(raw.agent.proxy, rawBefore.agent.proxy, "agent.proxy не трогается");
    const p = loadProject({ file: f, fresh: true });
    assert.equal(p.agent.runtime, "acp");
    assert.equal(p.agent.models.slot, POLZA);
    assert.equal(p.agent.bin, "dsh");
});

test("save: явный bin сильнее умолчания, смена acp → claude возвращает пустой bin, codex — свободный ввод", () => {
    const f = copy();
    save({ runtime: "acp", provider: "polza", bin: "/opt/dsh/bin/dsh", models: { slot: POLZA, orch: POLZA } }, { file: f });
    assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).agent.bin, "/opt/dsh/bin/dsh");
    const c = save({ runtime: "claude", models: { slot: "claude-haiku-5-5" } }, { file: f });
    assert.equal(c.current.runtime, "claude");
    assert.equal(c.current.bin, "", "у claude пустой bin — искать в PATH");
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    assert.equal(raw.agent.bin, "");
    assert.equal(raw.agent.models.slot, "claude-haiku-5-5");
    assert.equal(raw.agent.models.orch, POLZA, "не переданные роли остаются как были — слияние по ролям");
    const k = save({ runtime: "codex", models: { slot: "gpt-5-codex", orch: "" } }, { file: f });
    assert.equal(k.current.models.slot, "gpt-5-codex", "у codex имя модели вводится свободно");
});

test("save: у DeepSeek API провайдер окна `deepseek`, а первый элемент маршрута — `deepseek-official`; пара принимается", () => {
    const f = copy(), route = '["deepseek-official","deepseek-v4-flash"]';
    const r = save({ runtime: "acp", provider: "deepseek", models: { slot: route } }, { file: f });
    assert.equal(r.current.provider, "deepseek", "маршрут deepseek-official показываем как провайдера deepseek");
    assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).agent.models.slot, route);
});

test("отказ: неизвестный рантайм, провайдер, маршрут или модель — исключение, файл и .prev не тронуты", () => {
    const f = copy(), before = fs.readFileSync(f, "utf8");
    assert.throws(() => save({ runtime: "vim" }, { file: f }), /рантайм агента/);
    assert.throws(() => save({ runtime: "acp", provider: "openai" }, { file: f }), /провайдер openai/);
    assert.throws(() => save({ runtime: "acp", provider: "polza", models: { slot: '["polza","nope"]' } }, { file: f }), /нет в каталоге/);
    assert.throws(() => save({ runtime: "acp", provider: "polza", models: { slot: "claude-opus-5-5" } }, { file: f }), /маршрут ACP/);
    assert.throws(() => save({ runtime: "claude", models: { slot: "claude-nope" } }, { file: f }), /из списка Claude/);
    assert.throws(() => save({ runtime: "claude", provider: "polza" }, { file: f }), /только у acp/);
    assert.throws(() => save({ runtime: "claude", models: { slot: 5 } }, { file: f }), /ожидается строка/);
    assert.throws(() => save({ runtime: "claude", models: { main: "claude-haiku-5-5" } }, { file: f }), /роли/);
    assert.equal(fs.readFileSync(f, "utf8"), before, "файл не изменился");
    assert.equal(fs.existsSync(f + ".prev"), false, "бэкапа не появилось");
});

test("save: конфиг не прошёл loadProject — файл восстановлен из .prev и исключение с текстом", () => {
    const f = path.join(TMP, "broken.json");
    const raw = JSON.parse(fs.readFileSync(DEMO, "utf8"));
    delete raw.repo.main; // проверка после записи не пройдёт: у repo нет обязательного main
    const before = JSON.stringify(raw, null, 2) + "\n";
    fs.writeFileSync(f, before);
    assert.throws(() => save({ runtime: "claude", models: { slot: "claude-haiku-5-5" } }, { file: f }), /файл восстановлен/);
    assert.equal(fs.readFileSync(f, "utf8"), before, "файл откатился к прежнему");
    assert.equal(fs.readFileSync(f + ".prev", "utf8"), before, "в .prev лежит прежний файл");
});
