// visual.test.mjs — визуальный приёмщик: какие страницы снимать, как кладётся снимок и как разбирается вердикт.
// Сам Chrome и живая модель тут не запускаются: тесты держат раскладку маршрутов и разбор ответа, а снимок
// проверяется на подставной функции spawn.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";

process.env.DASH_DRY = "1";
process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "visual-test-"));

const V = await import("./visual.mjs");

test("страницы правки: статьи и статические страницы дают маршруты, динамические и чужие файлы пропускаются", () => {
    const patch = [
        "diff --git a/apps/support/src/content/articles/storefront/prinimat-zayavki-klientov.md b/apps/support/src/content/articles/storefront/prinimat-zayavki-klientov.md",
        "diff --git a/apps/support/src/pages/index.astro b/apps/support/src/pages/index.astro",
        "diff --git a/apps/support/src/pages/storefront.astro b/apps/support/src/pages/storefront.astro",
        "diff --git a/apps/support/src/pages/[section].astro b/apps/support/src/pages/[section].astro",
        "diff --git a/apps/support/src/content/articles/storefront/prinimat-zayavki-klientov.md b/apps/support/src/content/articles/storefront/prinimat-zayavki-klientov.md",
        "diff --git a/apps/support/src/components/portal.ts b/apps/support/src/components/portal.ts",
        "diff --git a/scripts/dev/x.mjs b/scripts/dev/x.mjs",
    ].join("\n");
    assert.deepEqual(V.changedRoutes(patch), ["/storefront/prinimat-zayavki-klientov", "/", "/storefront"]);
});

test("страницы правки: больше шести не снимаем — первые по порядку", () => {
    const patch = Array.from({ length: 9 }, (_, i) => "diff --git a/apps/support/src/pages/p" + i + ".astro b/apps/support/src/pages/p" + i + ".astro").join("\n");
    assert.equal(V.changedRoutes(patch).length, V.SHOTS_MAX);
});

test("файл собранной страницы: одностраничник .html и вложенный index.html", () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), "visual-dist-"));
    fs.writeFileSync(path.join(dist, "storefront.html"), "<html></html>");
    fs.mkdirSync(path.join(dist, "storefront", "x"), { recursive: true });
    fs.writeFileSync(path.join(dist, "storefront", "x", "index.html"), "<html></html>");
    fs.writeFileSync(path.join(dist, "index.html"), "<html></html>");
    assert.equal(V.routeFile(dist, "/"), path.join(dist, "index.html"));
    assert.equal(V.routeFile(dist, "/storefront"), path.join(dist, "storefront.html"));
    assert.equal(V.routeFile(dist, "/storefront/x"), path.join(dist, "storefront", "x", "index.html"));
    assert.equal(V.routeFile(dist, "/нет-такой"), "");
});

test("снимки: без сборки — пустой список, приёмка переживает это воздержанием", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "visual-nodist-"));
    assert.deepEqual(await V.takeShots(cwd, ["/storefront"], path.join(cwd, "shots")), []);
});

test("снимки: Chrome получает файл, размер окна и путь картинки", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "visual-shot-"));
    fs.mkdirSync(path.join(cwd, "apps/support/dist"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "apps/support/dist/storefront.html"), "<html></html>");
    const calls = [];
    const fake = (bin, args) => {
        calls.push(args);
        const png = args.find((a) => a.startsWith("--screenshot=")).slice("--screenshot=".length);
        fs.writeFileSync(png, "png");
        const ch = new EventEmitter();
        ch.kill = () => {};
        setImmediate(() => ch.emit("close", 0));
        return ch;
    };
    const shots = await V.takeShots(cwd, ["/storefront"], path.join(cwd, "shots"), { chrome: "chrome-fake", spawnFn: fake });
    assert.deepEqual(shots.map((s) => s.route), ["/storefront"]);
    assert.ok(fs.existsSync(shots[0].file));
    assert.match(calls[0].join(" "), /--window-size=1280,900/);
    assert.match(calls[0].join(" "), /file:\/\/.*storefront\.html/);
});

test("вердикт приёмщика: последний ВЕРДИКТ, без вердикта — пусто", () => {
    assert.equal(V.parseVisual("смотрю… ВЕРДИКТ: ЗА"), "ЗА");
    assert.equal(V.parseVisual("ВЕРДИКТ: ПРОТИВ\n- вёрстка разъехалась"), "ПРОТИВ");
    assert.equal(V.parseVisual("ВЕРДИКТ: **ВОПРОСЫ**\n- не видно таблицу"), "ВОПРОСЫ");
    assert.equal(V.parseVisual("не смог открыть картинки"), "");
    assert.equal(V.parseVisual(""), "");
});

test("задание приёмщику: перечисляет страницы и требует вердикт", () => {
    const p = V.visualPrompt({ plan: "критерий: заголовок и шаги", routes: ["/storefront/x"] });
    assert.match(p, /\/storefront\/x/);
    assert.match(p, /критерий: заголовок и шаги/);
    assert.match(p, /ВЕРДИКТ: ЗА/);
});

test("запуск модели: снимки уходят через --file, ответ достаётся из JSONL", async () => {
    const calls = [];
    const fake = (bin, args) => {
        calls.push({ bin, args });
        const ch = new EventEmitter();
        ch.stdout = new EventEmitter();
        ch.stderr = new EventEmitter();
        ch.kill = () => {};
        setImmediate(() => {
            ch.stdout.emit("data", Buffer.from(JSON.stringify({ type: "text", part: { text: "ВЕРДИКТ: ЗА\n- всё на месте" } }) + "\n"));
            ch.emit("close", 0);
        });
        return ch;
    };
    const shots = [{ route: "/a", file: "/tmp/a.png" }, { route: "/b", file: "/tmp/b.png" }];
    const r = await V.runVisual({ model: "opencode/nemotron-3.5-super-vl-free", cwd: "/tmp", prompt: "смотри", shots, bin: "/bin/opencode", spawnFn: fake });
    assert.equal(r.ok, true);
    assert.equal(V.parseVisual(r.text), "ЗА");
    const args = calls[0].args;
    assert.deepEqual(args.filter((a) => a === "--file").length, 2);
    assert.ok(args.includes("opencode/nemotron-3.5-super-vl-free"));
    assert.equal(args[args.length - 1], "смотри", "задание — последний аргумент");
});

test("отказ модели (лимит) виден в err, а не теряется как пустой ответ", async () => {
    const fake = (bin, args) => {
        const ch = new EventEmitter();
        ch.stdout = new EventEmitter();
        ch.stderr = new EventEmitter();
        ch.kill = () => {};
        setImmediate(() => {
            ch.stdout.emit("data", Buffer.from(JSON.stringify({ type: "error", error: { type: "provider.free-limit", message: "Free usage limit reached" } }) + "\n"));
            ch.emit("close", 0);
        });
        return ch;
    };
    const r = await V.runVisual({ model: "opencode/nemotron-3.5-super-vl-free", cwd: "/tmp", prompt: "x", shots: [], spawnFn: fake });
    assert.equal(r.ok, false);
    assert.match(r.err, /provider\.free-limit/);
    assert.match(r.err, /limit reached/);
    assert.equal(V.parseVisual(r.text), "");
});

test("Codex получает оба снимка, читает задание из stdin и возвращает вердикт", async (t) => {
    const oldPath = process.env.PATH;
    const dir = process.env.DASH_DATA;
    fs.writeFileSync(path.join(dir, process.platform === "win32" ? "codex.exe" : "codex"), "", { mode: 0o755 });
    process.env.PATH = dir + path.delimiter + oldPath;
    t.after(() => { process.env.PATH = oldPath; });
    const shots = ["один снимок.png", "два.png"].map(file => ({ file: path.resolve(file) }));
    let argv, input;
    const spawnFn = (_, args) => {
        argv = args;
        const ch = new EventEmitter();
        ch.stdout = new EventEmitter();
        ch.stderr = new EventEmitter();
        ch.stdin = new EventEmitter();
        ch.stdin.end = value => {
            input = value;
            ch.stdout.emit("data", JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ВЕРДИКТ: ЗА" } }) + "\n");
            ch.emit("close", 0);
        };
        return ch;
    };
    const r = await V.runVisual({ runtimeName: "codex", model: "vision-test", cwd: os.tmpdir(), prompt: "смотри", shots, spawnFn });
    assert.equal(input, "смотри");
    assert.ok(argv.includes("read-only"));
    assert.deepEqual(argv.slice(-5), ["--image", shots[0].file, "--image", shots[1].file, "-"]);
    assert.equal(r.text, "ВЕРДИКТ: ЗА");
});
