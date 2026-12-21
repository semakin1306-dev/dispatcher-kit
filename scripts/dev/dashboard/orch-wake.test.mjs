import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-wake-"));
process.env.DASH_DRY = "1";
const L = await import("./loops.mjs");
const A = await import("./agents.mjs");
const { deadlockText } = await import("./deadlock.mjs");
const { slotIdleText } = await import("./slot-rules.mjs");
const { S } = await import("./state.mjs");
const MIN = 60e3;

describe("orchWake — будить или копить (на настоящих текстах)", () => {
    const wake = (t) => L.orchWake(t);
    test("сведения не будят: ворота не пустили лишний прогон, влито по ожиданию", () => {
        assert.deepEqual(
            wake(
                "[Диспетчерская] Ворота не пустили прогон, который ты поставил строкой ПРОГНАТЬ: «Линтер» у П2 — " +
                    "зелёный (j4614), и после него менялись только файлы вне его области — тесты, документы. Результат " +
                    "на этом коде уже есть (справка слота) — повтор не нужен.",
            ).wake,
            false,
        );
        assert.equal(wake("[Диспетчерская] Влито по ожиданию: «ВЛИТЬ П2» — проверки позеленели, dev/wv-1104 вливается в staging (j4700).").wake, false);
    });
    test("требует решения — будит: доклад слота, пачка, отказ команды, тупик, перезапуск, слот без агента, пауза влива, новая сессия", () => {
        for (const t of ["Ответ слота П5 (wv1107-demo), передан диспетчерской автоматически: WV-1107 (слот wv1107-demo): ГОТОВО",
            "Доклады слотов пачкой (3): диспетчерская собрала их в одно сообщение, чтобы не тратить ход на каждый.",
            "[Диспетчерская] Команды не исполнены:\n- «ВЛИТЬ П2»: не исполнено: в ветке есть что вливать",
            deadlockText({ what: "ВЛИТЬ П4", why: "конфликт", n: 3, since: 0, now: 5 * MIN }),
            "[Диспетчерская] Перезапуск диспетчерской прервал исполнение твоих команд — исполнение НЕ подтверждено:\n- «ВЛИТЬ П3»",
            slotIdleText({ tag: "П4", title: "демо", min: 10, jobId: "j1" }),
            "[Диспетчерская] Влив П2 на паузе: регресс красный на этом коде. Слово владельца в силе до 22:28",
            "[Диспетчерская] Ожидание влива снято: П2 — ветка вливается в staging без конфликтов (конфликтуют со staging (1): a.ts)",
            "Новая сессия оркестратора эпика «demo-epic»: прошлая разрослась",
            "[Диспетчерская] «ПРОГНАТЬ П4»: поставлено: lint; не понял: api-test (у «api-test» нужен набор: api-test=…)"])
            assert.equal(wake(t).wake, true, t.slice(0, 60));
    });
    test("один простой не будит", () => assert.equal(wake(A.IDLE_NUDGE_TEXT).wake, false));
    test("незнакомое (слово владельца, окно диспетчерской, итоги приёмки) — будит", () => {
        assert.equal(wake("п2 почему застрял, тест не поичнились или что там?").wake, true);
        assert.equal(wake("[Диспетчерская] Итоги автоприёмки demo-epic на стенде 18.11 (прогон j4643)").wake, true);
    });
});

describe("вводная новой сессии не хоронит слово владельца", () => {
    test("сообщение владельца первым, справка после", () => {
        const msg = A.withPrimer({ key: "orchestrator@e9", primer: "СПРАВКА: планы и слоты" }, "делай сид");
        assert.match(msg, /^делай сид/);
        assert.ok(msg.indexOf("делай сид") < msg.indexOf("СПРАВКА"), "справка не должна идти перед командой");
    });
    test("вводная не велит читать планы до ответа", async () => {
        const { orchPrimer } = await import("./prompt.mjs");
        const text = orchPrimer({ ep: "e1", orchDir: "/o", prevId: "x", ctx: 1 });
        assert.match(text, /сначала выполни/i);
        assert.doesNotMatch(text, /прежде чем отвечать/);
    });
});

describe("сведение копится и уезжает попутно с настоящим поводом", () => {
    test("sendWhenFree: отказ ворот оркестратору — в копилку, не ходом; следующее сообщение несёт его в начале; слоту — как раньше", () => {
        S.orchHeld = {};
        const ORCH = "orchestrator@e9", gate = "[Диспетчерская] Ворота не пустили прогон, который ты поставил строкой ПРОГНАТЬ: «Линтер» у П2 — зелёный (j1).";
        A.sendWhenFree(ORCH, gate);
        A.sendWhenFree(ORCH, gate);
        assert.equal(S.orchHeld[ORCH].length, 1, "одно и то же — один раз");
        const a = { key: ORCH, primer: "" }, msg = A.withPrimer(a, "Ответ слота П2 (wv1): ГОТОВО");
        assert.match(msg, /^── Попутно: сведения диспетчерской/);
        assert.match(msg, /Ворота не пустили прогон/);
        assert.match(msg, /Ответ слота П2 \(wv1\): ГОТОВО$/);
        assert.equal(S.orchHeld[ORCH], undefined, "уехало — копилка пуста");
        assert.equal(A.withPrimer(a, "второе"), "второе", "второй раз не повторяется");
        assert.equal(A.withPrimer({ key: "wv1", primer: "" }, "слоту"), "слоту", "у слота копилки нет");
    });
});

describe("копилка «Попутно»: сведение — о предмете, устаревшее не уезжает", () => {
    const ORCH = "orchestrator@e9";
    const gate = (tag, why) => "[Диспетчерская] Ворота не пустили прогон, который ты поставил строкой ПРОГНАТЬ: «Линтер» у " + tag + " — " + why + ".";
    test("новое сведение о том же предмете (слот + вид + задача) заменяет старое; о другой задаче — копится рядом", () => {
        S.orchHeld = {};
        A.sendWhenFree(ORCH, gate("П2", "дважды красный на этом же коде (j1, j2)"), { tree: "wv2", what: "lint|" });
        A.sendWhenFree(ORCH, gate("П2", "зелёный на этом же коде (j3)"), { tree: "wv2", what: "lint|" });
        A.sendWhenFree(ORCH, gate("П2", "уже зелёный (j4)").replace("Линтер", "Типы"), { tree: "wv2", what: "typecheck|" });
        const held = S.orchHeld[ORCH].map((x) => x.text);
        assert.equal(held.length, 2, held.join("\n"));
        assert.doesNotMatch(held.join("\n"), /дважды красный/, "устаревшее «красный» заменено свежим «зелёный»");
        assert.match(held[0] + held[1], /зелёный на этом же коде \(j3\)/);
    });
    test("при выдаче выбрасываются сведения о слоте, которого нет, и об уже влитом; «влито» о влитом — остаётся", () => {
        S.orchHeld = {};
        A.holdForOrch(ORCH, gate("П7", "зелёный (j7)"), { kind: "gate", tree: "gone", what: "lint|" });
        A.holdForOrch(ORCH, gate("П2", "зелёный (j8)"), { kind: "gate", tree: "wv2", what: "lint|" });
        A.holdForOrch(ORCH, "[Диспетчерская] Влито по ожиданию: «ВЛИТЬ П2» — проверки позеленели.", { kind: "merged", tree: "wv2" });
        A.holdForOrch(ORCH, gate("П3", "зелёный (j9)"), { kind: "gate", tree: "wv3", what: "lint|" });
        const state = { wv2: { merged: true }, wv3: { merged: false } };
        const msg = A.withPrimer({ key: ORCH, primer: "" }, "Ответ слота П3 (wv3): ГОТОВО", (tree) => state[tree] || null);
        assert.doesNotMatch(msg, /П7/, "слота больше нет");
        assert.doesNotMatch(msg, /j8/, "отказ ворот по влитому слоту устарел");
        assert.match(msg, /Влито по ожиданию/);
        assert.match(msg, /j9/);
        assert.equal(S.orchHeld[ORCH], undefined, "копилка пуста после выдачи");
    });
});

describe("orchNudgeDue — толчок простоя только с новым для оркестратора", () => {
    const now = 10000 * MIN, base = { now, lastWork: now - 30 * MIN, orchSawAt: now - 40 * MIN, lastNudge: 0, slotsWithSession: 3, slotsWaitingOwner: 0 };
    test("слоты работали после его хода и стоят 20+ мин — толкаем", () => assert.equal(L.orchNudgeDue(base).due, true));
    test("он уже ответил после последней работы («ждём: …») — не толкаем, хоть час, хоть пять", () => {
        for (const h of [1, 2, 5])
            assert.equal(L.orchNudgeDue({ ...base, orchSawAt: now - 25 * MIN, lastNudge: now - h * 60 * MIN }).due, false, h + " ч");
        assert.match(L.orchNudgeDue({ ...base, orchSawAt: now - 25 * MIN }).why, /уже отвечал/);
    });
    test("идут прогоны — толчок откладывается", () => assert.match(L.orchNudgeDue({ ...base, liveJobs: 2 }).why, /идут прогоны/));
});

describe("stallDigestDue — владельцу одно сообщение «эпик стоит»", () => {
    const now = 10000 * MIN, base = { now, lastWork: now - 30 * MIN, slotsWithSession: 3 };
    test("никто не работает 20+ мин — сказали владельцу", () => assert.equal(L.stallDigestDue(base).due, true));
    test("идут прогоны, агент занят или очередь передач не пуста — не говорим", () => {
        assert.match(L.stallDigestDue({ ...base, liveJobs: 1 }).why, /идут прогоны/);
        assert.match(L.stallDigestDue({ ...base, busy: true }).why, /работает/);
        assert.match(L.stallDigestDue({ ...base, queued: true }).why, /очереди/);
    });
    test("о том же простое уже сказали — молчим; новый простой — новое сообщение", () => {
        assert.equal(L.stallDigestDue({ ...base, lastDigest: now - 10 * MIN }).due, false, "lastDigest >= lastWork");
        assert.equal(L.stallDigestDue({ ...base, lastWork: now - 2 * 60 * MIN, lastDigest: now - 3 * 60 * MIN }).due, true, "работа была после прошлого сообщения");
    });
    test("короткий простой и эпик без сессий — не повод", () => {
        assert.equal(L.stallDigestDue({ ...base, lastWork: now - 5 * MIN }).due, false);
        assert.equal(L.stallDigestDue({ ...base, slotsWithSession: 0 }).due, false);
    });
});

describe("журнал эпика: что будило оркестратора и что снимает правило", () => {
    const evs = fs.readFileSync(new URL("./fixtures/events-demo-epic-evening.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const r = L.orchTurnsReplay(evs);
    const hhmm = (at) => new Date(at + 3 * 3600e3).toISOString().slice(11, 16);
    test("все три общих обхода пустые, станциям они не нужны", () => {
        assert.deepEqual(r.rows.filter(x => x.cut).map(x => hhmm(x.at)), ["17:26", "18:26", "19:26"]);
        assert.equal(r.cutEmptyCr, 810000);
        assert.equal(r.cutActed.length, 0, "ни одного хода с действием правило не сняло");
        assert.ok(r.cutEmptyCr > 500e3);
    });
    test("ходы по докладам слотов, слову владельца и окну диспетчерской — не трогаются", () => {
        assert.equal(r.byKind.relay.cut, 0);
        assert.equal(r.byKind["owner.answer"].cut, 0);
        assert.equal(r.byKind["dispatcher.message"].cut, 0);
    });
});

test("прямой чат передаёт ровно текст и сохраняет контекст автоматике", async () => {
    const sent = [];
    const a = {key:"chat-slot", rt:{send:t=>sent.push(t)}, items:[], rev:0, primer:"план",
        memory:{wave:"",text:"память"},symbols:{wave:"",text:"файлы"}};
    A.deliver(a,"пример ревью","owner",{owner:true,by:""});
    await a.sendQ;
    assert.deepEqual(sent,["пример ревью"]);
    assert.equal(a.items[0].text,"пример ревью");
    assert.equal(a.memory.text,"память");
    assert.equal(a.symbols.text,"файлы");
    assert.match(A.withPrimer(a,"авто"),/план/);
});

test("общий фильтр оркестратора — без служебных ходов и добавок к контексту",async t=>{
    const before=process.env.DASH_ORCH_MODE;
    process.env.DASH_ORCH_MODE="conflicts";
    t.after(()=>{if(before===undefined) delete process.env.DASH_ORCH_MODE; else process.env.DASH_ORCH_MODE=before;});
    const {orchRequest,verifiedConflict}=await import("./settings.mjs");
    const {doRelay,sendToAgent,deliverOrchBatch}=await import("./relay.mjs");
    const key="orchestrator@demo";
    S.orchHeld={[key]:[{text:"старые сведения",at:Date.now()}]};
    for(const kind of ["msg","resume","turn-retry","triz","auto-owner","user","results","conflict"])
        assert.throws(()=>A.deliver({key},"Координация: конфликт",kind,{reason:"conflict"}),/прямому запросу/);
    A.sendWhenFree(key,"запусти ревью");
    assert.equal(S.orchHeld[key].length,1);
    assert.equal(A.withPrimer({key,primer:"история"},"вопрос"),"вопрос");
    assert.equal((await doRelay("slot",key,"доклад",false)).body.held,true);
    assert.equal((await sendToAgent(key,"выкат")).body.held,true);
    await deliverOrchBatch(key,[]);
    assert.equal(orchRequest("owner",{owner:true}),true);
    assert.equal(orchRequest("conflict",{proof:verifiedConflict}),true);
    assert.equal(orchRequest("conflict",{proof:true}),false);
    assert.equal(orchRequest("auto-owner",{owner:true}),false);
});
