// Точки запуска проверяются через подставной процесс: команды и сеть не используются.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { runList, shRun } from "./full-run.mjs";
import { createLocalServices, runProcess } from "./services.mjs";

function fake(check) {
    return (file, args, { env }) => {
        check(env, file, args);
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        setImmediate(() => { child.stdout.end("ok"); child.emit("close", 0); });
        return child;
    };
}

test("каталог, подготовка и службы используют разрешённое окружение прогона", async (t) => {
    const vars = {
        DISPATCHER_SECRET_BOUNDARY_TEST: "fixture",
        DK_PROJECT_FLAG: "yes",
        ALL_PROXY: "unused",
        DISPATCHER_JOB_FORWARD_ENV: "DK_PROJECT_FLAG,DISPATCHER_SECRET_BOUNDARY_TEST,ALL_PROXY",
    };
    const old = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
    Object.assign(process.env, vars);
    t.after(() => { for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
    const common = (env) => {
        assert.equal(env.DK_PROJECT_FLAG, "yes");
        assert.equal(Object.hasOwn(env, "DISPATCHER_SECRET_BOUNDARY_TEST"), false);
        assert.ok(Object.keys(env).some(k => k.toUpperCase() === "PATH"));
    };
    assert.equal(await runList("fixture", 1000, { cwd: ".", spawnFn: fake((env) => {
        common(env);
        assert.equal(Object.hasOwn(env, "ALL_PROXY"), false);
    }) }), "ok");
    assert.equal(await shRun("fixture", ".", () => {}, { spawnFn: fake(common) }), 0);
    const local = createLocalServices({ bash: () => "fixture", services: [{ name: "svc", up: "fixture" }], spawnFn: fake((env) => {
        common(env);
        assert.equal(env.DISPATCHER_SLOT, "s1");
    }) });
    assert.equal(await local.up({ cwd: ".", jobId: "j1", key: "s1" }), 0);
    const r = await runProcess("fixture", [], { env: { DISPATCHER_SECRET_BOUNDARY_TEST: "fixture" }, spawnFn: fake(common) });
    assert.equal(r.code, 0, r.err);
});

test("SSH-транспорт не наследует переменные сборки, но сохраняет сокет агента и аргументы Git", async (t) => {
    const old = process.env.SSH_AUTH_SOCK;
    process.env.SSH_AUTH_SOCK = "fixture-socket";
    t.after(() => { if (old === undefined) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = old; });
    const r = await runProcess("fixture", [], {
        role: "transport",
        env: { GIT_SSH_VARIANT: "ssh" },
        spawnFn: fake((env) => {
            assert.equal(env.SSH_AUTH_SOCK, "fixture-socket");
            assert.equal(env.GIT_SSH_VARIANT, "ssh");
        }),
    });
    assert.equal(r.code, 0, r.err);
});
