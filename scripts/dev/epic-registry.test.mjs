import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { epicRegistry } from "./epic-registry.mjs";

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dk-registry-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, "epics.json");
}

test("работа по устаревшему снимку не изменяет реестр, план или копию", (t) => {
    const file = fixture(t), cli = epicRegistry(file), server = epicRegistry(file);
    const a = cli.load(), b = server.load();
    a.active = "cli";
    b.active = "server";
    cli.save(a);
    assert.throws(() => server.save(b, { label: "план", beforeWrite: () => assert.fail("устаревшее действие дошло до записи") }), { code: "DISPATCHER_STATE_STALE" });
    assert.equal(server.load().active, "cli");
    assert.equal(fs.existsSync(file + ".prev"), false);
    assert.equal(fs.existsSync(file + ".pending"), false);
});

test("два процесса, прочитавшие один снимок, сохраняют не более одной версии без потери победителя", async (t) => {
    const file = fixture(t), mod = new URL("./epic-registry.mjs", import.meta.url).href;
    const src = `const {epicRegistry}=await import(${JSON.stringify(mod)}); const [file,tag]=process.argv.slice(1);
        const db=epicRegistry(file), r=db.load(); r.active=tag; console.log("read");
        for await(const _ of process.stdin) break;
        try{db.save(r);console.log("saved");}catch(e){console.log(e.code||e.message);}`;
    const start = (tag) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", src, file, tag]);
        let out = "", err = "", saw = false, readNow;
        const read = new Promise((resolve) => { readNow = resolve; });
        child.stdout.on("data", (buf) => { out += buf; if (!saw && out.includes("read\n")) { saw = true; readNow(); } });
        child.stderr.on("data", (buf) => { err += buf; });
        const closed = new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("close", (code) => { if (!saw) readNow(); code ? reject(new Error(err)) : resolve(out); });
        });
        return { child, read, closed };
    };
    const a = start("a"), b = start("b");
    await Promise.all([a.read,b.read]);
    a.child.stdin.end("write\n");
    b.child.stdin.end("write\n");
    const outputs = await Promise.all([a.closed,b.closed]);
    assert.equal(outputs.filter((s) => s.includes("saved")).length, 1);
    assert.equal(outputs.filter((s) => s.includes("DISPATCHER_STATE_STALE")).length, 1);
    assert.equal(epicRegistry(file).load().active, outputs[0].includes("saved") ? "a" : "b");
});

test("незавершённая операция не повторяется и требует сверки", (t) => {
    const file = fixture(t), db = epicRegistry(file);
    const a = db.load();
    a.active = "intended";
    assert.throws(() => db.save(a, {
        label: "запись плана",
        beforeWrite: () => { fs.writeFileSync(file + ".plan", "план"); throw new Error("сбой"); },
    }), /сбой/);
    assert.equal(db.load().active, null);
    assert.equal(db.status().pending.label, "запись плана");
    assert.equal(db.status().committed, false);
    const b = db.load(); b.active = "other";
    assert.throws(() => db.save(b), /Незавершённая операция/);
    assert.equal(db.acknowledge(), true);
    db.save(b);
    assert.equal(fs.readFileSync(file + ".plan", "utf8"), "план");
    assert.equal(db.load().active, "other");
});

test("остановка процесса между эффектом и сохранением оставляет явный след для сверки", async (t) => {
    const file = fixture(t), db = epicRegistry(file), mod = new URL("./epic-registry.mjs", import.meta.url).href;
    const code = `const fs=await import("node:fs"); const {epicRegistry}=await import(${JSON.stringify(mod)});
        const db=epicRegistry(process.argv[1]), r=db.load(); r.active="after";
        db.save(r,{label:"план",beforeWrite(){fs.writeFileSync(process.argv[1]+".plan","draft");process.exit(29);}});`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, file], { stdio: "ignore" });
    const result = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    assert.equal(result, 29);
    assert.equal(db.load().active, null);
    assert.equal(db.status().pending.label, "план");
    assert.equal(JSON.parse(db.status().lock).pid, child.pid);
    assert.equal(fs.readFileSync(file + ".plan", "utf8"), "draft");
    // Временная фикстура: дочерний процесс уже завершился, других писателей нет.
    fs.unlinkSync(file + ".lock");
    const retry = db.load(); retry.active = "retry";
    assert.throws(() => db.save(retry), /Незавершённая операция/);
    assert.equal(db.acknowledge(), true);
    db.save(retry);
    assert.equal(db.load().active, "retry");
});
