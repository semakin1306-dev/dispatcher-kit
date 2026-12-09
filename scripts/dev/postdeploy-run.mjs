#!/usr/bin/env node
// postdeploy-run.mjs — выполнить карточку «После выката» по id, не трогая устаревшие.
// Проверка та же, что у кнопки: карточка помнит выкат (deploySha); стенд перевыкачен — отказ, --force только осознанно.
// Карточка закрывается сама, когда задача закончилась кодом 0 (remJobDone).
//   node scripts/dev/postdeploy-run.mjs <id> [--force] [--dry]
import "./select-project.mjs";
import { PORT } from "./dashboard/config.mjs";
import { pageToken } from "./dashboard/restart-rules.mjs";

const argv = process.argv.slice(2), id = argv.find((a) => !a.startsWith("--")) || "", force = argv.includes("--force"), dry = argv.includes("--dry");
const B = process.env.DASH_URL || "http://127.0.0.1:" + PORT;
const fail = (m, code = 2) => { console.error("postdeploy-run: " + m); process.exit(code); };
if (!id)
    fail("нужен id карточки: postdeploy-run.mjs <id> [--force]");

let state = null;
try {
    state = await (await fetch(B + "/api/state", { signal: AbortSignal.timeout(20000) })).json();
}
catch (e) {
    fail("диспетчерская не ответила на " + B + " (" + e.message + ")");
}
const r = (state.reminders || []).find((x) => x.id === id);
if (!r)
    fail("карточки " + id + " нет (или она уже скрыта)", 3);
if (r.st === "done")
    fail("карточка уже выполнена", 3);
if (r.st === "run")
    fail("карточка уже выполняется: " + (r.jobId || ""), 3);
if (r.st === "stale" && !force)
    fail("карточка устарела: стенд перевыкачен после неё. Если всё равно нужно — --force", 4);
if (dry) {
    console.log("выполнил бы " + id + ": " + (r.text || "") + (r.cmd ? " :: " + r.cmd : r.cmdRaw ? " :: " + r.cmdRaw : ""));
    process.exit(0);
}
const token = pageToken(await (await fetch(B + "/", { signal: AbortSignal.timeout(8000) })).text());
if (!token)
    fail("страница диспетчерской без токена");
const res = await fetch(B + "/api/reminders", {
    method: "POST",
    headers: { "content-type": "application/json", "x-dash-token": token },
    body: JSON.stringify({ op: "run", id, force }),
    signal: AbortSignal.timeout(20000),
});
const j = await res.json().catch(() => ({}));
if (!res.ok) {
    console.error("postdeploy-run: " + (j.error || "код " + res.status));
    process.exit(res.status === 409 ? 4 : 1);
}
console.log("postdeploy-run: " + (j.message || "поставлено в очередь") + (j.id ? " · " + j.id : ""));
