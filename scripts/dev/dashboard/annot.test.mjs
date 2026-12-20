import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-annot-"));
process.env.DASH_DATA = TMP;
process.env.DASH_ANNOT_SINK = "log";

const { S } = await import("./state.mjs");
const { agents, onAgentMsg } = await import("./agents.mjs");
const { ownerAnswer, liveIds, OUTBOX } = await import("./annot.mjs");
const { settled } = await import("./store.mjs");

after(async () => {
    await settled();
    fs.rmSync(TMP, { recursive: true, force: true });
});

S.agentSessions = S.agentSessions || {};
S.inbox = S.inbox || [];

describe("ответ на «Вопросы владельцу» — в ту сессию, что спросила", () => {
    test("продолжение сессии с новым id — та же беседа: прежние id из записи сессии входят в liveIds; новая сессия — нет", () => {
        S.agentSessions["slot-x"] = { id: "new-2", at: 1, prev: ["old-1"] };
        assert.deepEqual(liveIds("slot-x", { key: "slot-x", sessionId: "new-2" }), ["new-2", "old-1"]);
        S.agentSessions["slot-y"] = { id: "fresh-3", at: 1 };
        assert.deepEqual(liveIds("slot-y", { key: "slot-y", sessionId: "fresh-3" }), ["fresh-3"]);
        assert.deepEqual(liveIds("slot-z", { key: "slot-z", sessionId: null }), []);
    });
    test("ownerAnswer (отладка, журнал вместо агента): живая сессия = спросившая — коротко; ротация — цитата; карточка снята; ответ из бота — с припиской об источнике", async () => {
        S.inbox = [{ id: "ib1", kind: "ownerq", tree: "slot-q", text: "Брать период из имени файла?", at: Date.now(), sid: "s-ask" }];
        agents.set("slot-q", { key: "slot-q", sessionId: "s-ask", dead: false, items: [], rev: 0, pending: new Map() });
        const r1 = await ownerAnswer("slot-q", "да", "");
        assert.equal(r1.code, 200);
        assert.equal(r1.body.route, "same");
        assert.equal(S.inbox.length, 0);
        S.inbox = [{ id: "ib2", kind: "ownerq", tree: "slot-q", text: "Лист один?", at: Date.now(), sid: "s-ask" }];
        S.agentSessions["slot-q"] = { id: "s-ask", prev: ["s-old"] };
        const a = agents.get("slot-q");
        onAgentMsg(a, { type: "session", id: "s-rotated", replaced: true });
        assert.deepEqual(liveIds("slot-q", a), ["s-rotated"]);
        const r2 = await ownerAnswer("slot-q", "один", "");
        assert.equal(r2.body.route, "other");
        const out = fs.readFileSync(OUTBOX, "utf8").trim().split("\n").map((l) => JSON.parse(l));
        assert.match(out[0].text, /^Ответ владельца на твои/);
        assert.match(out[1].text, /> Лист один\?/);
        assert.equal(out[1].sid, "s-ask");
        assert.equal((await ownerAnswer("slot-q", "ещё", "")).code, 404);
        assert.doesNotMatch(out[0].text, /Telegram/);
        S.inbox = [{ id: "ib3", kind: "ownerq", tree: "slot-q", text: "Колонок три?", at: Date.now(), sid: "s-rotated" }];
        const r3 = await ownerAnswer("slot-q", "три", "", { via: "tg" });
        assert.equal(r3.code, 200);
        const last = fs.readFileSync(OUTBOX, "utf8").trim().split("\n").map((l) => JSON.parse(l)).pop();
        assert.match(last.text, /Ответ пришёл из Telegram/);
    });
});

test("ответ по идентификатору закрывает только выбранный вопрос", async () => {
    S.inbox = ["first", "second"].map(id => ({ id, kind:"ownerq", tree:"slot-q", text:id+"?", at:Date.now() }));
    assert.equal((await ownerAnswer("slot-q","да","")).code,409);
    const replies = await Promise.all([ownerAnswer("slot-q","да","second"), ownerAnswer("slot-q","да","second")]);
    assert.equal(replies.filter(x => x.code === 200).length,1);
    assert.deepEqual(S.inbox.map(c=>c.id),["first"]);
});

test("перезапуск сохраняет всю очередь и снимает метку старого процесса", async () => {
    const {saveInbox,loadInbox} = await import("./inbox.mjs");
    S.inbox = Array.from({length:105},(_,i)=>({id:String(i),kind:"relay",queued:i,sending:123}));
    await saveInbox();
    S.inbox = [];
    loadInbox();
    assert.equal(S.inbox.length,105);
    assert.equal(S.inbox[1].sending,undefined);
    assert.equal(S.inbox[1].queued,1);
    assert.match(S.inbox[0].note,/Проверьте получение/);
});

test("один ответ объединяет только одинаковые безопасные вопросы одного эпика", async () => {
    const {addOwnerQuestion,waitsForOwner} = await import("./inbox.mjs");
    S.inbox = [];
    const ask = (tree,epic,text) => addOwnerQuestion({kind:"ownerq",tree,epic,text,wave:tree});
    ask("a","e","Как назвать поле?");
    ask("b","e","Как назвать поле?");
    ask("c","f","Как назвать поле?");
    assert.equal(S.inbox.length,2);
    assert.ok(waitsForOwner(S.inbox[0],"b"));
    assert.ok(!waitsForOwner(S.inbox[0],"c"));
    ask("a","e","Влить?");
    ask("b","e","Влить?");
    ask("a","e","Влить WV-1234?");
    ask("b","e","Удалить WV-1234?");
    assert.equal(S.inbox.length,6);
});
