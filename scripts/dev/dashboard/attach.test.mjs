// attach.test.mjs — скриншоты из буфера: сигнатура вместо content-type, файл только внутри папки вложений,
// путь к файлу в ответе — его читает агент.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-attach-"));
process.env.DASH_DATA = TMP;
const A = await import("./attach.mjs");
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const png = (...tail) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tail)]);
const jpg = () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);

test("картинка распознаётся по сигнатуре: PNG, JPEG, GIF, WebP; текст и SVG — нет", () => {
    assert.equal(A.sniffImage(png(0, 0, 0, 0)), "png");
    assert.equal(A.sniffImage(jpg()), "jpg");
    assert.equal(A.sniffImage(Buffer.from("GIF89a" + "x".repeat(10))), "gif");
    assert.equal(A.sniffImage(Buffer.from("RIFF0000WEBP" + "x".repeat(4))), "webp");
    assert.equal(A.sniffImage(Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")), "");
    assert.equal(A.sniffImage(Buffer.from("не картинка, а текст")), "");
    assert.equal(A.sniffImage(Buffer.alloc(0)), "");
});

test("имя файла: папка по дате, расширение по сигнатуре, случайный хвост", () => {
    const n = A.attachName("png", new Date(2026, 11, 5, 9, 7, 3).getTime(), "abcd1234");
    assert.equal(n, "2026-12-05/attach-090703-abcd1234.png");
});

test("путь вложения — только внутри папки вложений", () => {
    assert.ok(A.attachPath("2026-12-05/attach-x.png"));
    assert.equal(A.attachPath("../secret.txt"), null);
    assert.equal(A.attachPath("/etc/passwd"), null);
});

test("скриншот сохраняется файлом и отдаётся с абсолютным путём для агента", () => {
    const r = A.saveAttachment(png(1, 2, 3, 4), { token: "t0k", now: new Date(2026, 11, 5, 10, 0, 0).getTime() });
    assert.ok(r.file && fs.existsSync(r.file), "файл на месте: " + r.file);
    assert.equal(path.basename(r.file).slice(0, 7), "attach-");
    assert.match(r.url, /^\/api\/attach\?t=t0k&p=/);
    assert.equal(r.kind, "image/png");
});

test("не картинка и слишком большой файл — отказ с причиной", () => {
    assert.match(A.saveAttachment(Buffer.from("hello world, not an image")).error, /не картинка/);
    const big = Buffer.concat([png(0, 0), Buffer.alloc(A.ATTACH_MAX)]);
    assert.match(A.saveAttachment(big).error, /больше/);
});
