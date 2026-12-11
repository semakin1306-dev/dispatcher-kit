// readBody: промис всегда разрешается — при обычном JSON, превышении лимита (> 20 000 знаков), обрыве и ошибке.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-readbody-"));
process.env.DASH_DRY = "1";
after(() => fs.rmSync(process.env.DASH_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
await import("./wiring.mjs");
const { readBody } = await import("./http.mjs");

function fakeReq() {
    const req = new EventEmitter();
    req.destroyed = false;
    req.setEncoding = () => {};
    req.destroy = () => {
        req.destroyed = true;
    };
    return req;
}

function withTimeout(p, ms = 500) {
    let t;
    return Promise.race([
        p.finally(() => clearTimeout(t)),
        new Promise((_, rej) => {
            t = setTimeout(() => rej(new Error("таймаут ожидания readBody (" + ms + " мс)")), ms);
        }),
    ]);
}

test("readBody: обычный и кривой JSON", async () => {
    const r1 = fakeReq();
    const p1 = withTimeout(readBody(r1));
    r1.emit("data", "{\"ok\":true,\"n\":42}");
    r1.emit("end");
    assert.deepEqual(await p1, { ok: true, n: 42 });

    const r2 = fakeReq();
    const p2 = withTimeout(readBody(r2));
    r2.emit("data", "{кривой");
    r2.emit("end");
    assert.deepEqual(await p2, {});
});

test("readBody: тело > 20 000 знаков + close разрешает промис с {} и рвёт поток", async () => {
    const req = fakeReq();
    const p = withTimeout(readBody(req), 500);
    req.emit("data", "x".repeat(25000));
    req.emit("close");
    const out = await p;
    assert.equal(req.destroyed, true, "при превышении лимита вызывается req.destroy()");
    assert.deepEqual(out, {});
});

test("readBody: событие error разрешает промис с {}", async () => {
    const req = fakeReq();
    const p = withTimeout(readBody(req), 500);
    req.emit("error", new Error("ECONNRESET"));
    assert.deepEqual(await p, {});
});

test("readBody: событие aborted разрешает промис с {}", async () => {
    const req = fakeReq();
    const p = withTimeout(readBody(req), 500);
    req.emit("aborted");
    assert.deepEqual(await p, {});
});
