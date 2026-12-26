import { test } from "node:test";
import assert from "node:assert/strict";
import { importImpact } from "./impact.mjs";

const route = "src/api/catalog/items/[id]/route.ts";
const handler = "export async function PATCH() {}";
const analyse = (files, changed) => importImpact(Object.keys(files),
    Object.keys(files).filter(f => f.endsWith(".spec.ts")), changed, f => files[f], ["src"]);

test("HTTP — точный путь, метод, параметр, строка запроса и общий клиент", () => {
    const result = analyse({
        [route]: handler,
        "edit.spec.ts": 'api.patch("/catalog/items/12?mode=x")',
        "read.spec.ts": 'api.get("/catalog/items/12")',
        "child.spec.ts": 'api.patch("/catalog/items/12/log")',
        "other.spec.ts": 'api.patch("/catalog/items-old/12")',
        "helper.ts": 'api.patch(`${base}/catalog/items/${id}/`)',
        "client.spec.ts": 'import {edit} from "./helper"',
        "url.spec.ts": 'const url = "/catalog/items/22"',
    }, [route]);
    assert.deepEqual(result.hits.sort(), ["client.spec.ts","edit.spec.ts","url.spec.ts"]);
    assert.equal(result.unknown.length, 0);
});

test("HTTP через реэкспорт дополняет прямой импорт", () => {
    const result = analyse({
        "src/lib/editor.ts":"export const edit = 1",
        "src/lib/index.ts":'export {edit} from "./editor"',
        [route]: 'import {edit} from "@/lib"; ' + handler,
        "edit.spec.ts": 'api.patch("/catalog/items/1")',
        "unit.spec.ts": 'import {edit} from "./src/lib/editor"',
    }, ["src/lib/editor.ts"]);
    assert.deepEqual(result.hits.sort(), ["edit.spec.ts","unit.spec.ts"]);
    assert.equal(result.imports, 1);
    assert.equal(result.http, 1);
});

test("если точного адреса нет, выбрать соседей, без соседей оставить путь неизвестным", () => {
    const files = { [route]: handler, "other.spec.ts": 'api.get("/accounts/5")' };
    assert.deepEqual(analyse(files,[route]).unknown, [route]);
    files["catalog.spec.ts"] = 'api.get("/catalog/items/42/log")';
    const result = analyse(files,[route]);
    assert.deepEqual(result.modules, ["/catalog/items"]);
    assert.deepEqual(result.hits, ["catalog.spec.ts"]);
});

test("неразрешённый импорт в модуле — тесты модуля и его потребителей", () => {
    const changed = "src/modules/orders/handler.ts";
    const result = analyse({
        [changed]: "", "src/modules/orders/lib.ts": "",
        "src/modules/orders/unit.spec.ts": "", "src/modules/other/unit.spec.ts": "",
        "use.spec.ts": 'import {x} from "./src/modules/orders/lib"'
    }, [changed]);
    assert.deepEqual(result.hits.sort(),["src/modules/orders/unit.spec.ts","use.spec.ts"]);
    assert.deepEqual(result.modules,["src/modules/orders"]);
});

test("HTTP — параметры в конце шаблонного адреса сохраняют связь с обработчиком", () => {
    const path = "src/api/catalog/stats/route.ts";
    const result = analyse({
        [path]: "export async function GET() {}",
        "short.spec.ts": 'api.get(`/catalog/stats${qs}`)',
        "long.spec.ts": 'api.get(`${base}/catalog/stats${params.toString()}`)',
        "other.spec.ts": 'api.get(`/catalog/items${qs}`)',
    }, [path]);
    assert.deepEqual(result.hits.sort(), ["long.spec.ts", "short.spec.ts"]);
});
