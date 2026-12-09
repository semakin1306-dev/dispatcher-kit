// Готовность стенда перед приёмкой: проба по адресу (не 5xx) или командой, с повторами.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-ready-"));
process.env.DASH_DRY = "1";
after(() => fs.rmSync(process.env.DASH_DATA, { recursive: true, force: true }));
await import("./wiring.mjs");
const { waitStandReady, standPassport, STAND_FACTS_FILE } = await import("./accept.mjs");

test("стенд отвечает 502, потом 200 — ждём; все попытки 502 — не готов; без адреса и команды — сразу готов", async () => {
    const seq = [502, 502, 200], logs = [];
    const fetchFn = async () => ({ status: seq.shift() });
    const r = await waitStandReady({ ready: { url: "http://stand", tries: 5, pauseSec: 0 }, fetchFn, write: (x) => logs.push(x), sleepMs: async () => { } });
    assert.deepEqual([r.ok, r.tries], [true, 3]);
    assert.equal(logs.length, 2);
    const bad = await waitStandReady({ ready: { url: "http://stand", tries: 3, pauseSec: 0 }, fetchFn: async () => { throw new Error("ECONNREFUSED"); }, sleepMs: async () => { } });
    assert.equal(bad.ok, false);
    assert.match(bad.why, /ECONNREFUSED/);
    assert.equal((await waitStandReady({ ready: { tries: 3 }, url: "" })).ok, true);
    const byCmd = [1, 0];
    const c = await waitStandReady({ ready: { cmd: "probe", tries: 3, pauseSec: 0 }, run: async () => byCmd.shift(), sleepMs: async () => { } });
    assert.deepEqual([c.ok, c.tries], [true, 2]);
});

test("паспорт стенда: файла нет — null; не готов — блокеры; готов — ready и source", () => {
    assert.equal(standPassport(), null);
    fs.writeFileSync(STAND_FACTS_FILE, JSON.stringify({ at: 1, source: "тест", facts: { standUrl: true, acceptRun: true, personas: false, seedIdempotent: false } }));
    const bad = standPassport();
    assert.equal(bad.ready, false);
    assert.equal(bad.at, 1);
    assert.equal(bad.source, "тест");
    assert.match(bad.blockers.join("; "), /Персоны стенда/);
    const readyButNoShop = {
        standUrl: true, acceptRun: true, personas: true, seedIdempotent: true,
        secondShop: false, secondNetwork: true, demoHost: true, demoEnv: true, missingSpecs: 0,
    };
    fs.writeFileSync(STAND_FACTS_FILE, JSON.stringify(readyButNoShop));
    const ok = standPassport();
    assert.equal(ok.ready, true);
    assert.equal(ok.warnings.length, 1);
    fs.rmSync(STAND_FACTS_FILE, { force: true });
});
