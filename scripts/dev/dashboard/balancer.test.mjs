// balancer.test.mjs — балансировщик ролей: бесплатная основная модель, платный резерв по лимиту.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.DASH_DRY = "1";
process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "balancer-test-"));
{
    const demo = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "fixtures", "project.demo.json"), "utf8"));
    const file = path.join(process.env.DASH_DATA, "project.json");
    fs.writeFileSync(file, JSON.stringify({ ...demo, agent: { ...(demo.agent || {}), fallbacks: { slot: "opencode-go/deepseek-v4.1-flash", review: "opencode-go/deepseek-v4.1-flash" } } }));
    process.env.DISPATCHER_PROJECT = file;
}
const B = await import("./balancer.mjs");

test("связка роли: основная + резерв без повторов, пустые выкидываются", () => {
    assert.deepEqual(B.chainFor("slot", "opencode/deepseek-v4.1-flash-free"), ["opencode/deepseek-v4.1-flash-free", "opencode-go/deepseek-v4.1-flash"]);
    assert.deepEqual(B.chainFor("visual", "opencode/nemotron-3.5-super-vl-free"), ["opencode/nemotron-3.5-super-vl-free"]);
    assert.deepEqual(B.chainFor("slot", ""), ["opencode-go/deepseek-v4.1-flash"]);
    assert.deepEqual(B.chainFor("orch", "x"), ["x"], "у оркестратора резерва нет");
});

test("резерв эпика сильнее общего", () => {
    assert.equal(B.fallbackModel("slot", { fallbacks: { slot: "opencode-go/qwen4-max" } }), "opencode-go/qwen4-max");
    assert.equal(B.fallbackModel("slot", {}), "opencode-go/deepseek-v4.1-flash");
});

test("лимит отличается от отказа по делу", () => {
    assert.equal(B.isLimitError("provider.free-limit: Free usage limit reached"), true);
    assert.equal(B.isLimitError('{"type":"error","error":{"type":"FreeUsageLimitError"}}'), true);
    assert.equal(B.isLimitError("HTTP 429 Too Many Requests"), true);
    assert.equal(B.isLimitError("402 INSUFFICIENT_BALANCE"), true);
    assert.equal(B.isLimitError("тесты красные: 3 падения"), false);
    assert.equal(B.isLimitError(""), false);
});

test("лимит на бесплатной — повтор на резерве, в отчёте видно, что сработал резерв", async () => {
    const calls = [];
    const r = await B.runWithFallback({
        role: "slot",
        primary: "opencode/deepseek-v4.1-flash-free",
        run: async (model) => {
            calls.push(model);
            if (model.endsWith("-free")) return { ok: false, text: "", err: "provider.free-limit: Free usage limit reached" };
            return { ok: true, text: "готово", err: "" };
        },
    });
    assert.deepEqual(calls, ["opencode/deepseek-v4.1-flash-free", "opencode-go/deepseek-v4.1-flash"]);
    assert.equal(r.result.ok, true);
    assert.equal(r.usedFallback, true);
    assert.equal(r.model, "opencode-go/deepseek-v4.1-flash");
});

test("отказ по существу (не лимит) резерв не трогает", async () => {
    const calls = [];
    const r = await B.runWithFallback({
        role: "slot",
        primary: "opencode/deepseek-v4.1-flash-free",
        run: async (model) => {
            calls.push(model);
            return { ok: false, text: "", err: "тесты красные" };
        },
    });
    assert.deepEqual(calls, ["opencode/deepseek-v4.1-flash-free"]);
    assert.equal(r.usedFallback, false);
});

test("обе модели в лимите — возвращается последний отказ, попытки видны", async () => {
    const r = await B.runWithFallback({
        role: "slot",
        primary: "opencode/deepseek-v4.1-flash-free",
        run: async () => ({ ok: false, text: "", err: "429 free-limit" }),
    });
    assert.equal(r.result.ok, false);
    assert.equal(r.tried.length, 2);
    assert.equal(r.usedFallback, true);
});

test("разрешённое умолчание запускает ревью с пустым именем перед резервной моделью", async () => {
    const run = async (model) => model ? { ok: true } : { ok: false, err: "429 rate limit" };
    const opts = { role: "review", primary: "", epic: { fallbacks: { review: "reserve" } }, run };
    const selected = await B.runWithFallback({ ...opts, useDefault: true });
    assert.deepEqual(selected.tried, ["", "reserve"]);
    assert.equal(selected.usedFallback, true);
    assert.deepEqual((await B.runWithFallback(opts)).tried, ["reserve"]);
});

test("номер строки, счётчик и упоминание квоты не переключают модель", async () => {
    const { failKind } = await import("./turn-rules.mjs");
    for (const msg of ["warning: file.ts:429:11","processed 1402 files","quota.ts","quota remaining: 100","HTTP 4290"]) {
        assert.equal(B.isLimitError(msg), false, msg);
        assert.equal(failKind(msg), "other", msg);
    }
});
