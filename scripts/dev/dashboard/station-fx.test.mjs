// station-fx.test.mjs — сцены станций: у каждой станции из stations.mjs есть тема, чужая не ломает рельс.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FX = await import("./ui/station-fx.js");
const stationsSrc = readFileSync(path.join(DIR, "stations.mjs"), "utf8");
// Только массив STATIONS: ниже в файле `id:` встречается и у действий, их сцены не касаются.
const from = stationsSrc.indexOf("export const STATIONS = [");
const to = stationsSrc.indexOf("\n];", from);
const arr = from >= 0 && to > from ? stationsSrc.slice(from, to) : "";
const ids = [...arr.matchAll(/id: "([a-z]+)"/g)].map((m) => m[1]);

test("у каждой станции есть сцена: глиф, класс и подпись действия", () => {
    const known = ids.filter((id) => !["clarify"].includes(id));
    assert.ok(known.length >= 10, "станции прочитались из stations.mjs");
    for (const id of known) {
        const fx = FX.stationFx(id);
        assert.ok(fx.glyph && fx.glyph !== "•", id + ": глиф");
        assert.ok(fx.cls && fx.cls !== "plain", id + ": класс сцены");
        assert.ok(fx.what.length > 3, id + ": подпись, чем занят вагон");
    }
});

test("неизвестная станция не ломает рельс", () => {
    assert.deepEqual(FX.stationFx("нет-такой"), { cls: "plain", glyph: "•", what: "" });
    assert.equal(FX.stationHint("нет-такой", "Станция"), "");
});

test("подпись станции собирается из глифа и названия", () => {
    assert.equal(FX.stationHint("tests", "Тесты"), "🧪 Тесты");
    assert.equal(FX.stationHint("guards", "Гарды"), "🛡️ Гарды");
});
