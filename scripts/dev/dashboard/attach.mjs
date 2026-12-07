// attach.mjs — вложения сообщений агентам и диспетчеру: скриншот из буфера сохраняется файлом и отдаётся странице.
// Картинку агенту передаёт не бинарный канал, а путь к файлу в тексте сообщения: его читает любая модель с доступом
// к файлам (Claude Code, Codex, ACP/DSH), а не только те, что умеют блоки изображений. Только картинки — SVG и
// произвольные файлы не берём: это поле для скриншота, а не файлохранилище.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA } from "./config.mjs";

/** Папка вложений: данные диспетчерской, а не репозиторий проекта. */
export const ATTACH_DIR = path.join(DATA, "attachments");
/** Предел одного скриншота: 12 МБ — с запасом на 4K-снимок, но не больше памяти сервера. */
export const ATTACH_MAX = 12 * 1024 * 1024;

/** Расширение по сигнатуре файла: доверяем байтам, а не content-type из браузера. */
export function sniffImage(buf) {
    if (!buf || buf.length < 12)
        return "";
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a)
        return "png";
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
        return "jpg";
    const head = buf.subarray(0, 12).toString("latin1");
    if (head.startsWith("GIF87a") || head.startsWith("GIF89a"))
        return "gif";
    if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP")
        return "webp";
    return "";
}

const EXT_MIME = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/** Имя файла: дата/время + случайный хвост; расширение — по сигнатуре, а не по имени из буфера. */
export function attachName(ext, now = Date.now(), rand = crypto.randomBytes(4).toString("hex")) {
    const d = new Date(now), p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}/attach-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${rand}.${ext}`;
}

/** Абсолютный путь вложения по относительному, только внутри ATTACH_DIR (иначе null). */
export function attachPath(rel) {
    const full = path.resolve(ATTACH_DIR, String(rel || ""));
    return full.startsWith(path.resolve(ATTACH_DIR) + path.sep) ? full : null;
}

/** Сохранить скриншот из буфера → { file, rel, url, name } или { error }. */
export function saveAttachment(buf, { token = "", now = Date.now() } = {}) {
    const ext = sniffImage(buf);
    if (!ext)
        return { error: "это не картинка: вставьте скриншот (PNG, JPEG, GIF или WebP)" };
    if (buf.length > ATTACH_MAX)
        return { error: "скриншот больше " + Math.round(ATTACH_MAX / 1048576) + " МБ" };
    const rel = attachName(ext, now), full = path.join(ATTACH_DIR, rel);
    try {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, buf);
    }
    catch (e) {
        return { error: "не удалось сохранить скриншот: " + e.message };
    }
    return { file: full, rel, url: "/api/attach?t=" + encodeURIComponent(token) + "&p=" + encodeURIComponent(rel), name: path.basename(rel), kind: EXT_MIME[ext] };
}

/** Тело запроса целиком, но не больше limit: чужие мегабайты не должны забивать память сервера. */
export const readRaw = (req, limit = ATTACH_MAX) => new Promise((resolve) => {
    const chunks = [];
    let size = 0, done = false;
    const fail = (error) => {
        if (done) return;
        done = true;
        resolve({ error });
    };
    req.on("data", (d) => {
        size += d.length;
        if (size > limit)
            return fail("скриншот больше " + Math.round(limit / 1048576) + " МБ");
        chunks.push(d);
    });
    req.on("end", () => {
        if (done) return;
        done = true;
        resolve({ buf: Buffer.concat(chunks) });
    });
    req.on("error", () => fail("соединение оборвалось"));
});

/** /api/attach: GET — отдать файл по токену, POST — сохранить скриншот из буфера. */
export async function attachHttp(req, res, url, { send, token }) {
    if (req.method === "GET") {
        if (String(url.searchParams.get("t") || "") !== token)
            return send(res, 403, { error: "нет токена" });
        const full = attachPath(url.searchParams.get("p") || "");
        if (!full)
            return send(res, 403, { error: "путь вне вложений" });
        let buf;
        try {
            buf = fs.readFileSync(full);
        }
        catch {
            return send(res, 404, { error: "нет такого вложения" });
        }
        const ext = path.extname(full).slice(1).toLowerCase(), type = EXT_MIME[ext] || "application/octet-stream";
        res.writeHead(200, { "content-type": type, "content-length": buf.length, "cache-control": "private, max-age=60" });
        return res.end(buf);
    }
    if (req.method !== "POST")
        return send(res, 405, { error: "только GET или POST" });
    if (req.headers["x-dash-token"] !== token)
        return send(res, 403, { error: "нет токена запуска: обновите страницу" });
    const r = await readRaw(req);
    if (r.error)
        return send(res, 413, { error: r.error });
    const saved = saveAttachment(r.buf, { token });
    if (saved.error)
        return send(res, 400, { error: saved.error });
    return send(res, 200, { ok: true, ...saved });
}
