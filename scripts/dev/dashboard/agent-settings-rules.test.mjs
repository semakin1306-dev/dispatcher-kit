// agent-settings-rules.test.mjs — правила окна «Настройки»: провайдеры по харнесу, модели роли, сохранение выбора
// при смене харнеса/провайдера и предупреждение о ключе провайдера.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeModels, modelsFor, providersForHarness, warnForProvider } from "./ui/agent-settings-rules.js";

const API = {
    providers: [
        { id: "polza", label: "Polza AI", requiresEnv: "POLZA_AI_API_KEY", models: [{ id: '["polza","deepseek/deepseek-v4.1-flash"]', label: "DeepSeek 4.1 Flash (Polza)" }] },
        { id: "openrouter", label: "OpenRouter", models: ["anthropic/claude-opus"] },
    ],
    models: { claude: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, "claude-opus-4-6"], codex: [], acp: [] },
};

test("провайдеры есть только у acp: у claude и codex выбора провайдера нет", () => {
    assert.deepEqual(
        providersForHarness(API.providers, "acp").map((p) => p.id),
        ["polza", "openrouter"],
    );
    assert.deepEqual(providersForHarness(API.providers, "claude"), []);
    assert.deepEqual(providersForHarness(API.providers, "codex"), []);
    assert.deepEqual(providersForHarness(null, "acp"), []);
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
