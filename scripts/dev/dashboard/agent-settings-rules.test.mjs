// agent-settings-rules.test.mjs — правила окна «Настройки»: провайдеры по харнесу, модели роли, сохранение выбора
// при смене харнеса/провайдера и предупреждение о ключе провайдера.
import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredModel, mergeModels, modelsFor, modelsOfProvider, pickProvider, providerOfRoute, providersForHarness, warnForProvider } from "./ui/agent-settings-rules.js";

const API = {
    providers: [
        { id: "polza", label: "Polza AI", requiresEnv: "POLZA_AI_API_KEY", models: [{ id: '["polza","deepseek/deepseek-v4.1-flash"]', label: "DeepSeek 4.1 Flash (Polza)" }] },
        { id: "openrouter", label: "OpenRouter", models: ["anthropic/claude-opus"] },
    ],
    models: { claude: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, "claude-opus-4-6"], codex: [], acp: [] },
};

test("необязательная роль Claude остаётся пустой и сохраняет явно заданную модель", () => {
    const models = ["opus", "sonnet"];
    assert.equal(mergeModels("", models, "", true), "");
    assert.equal(mergeModels("sonnet", models, "", true), "sonnet");
    assert.equal(mergeModels("", models, ""), "opus");
    assert.equal(configuredModel("codex", [], "", true), "", "свободный ввод Codex пустой по умолчанию");
});

test("провайдеры есть только у acp: у claude и codex выбора провайдера нет", () => {
    assert.deepEqual(
        providersForHarness(API.providers, "acp").map((p) => p.id),
        ["polza", "openrouter"],
    );
    assert.deepEqual(providersForHarness(API.providers, "claude"), []);
    assert.deepEqual(providersForHarness(API.providers, "codex"), []);
    assert.deepEqual(providersForHarness(null, "acp"), []);
});

test("необязательная роль Claude остаётся пустой и сохраняет явно заданную модель", () => {
    const models = ["opus", "sonnet"];
    assert.equal(mergeModels("", models, "", true), "");
    assert.equal(mergeModels("sonnet", models, "", true), "sonnet");
    assert.equal(mergeModels("", models, ""), "opus");
});

test("acp: модели выбранного провайдера — селект, строки и объекты приводятся к {id,label}", () => {
    assert.deepEqual(modelsFor(API, "acp", "polza"), { kind: "select", options: [{ id: '["polza","deepseek/deepseek-v4.1-flash"]', label: "DeepSeek 4.1 Flash (Polza)" }] });
    assert.deepEqual(modelsFor(API, "acp", "openrouter"), { kind: "select", options: [{ id: "anthropic/claude-opus", label: "anthropic/claude-opus" }] });
    assert.deepEqual(modelsFor(API, "acp", "нет-такого"), { kind: "select", options: [] });
});

test("claude — модели из models.claude, codex — свободный ввод, неизвестному харнесу — пустой селект", () => {
    assert.deepEqual(modelsFor(API, "claude", "polza"), {
        kind: "select",
        options: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, { id: "claude-opus-4-6", label: "claude-opus-4-6" }],
    });
    assert.deepEqual(modelsFor(API, "codex", ""), { kind: "input", options: [] });
    assert.deepEqual(modelsFor({}, "claude", ""), { kind: "select", options: [] });
});

test("выбранная модель остаётся, если есть в новом списке, иначе берётся сохранённая", () => {
    assert.equal(mergeModels("a", ["b", "c"], "c"), "c");
    assert.equal(mergeModels("b", ["b", "c"], "a"), "b");
    assert.equal(mergeModels("", ["b", "c"], ""), "b");
});

test("модели нет в новом списке и сохранять нечего — первая или пусто", () => {
    assert.equal(mergeModels('["polza","старая"]', ["новая", "другая"], '["polza","старая"]'), "новая");
    assert.equal(mergeModels("", [], "старая"), "");
    assert.equal(mergeModels(null, null, null), "");
});

test("предупреждение провайдера: нужен <ENV>, иначе пусто", () => {
    assert.equal(warnForProvider(API.providers[0]), "нужен POLZA_AI_API_KEY");
    assert.equal(warnForProvider(API.providers[1]), "");
    assert.equal(warnForProvider(null), "");
});

test("провайдер роли — из маршрута: deepseek-official показываем как deepseek, мусор — пусто", () => {
    assert.equal(providerOfRoute('["plusvibe","deepseek-v4.1-flash-1017"]'), "plusvibe");
    assert.equal(providerOfRoute('["deepseek-official","deepseek-v4-flash"]'), "deepseek");
    assert.equal(providerOfRoute("не маршрут"), "");
    assert.equal(providerOfRoute(""), "");
});

test("провайдер для селекта: названный, если есть, иначе первый из списка", () => {
    assert.equal(pickProvider(API.providers, "openrouter"), "openrouter");
    assert.equal(pickProvider(API.providers, "нет-такого"), "polza");
    assert.equal(pickProvider([], "polza"), "polza");
    assert.equal(pickProvider(null, ""), "");
});

test("модели провайдера: [{id,label}], неизвестный провайдер — пусто", () => {
    assert.deepEqual(modelsOfProvider(API.providers, "polza"), [{ id: '["polza","deepseek/deepseek-v4.1-flash"]', label: "DeepSeek 4.1 Flash (Polza)" }]);
    assert.deepEqual(modelsOfProvider(API.providers, "нет-такого"), []);
    assert.deepEqual(modelsOfProvider(null, "polza"), []);
});
test("загрузка настроек Codex сохраняет модель со свободным вводом, а Claude использует каталог", () => {
    const codex = modelsFor({}, "codex");
    const claude = modelsFor({ models: { claude: ["opus", "sonnet"] } }, "claude");
    assert.equal(configuredModel("codex", codex.options, "gpt-6.2-sol"), "gpt-6.2-sol");
    assert.equal(configuredModel("codex", codex.options, ""), "");
    assert.equal(configuredModel("claude", claude.options, "sonnet"), "sonnet");
    assert.equal(configuredModel("claude", claude.options, "unknown"), "opus");
});
