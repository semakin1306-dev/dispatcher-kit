import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { appendEvent, readEventJournal, readEventJournalAsync, trimJsonl } from "./event-journal.mjs";

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dk-event-lock-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, "events.jsonl");
}

const run = promisify(execFile);
const src = `const j=await import(${JSON.stringify(new URL("./event-journal.mjs", import.meta.url).href)});`;
const call = (file, body) => run(process.execPath, ["--input-type=module", "-e", src + "const file=process.argv[1];" + body, file]);

test("дозапись во время ротации не теряет свежие события", async (t) => {
    const file = fixture(t);
    appendEvent(file, { at: 10, old: true });
    await Promise.all([
        call(file, "for(let i=0;i<90;i++)j.appendEvent(file,{at:100+i,i});"),
        call(file, "for(let i=0;i<20;i++)try{j.trimJsonl(file,50);}catch(e){if(e.code!=='DISPATCHER_STATE_BUSY')throw e;}"),
    ]);
    trimJsonl(file, 50);
    const { rows, bad } = readEventJournal(file);
    assert.equal(bad, 0);
    assert.equal(rows.length, 90);
    assert.deepEqual(rows.map((r) => r.i), Array.from({ length: 90 }, (_, i) => i));
    assert.throws(() => trimJsonl(path.dirname(file), 50));
});

test("прерванная ротация не блокирует дозапись, сегмент виден до и после снятия lock", async (t) => {
    const file = fixture(t), locks = await import("../state-lock.mjs"), mod = new URL("../state-lock.mjs", import.meta.url).href;
    appendEvent(file, { at: 10, id: "main" });
    const script = `const l=await import(${JSON.stringify(mod)});l.withStateLock(process.argv[1],()=>process.exit(31));`;
    await assert.rejects(run(process.execPath, ["--input-type=module", "-e", script, file]), { code: 31 });
    assert.throws(() => locks.withStateLock(file, () => assert.fail("lock исчез"), { waitMs: 0 }), { code: "DISPATCHER_STATE_BUSY" });
    const { stderr } = await call(file, "j.appendEvent(file,{at:20,id:'segment',epic:'demo'});");
    assert.match(stderr, /события сохраняются в сегментах/);
    assert.equal(fs.readdirSync(file + ".segments").length, 1);
    assert.deepEqual(readEventJournal(file).rows.map((r) => r.id), ["main", "segment"]);
    assert.deepEqual((await readEventJournalAsync(file, 1e5)).rows.map((r) => r.id), ["main", "segment"]);
    fs.unlinkSync(file + ".lock"); // Рабочий процесс выше уже завершился.
    appendEvent(file, { at: 30, id: "resumed" });
    trimJsonl(file, 15);
    assert.deepEqual(readEventJournal(file).rows.map((r) => r.id), ["segment", "resumed"]);
});

test("удаляются только целые старые сегменты с учётом срока журнала эпика", (t) => {
    const file = fixture(t), dir = file + ".segments", day = 86400e3;
    fs.mkdirSync(dir);
    const global = "10-global-1-0123456789ab.jsonl", epic = "10-epic-1-0123456789ab.jsonl", fresh = "18-global-1-0123456789ab.jsonl";
    for (const name of [global, epic, fresh]) fs.writeFileSync(path.join(dir, name), "{}\n");
    trimJsonl(file, 18 * day, { epicCut: 9 * day });
    assert.deepEqual(fs.readdirSync(dir).sort(), [epic, fresh].sort());
});

test("поправка ревью учитывается один раз и только для точного вызова",async t=>{
    const file=fixture(t)
    const event={type:"agent.service",key:"p",jobId:"j2",purpose:"review-A",runtime:"codex",continued:true,callId:"c",in:30,out:4,cr:18}
    const fix={...event,type:"review.usage.corrected",turnId:"turn",base:{in:20,out:2,cr:11},total:{in:30,out:4,cr:18}}
    for(const entry of [event,{...event,jobId:"j3"},{...event,in:80},fix,fix]) appendEvent(file,entry)
    for(const journal of [readEventJournal(file),await readEventJournalAsync(file)]){
        assert.deepEqual(journal.rows.slice(0,3).map(e=>[e.in,e.cr,e.out]),[[10,7,2],[30,18,4],[80,18,4]])
    }
})
