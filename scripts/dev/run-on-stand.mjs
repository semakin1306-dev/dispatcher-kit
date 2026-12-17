#!/usr/bin/env node
// run-on-stand.mjs — выполнить команду на стенде и сообщить диспетчерской, что она выполнена: ждущие карточки «После
// выката» с этой командой закрываются сами (POST /api/reminders { op: "ran" }), без кнопки и без опроса.
//   node scripts/dev/run-on-stand.mjs [--by <кто>] -- '<команда>'
//       на стенде по release.stand.exec (ssh-хост, папка, префикс окружения); код выхода — код команды
//   node scripts/dev/run-on-stand.mjs --report [--prod] [--code N] [--by <кто>] -- '<команда>'
//       только сообщить: команду уже выполнили иначе (на стенде руками; --prod — на проде: прод скрипт не трогает)
//   --dry — показать, что выполнится, ничего не запуская и не сообщая.
// Команды прод-уровня (release.stand.exec.deny) и многострочные не выполняются — как у кнопки страницы.
import "./select-project.mjs"; // первым: выбор проекта дома (--project) до загрузки slots.mjs
import { childEnv } from "./runtimes/child-env.mjs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT } from "./slots.mjs";
import { PORT } from "./dashboard/config.mjs";
import { remRawMode, standExecArgs } from "./dashboard/accept-rules.mjs";
import { pageToken } from "./dashboard/restart-rules.mjs";

/** Разбор аргументов → { cmd, report, prod, code, by, dry } или { error }. */
export function standRunArgs(argv) {
    const i = argv.indexOf("--"), opts = i < 0 ? argv : argv.slice(0, i), words = i < 0 ? [] : argv.slice(i + 1);
    const o = { cmd: words.join(" ").trim(), report: false, prod: false, code: 0, by: "", dry: false };
    for (let k = 0; k < opts.length; k++) {
        const a = opts[k];
        if (a === "--report") o.report = true;
        else if (a === "--prod") o.prod = true;
        else if (a === "--dry") o.dry = true;
        else if (a === "--by") o.by = String(opts[++k] || "");
        else if (a === "--code") o.code = Number(opts[++k]);
        else return { error: "неизвестный ключ " + a };
    }
    if (!o.cmd) return { error: "команда — после «--»: run-on-stand.mjs -- 'cd apps/backend && npx …'" };
    if (o.prod && !o.report) return { error: "на проде скрипт не выполняет: выполните сами и сообщите --report --prod" };
    if (!Number.isInteger(o.code)) return { error: "--code — целое число" };
    return o;
}

const die = (msg, code = 2) => {
    console.error("run-on-stand: " + msg);
    process.exit(code);
};

async function report(o, code) {
    const B = process.env.DASH_URL || "http://127.0.0.1:" + PORT;
    try {
        const token = pageToken(await (await fetch(B + "/", { signal: AbortSignal.timeout(8000) })).text());
        if (!token) throw new Error("страница без токена");
        const r = await fetch(B + "/api/reminders", {
            method: "POST",
            headers: { "content-type": "application/json", "x-dash-token": token },
            body: JSON.stringify({ op: "ran", cmd: o.cmd, where: o.prod ? "prod" : "stand", by: o.by || process.env.DISPATCHER_SLOT || "run-on-stand", code }),
            signal: AbortSignal.timeout(15000),
        });
        const j = await r.json().catch(() => ({}));
        console.error("run-on-stand: диспетчерская — " + (r.ok ? j.message || "принято" : j.error || "код " + r.status));
    }
    catch (e) {
        console.error("run-on-stand: диспетчерская не ответила на " + B + " (" + e.message + ") — карточку закройте на странице");
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const o = standRunArgs(process.argv.slice(2));
    if (o.error) die(o.error);
    if (o.report) {
        if (o.dry) {
            console.log("сообщу: ran " + (o.prod ? "prod" : "stand") + " код " + o.code + " — " + o.cmd);
            process.exit(0);
        }
        await report(o, o.code);
        process.exit(0);
    }
    const ex = PROJECT.release.stand.exec, m = remRawMode(o.cmd, ex);
    if (m.mode !== "stand") die(m.why || "команда не выполняется на стенде");
    const [file, args] = standExecArgs(o.cmd, ex);
    if (o.dry) {
        console.log([file, ...args].join(" "));
        process.exit(0);
    }
    const code = await new Promise((res) => {
        const c = spawn(file, args, { stdio: "inherit", windowsHide: true, env: childEnv("transport") });
        c.on("error", (e) => {
            console.error("run-on-stand: не удалось запустить " + file + ": " + e.message);
            res(127);
        });
        c.on("close", (n) => res(n === null ? 130 : n));
    });
    await report(o, code);
    process.exit(code);
}
