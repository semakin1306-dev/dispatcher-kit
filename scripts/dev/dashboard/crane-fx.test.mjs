// crane-fx.test.mjs — кран: у каждой станции своя сцена, движение в разумных пределах, без DOM — заглушка.
import { test } from "node:test";
import assert from "node:assert/strict";

const C = await import("./ui/crane-fx.js");
const FX = await import("./ui/station-fx.js");

test("у каждой станции есть своя сцена крана и движения в пределах", () => {
    for (const fx of Object.values(FX.STATION_FX)) {
        const m = C.motionFor(fx.cls);
        assert.equal(typeof m, "function", fx.cls);
        for (let t = 0; t < 8; t += 0.13) {
            const { hook, jib } = m(t);
            assert.ok(hook >= -0.01 && hook <= 14.01, fx.cls + ": крюк " + hook);
            assert.ok(Math.abs(jib) <= 360.01, fx.cls + ": стрела " + jib);
        }
    }
});

test("сцены станций различаются, а не одна на всех", () => {
    const at = (cls) => JSON.stringify([C.motionFor(cls)(1.1), C.motionFor(cls)(2.2)]);
    const seen = new Set(["repair", "scan", "flask", "loop", "stamp", "drop"].map(at));
    assert.ok(seen.size >= 4, "хотя бы четыре разные сцены");
    assert.notEqual(at("scan"), at("repair"));
});

test("монтаж без DOM — заглушка, а не падение", () => {
    const m = C.mountCraneFx(null);
    assert.equal(m.count(), 0);
    assert.doesNotThrow(() => m.stop());
});
