// Явный smoke реального CLI. Рабочий каталог и данные теста временные; CLI использует штатный профиль и может тратить токены.
import cp from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const name = process.argv[2], expected = process.argv[3];
if (!["claude", "codex", "acp", "opencode"].includes(name) || !expected || process.argv[4] !== "--run-real") {
    console.error("Использование: node tools/runtime-smoke.mjs <claude|codex|acp|opencode> <точная-версия> --run-real");
    process.exit(2);
}
const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "dk-real-cli-"));
const created = fs.lstatSync(dir, { bigint: true });
const children = new Map();
try {
    const git = cp.spawnSync("git", ["init", "--quiet", dir], { timeout: 10000, stdio: "ignore" });
    if (git.status !== 0) throw Error("не удалось создать временный Git-репозиторий");
    process.env.DISPATCHER_PROJECT = path.join(dir, "dispatcher.project.json");
    process.env.DASH_DATA = path.join(dir, ".data");
    fs.writeFileSync(process.env.DISPATCHER_PROJECT, JSON.stringify({
        schema: 1, repo: { main: dir, upstream: { staging: "main" } }, agent: { runtime: name },
    }));
    const { runtime, onceEnv } = await import("../scripts/dev/runtimes/index.mjs");
    const { killTree } = await import("../scripts/dev/dashboard/spawner.mjs");
    const rt = runtime(name), bin = rt.findBin();
    if (!bin) throw Error("CLI не найден");
    const ver = cp.spawnSync(bin.cmd, [...bin.pre, "--version"], { timeout: 15000, encoding: "utf8", windowsHide: true });
    const actual = /\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/.exec(ver.stdout || "")?.[0];
    if (ver.status !== 0 || actual !== expected) throw Error("версия CLI не совпадает с ожидаемой: " + (actual || "нет ответа"));
    const nonce = "DK_SMOKE_" + crypto.randomBytes(6).toString("hex");
    const spawn = (...a) => {
        const child = cp.spawn(...a);
        children.set(child, new Promise((resolve) => child.once("close", resolve)));
        return child;
    };
    async function turn(text, resume) {
        let handle, timer, id = null, output = "";
        const before = new Set(children.keys());
        try {
            return await new Promise((resolve, reject) => {
                const fail = (reason) => reject(Error(reason));
                timer = setTimeout(() => fail("срок ожидания хода истёк"), 90000);
                const onEvent = (e) => {
                    if (e.type === "session") id = e.id;
                    if (e.type === "text") output = e.text || output;
                    if (["tool.start", "permission"].includes(e.type)) fail("фиксированный smoke-запрос не должен использовать инструменты");
                    if (["error", "exit"].includes(e.type)) fail("CLI завершил ход без нормального результата");
                    if (e.type === "turn.end") {
                        if (!e.ok || !id || output.trim() !== nonce) fail("ход не подтвердил сессию и ожидаемый ответ");
                        else if (resume && id !== resume) fail("CLI создал новую сессию вместо возобновления");
                        else resolve(id);
                    }
                };
                handle = rt.start({
                    cwd: dir, model: "", resume, userSettings: false, acceptEdits: false,
                    disallow: ["Bash", "Write", "Edit"], env: onceEnv(rt),
                }, { spawn, kill: killTree, onEvent });
                handle.send(text);
            });
        } finally {
            clearTimeout(timer);
            handle?.kill();
            const opened = [...children].filter(([child]) => !before.has(child));
            for (const [child] of opened) if (child.exitCode === null && child.signalCode === null) killTree(child);
            let stopTimer;
            try {
                await Promise.race([
                    Promise.all(opened.map(([, done]) => done)),
                    new Promise((_, reject) => { stopTimer = setTimeout(() => reject(Error("CLI не остановился")), 10000); }),
                ]);
            } finally { clearTimeout(stopTimer); }
        }
    }
    const id = await turn("Не используй инструменты. Запомни и ответь ровно этим текстом: " + nonce, null);
    await turn("Не используй инструменты. Повтори в точности ранее запомненный текст.", id);
    console.log(`OK: ${name} ${actual}; ${process.platform}; Node ${process.versions.node}; старт, ход, возобновление и остановка`);
} catch (e) {
    console.error("Smoke не пройден: " + e.message);
    process.exitCode = 1;
} finally {
    // Удаляем только каталог, который этот процесс создал, если его не подменили.
    try {
        const current = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
        if (current) {
            if (!current.isDirectory() || current.dev !== created.dev || current.ino !== created.ino)
                throw Error("временный каталог заменён; удаление отменено");
            fs.rmSync(dir, { recursive: true, force: true });
        }
    } catch (e) {
        console.error("Не убран временный каталог smoke: " + e.message);
        process.exitCode = 1;
    }
}
