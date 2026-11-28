// Ключ «orchestrator» в API: однозначен, только если эпик назван (?epic=, заголовок страницы) или открыт один.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-alias-"));
process.env.DASH_DRY = "1";
after(() => fs.rmSync(process.env.DASH_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
await import("./wiring.mjs");
const { S } = await import("./state.mjs");
const { orchAmbiguity } = await import("./http.mjs");

test("два эпика и запрос без эпика — неоднозначно (ночь 27.11); эпик назван или эпик один — однозначно", () => {
    S.EPICS = [{ id: "cpa-scaleo-night", slots: [] }, { id: "cpa-scaleo-main", slots: [] }];
    const req = (h = {}) => ({ headers: h }), u = (q = "") => new URL("http://127.0.0.1/api/agent/send" + q);
    assert.match(orchAmbiguity(req(), u()), /неоднозначен: открыто эпиков 2 \(cpa-scaleo-night, cpa-scaleo-main\).*orchestrator@<эпик>/);
    assert.equal(orchAmbiguity(req(), u("?epic=cpa-scaleo-main")), "");
    assert.equal(orchAmbiguity(req({ "x-dash-epic": "cpa-scaleo-night" }), u()), "", "страница шлёт свой эпик заголовком");
    assert.notEqual(orchAmbiguity(req(), u("?epic=нет-такого")), "", "неизвестный эпик — не назван");
    S.EPICS = [{ id: "one", slots: [] }];
    assert.equal(orchAmbiguity(req(), u()), "");
});
