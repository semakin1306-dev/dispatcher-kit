// run-on-stand.mjs: разбор ключей; выполнение на стенде через ssh (поддельный ssh в PATH) и сообщение ran поддельной
// диспетчерской с кодом выхода; команды прод-уровня не выполняются; --report --prod только сообщает.
//   node --test scripts/dev/run-on-stand.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "run-on-stand.mjs");
const DEMO = path.resolve(HERE, "../../test/fixtures/project.demo.json");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dk-run-on-stand-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const { standRunArgs } = await import("./run-on-stand.mjs");

// Поддельная диспетчерская: страница с токеном, POST /api/reminders запоминает тело.
const got = [];
const srv = http.createServer((req, res) => {
    if (req.method === "GET") {
        res.end('<meta name="dash-token" content="abc123">');
        return;
    }
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
        got.push({ token: req.headers["x-dash-token"], url: req.url, body: JSON.parse(b) });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, message: "закрыто: 1" }));
    });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
after(() => { srv.closeAllConnections(); srv.close(); });

const cfg = path.join(TMP, "dispatcher.project.json");
const raw = JSON.parse(fs.readFileSync(DEMO, "utf8"));
raw.repo.main = path.join(TMP, "main").replace(/\\/g, "/");
raw.repo.worktrees = path.join(TMP, "wt").replace(/\\/g, "/");
raw.release = { ...(raw.release || {}), stand: { run: "true", exec: { ssh: "stand-demo", dir: "/srv/demo", env: "APP_ENV=staging" } } };
fs.writeFileSync(cfg, JSON.stringify(raw));
// поддельный ssh: пишет свои аргументы в файл и выходит с кодом из FAKE_SSH_CODE
const bin = path.join(TMP, "bin");
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "ssh"), "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$FAKE_SSH_LOG\"\nexit ${FAKE_SSH_CODE:-0}\n", { mode: 0o755 });

const runScript = (args, extra = {}) => cp.spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
        ...process.env, NODE_TEST_CONTEXT: "", DISPATCHER_PROJECT: cfg, DASH_URL: "http://127.0.0.1:" + srv.address().port,
        PATH: bin + path.delimiter + process.env.PATH, DISPATCHER_TRANSPORT_FORWARD_ENV: "FAKE_SSH_LOG,FAKE_SSH_CODE", FAKE_SSH_LOG: path.join(TMP, "ssh.log"), DISPATCHER_SLOT: "", ...extra,
    },
});
const unix = process.platform === "win32" ? "поддельный ssh — сценарий sh" : false;

test("ключи: команда после «--», --report/--prod/--code/--by; на проде скрипт не выполняет", () => {
    assert.deepEqual(standRunArgs(["--by", "orch", "--", "cd x && y"]), { cmd: "cd x && y", report: false, prod: false, code: 0, by: "orch", dry: false });
    assert.equal(standRunArgs(["--", "npx", "medusa", "exec", "./a.ts"]).cmd, "npx medusa exec ./a.ts");
    assert.deepEqual(standRunArgs(["--report", "--prod", "--code", "3", "--", "x"]), { cmd: "x", report: true, prod: true, code: 3, by: "", dry: false });
    assert.match(standRunArgs(["--prod", "--", "x"]).error, /на проде скрипт не выполняет/);
    assert.match(standRunArgs(["--"]).error, /команда/);
    assert.match(standRunArgs(["--zz", "--", "x"]).error, /неизвестный ключ/);
});


test("выполняет на стенде по release.stand.exec и сообщает ran с кодом выхода команды", { skip: unix }, async () => {
    got.length = 0;
    const r = await new Promise((res) => {
        const c = cp.spawn(process.execPath, [SCRIPT, "--by", "главный агент", "--", "cd apps/backend && npx seed"], {
            env: { ...process.env, NODE_TEST_CONTEXT: "", DISPATCHER_PROJECT: cfg, DASH_URL: "http://127.0.0.1:" + srv.address().port,
                PATH: bin + path.delimiter + process.env.PATH, DISPATCHER_TRANSPORT_FORWARD_ENV: "FAKE_SSH_LOG,FAKE_SSH_CODE", FAKE_SSH_LOG: path.join(TMP, "ssh.log"), FAKE_SSH_CODE: "3" },
        });
        let err = "";
        c.stderr.on("data", (d) => (err += d));
        c.on("close", (code) => res({ code, err }));
    });
    assert.equal(r.code, 3, r.err);
    const log = fs.readFileSync(path.join(TMP, "ssh.log"), "utf8");
    assert.match(log, /stand-demo/);
    assert.ok(log.includes("/srv/demo'\\'' && APP_ENV=staging cd apps/backend && npx seed"), log);
    assert.deepEqual(got.map((x) => [x.token, x.url, x.body]), [["abc123", "/api/reminders", { op: "ran", cmd: "cd apps/backend && npx seed", where: "stand", by: "главный агент", code: 3 }]]);
});

test("команда прод-уровня (exec.deny) не выполняется и не сообщается; --report --prod — только сообщение", { skip: unix }, async () => {
    got.length = 0;
    fs.rmSync(path.join(TMP, "ssh.log"), { force: true });
    // spawnSync держит цикл событий теста: сервер ответить не успеет — сообщение проверяем асинхронным запуском ниже
    const r = runScript(["--", "sudo systemctl restart nginx"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /прод-уровня/);
    assert.equal(fs.existsSync(path.join(TMP, "ssh.log")), false, "ssh не звали");
    const code = await new Promise((res) => {
        const c = cp.spawn(process.execPath, [SCRIPT, "--report", "--prod", "--", "bash scripts/demo-apply.sh"], {
            env: { ...process.env, NODE_TEST_CONTEXT: "", DISPATCHER_PROJECT: cfg, DASH_URL: "http://127.0.0.1:" + srv.address().port,
                PATH: bin + path.delimiter + process.env.PATH, DISPATCHER_SLOT: "" },
        });
        c.on("close", res);
    });
    assert.equal(code, 0);
    assert.equal(fs.existsSync(path.join(TMP, "ssh.log")), false, "при --report ssh не зовётся");
    assert.deepEqual(got.map((x) => x.body), [{ op: "ran", cmd: "bash scripts/demo-apply.sh", where: "prod", by: "run-on-stand", code: 0 }]);
});
