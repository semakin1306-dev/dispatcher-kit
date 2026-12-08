// accept-triage-rules.test.mjs — красный приёмки: продукт, спека, данные стенда или окружение.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TRIAGE_KINDS, autoRetryDecision, triageAcceptFailure, triageSummary } from "./accept-triage-rules.mjs";

test("сеть и стенд — окружение, повторяем", () => {
    const cases = [
        "net::ERR_CONNECTION_CLOSED at https://demo.staging.example/",
        "Error: connect ECONNREFUSED 127.0.0.1:3000",
        "GET /store/me 502 Bad Gateway",
        "429 Too Many Requests",
        "JavaScript heap out of memory",
        "ждите: стенд не готов, попытка 3 из 10",
        "TLS handshake failed",
    ];
    for (const text of cases) {
        const r = triageAcceptFailure(text);
        assert.equal(r.kind, "env", text);
        assert.equal(r.action, "retry", text);
        assert.equal(r.retry, true, text);
        assert.match(r.why, /окружение\/сеть/, text);
    }
});

test("сиды, персоны, вторая витрина, пустая таблица — данные стенда, не продукт", () => {
    const cases = [
        "seed2 упал: SEED_CPA_MOCK=1 не добавил строк",
        "вторая витрина не найдена: нет чужого оффера",
        "TableNotFoundException: product_event",
        "нет данных: посеянные клики за сутки: 0",
        "персона cpa-operator не вошла",
        "стенд отстал от staging на 27 вливов",
    ];
    for (const text of cases) {
        const r = triageAcceptFailure(text);
        assert.equal(r.kind, "data", text);
        assert.equal(r.action, "stand", text);
        assert.equal(r.retry, false, text);
    }
});

test("утверждение/локатор — спека", () => {
    const cases = [
        "expect(received).toBe(expected) // Object.is equality",
        "strict mode violation: locator resolved to 2 elements",
        "getByRole('heading', { name: 'Статистика' }) not found",
        "Test timeout of 30000ms exceeded",
        "Cannot find module './fixtures'",
    ];
    for (const text of cases) {
        const r = triageAcceptFailure(text);
        assert.equal(r.kind, "spec", text);
        assert.equal(r.action, "spec", text);
    }
});

test("500 и падение рендера — продукт", () => {
    const cases = [
        "500 Internal Server Error",
        "statusCode: 500, __NUXT__ error",
        "Cannot access 'integrationBaseUrl' before initialization",
        "TypeError: Cannot read properties of undefined (reading 'id')",
    ];
    for (const text of cases) {
        const r = triageAcceptFailure(text);
        assert.equal(r.kind, "product", text);
        assert.equal(r.action, "code", text);
    }
});

test("пустой вывод — человеку, ручные пункты без авто — тоже", () => {
    assert.equal(triageAcceptFailure("").kind, "unknown");
    const r = triageAcceptFailure("чек-лист: всё проверено руками", { items: [{ how: "manual" }, { how: "manual" }] });
    assert.equal(r.kind, "unknown");
    assert.match(r.why, /ручные пункты/);
});

test("метка пункта [iN] не делает любой красный «спекой»", () => {
    assert.equal(triageAcceptFailure("[i1] 500 Internal Server Error").kind, "product");
    assert.equal(triageAcceptFailure("[i1] getByRole('heading') not found").kind, "spec");
    assert.equal(triageAcceptFailure("[i1] просто упало без причины").kind, "unknown");
});

test("порядок классов: окружение важнее assertion, данные важнее assertion", () => {
    assert.equal(triageAcceptFailure("expected 0 to be 1, но net::ERR_CONNECTION_CLOSED").kind, "env");
    assert.equal(triageAcceptFailure("expected 0 to be 1, но таблица пуста: нет данных").kind, "data");
});

test("повтор только окружения, не больше лимита и не при трёх красных подряд", () => {
    assert.deepEqual(autoRetryDecision("env", { attempts: 0 }), { ok: true, why: "сбой окружения — один повтор без правки кода" });
    assert.equal(autoRetryDecision("env", { attempts: 1 }).ok, false);
    assert.equal(autoRetryDecision("env", { attempts: 0, redStreak: 3 }).ok, false);
    assert.equal(autoRetryDecision("spec", { attempts: 0 }).ok, false);
    assert.equal(autoRetryDecision("data").ok, false);
    assert.equal(autoRetryDecision("product").ok, false);
});

test("сводка: счёт по классам и первое действие", () => {
    const rows = [
        { kind: "spec" }, { kind: "spec" }, { kind: "env" }, { kind: "data" }, { kind: "unknown" }, null,
    ];
    const s = triageSummary(rows);
    assert.equal(s.total, 5);
    assert.deepEqual(s.by, { env: 1, data: 1, spec: 2, product: 0, unknown: 1 });
    assert.equal(s.first, "env");
    assert.equal(s.action, "retry");
    assert.deepEqual(TRIAGE_KINDS, ["env", "data", "spec", "product", "unknown"]);
});
