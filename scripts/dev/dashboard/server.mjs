#!/usr/bin/env node
// server.mjs — точка входа сервера диспетчерской: только подключает boot.mjs. Запуск: node
// scripts/dev/dashboard/server.mjs → http://127.0.0.1:<DASH_PORT>.
import fs from "node:fs";
import { execFileSync } from "node:child_process";

// Запуск из терминала без окружения рабочего стола. Уважаем явно выбранный агент.
if (process.platform === "linux" && !process.env.SSH_AUTH_SOCK) {
    const dir = "/run/user/" + process.getuid();
    if (fs.existsSync(dir + "/bus")) {
        try {
            const vars = execFileSync("systemctl", ["--user", "show-environment"], {
                env: {...process.env, XDG_RUNTIME_DIR: dir}, timeout: 2500, encoding: "utf8", stdio: ["ignore","pipe","ignore"]
            });
            const sock = vars.match(/^SSH_AUTH_SOCK=(\/.+)$/m)?.[1];
            if (sock && fs.statSync(sock).isSocket() && fs.statSync(sock).uid === process.getuid())
                process.env.SSH_AUTH_SOCK = sock;
        } catch { /* Рабочий стол необязателен. Статус агента покажет проверка служб. */ }
    }
}
// Одинаковые переключатели при запуске с кнопки и из терминала.
if (!process.env.NODE_TEST_CONTEXT) {
    const {projectFile} = await import("../project.mjs");
    const {parseEnv} = await import("node:util");
    const {dirname,join} = await import("node:path");
    const file=join(dirname(projectFile()),"project","factory.env");
    if (fs.existsSync(file)) {
        const profile=parseEnv(fs.readFileSync(file,"utf8"));
        for(const key of ["DASH_FACTORY","DASH_RELIABILITY","DASH_MODEL_ROUTES","DASH_MIN_FREE_MB","DASH_TOKEN_BUDGET","DASH_RETRO_CHATS","DASH_ORCH_MODE"])
            if(profile[key]!==undefined)process.env[key]??=profile[key];
    }
}
await import("./boot.mjs");
