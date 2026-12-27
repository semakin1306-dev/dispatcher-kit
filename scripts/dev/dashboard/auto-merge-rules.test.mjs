import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
    mergeEnabled,
    ASK_DONE_WAIT_MS,
    NOT_DONE_WHY,
    askDoneAct,
    askDoneText,
    autoMergeAct,
    autoSyncAct,
    conflictTellAct,
    conflictTellText,
    holdReason,
    mergePin,
    silentDoneDue,
    wagonDone,
    wagonUnfinished,
} from "./auto-merge-rules.mjs";

const st = (over = {}) => ["build", "tests", "guards", "review", "regress", "staging"].map((id) => ({ id, label: id, done: id === "staging" ? false : over[id] !== false }));
const ready = (o = {}) => ({ kind: "slot", exists: true, ahead: 3, behind: 0, dirtyTracked: 0, conflict: [], stages: st(), deps: [], verdict: {}, ...o });

describe("20.11 автовлив: autoMergeAct", () => {
    test("всё зелёное, ГОТОВО, конфликта нет — вливать", () => {
        assert.equal(autoMergeAct({ t: ready(), final: true }).act, "merge");
    });
    test("выключен, перезапуск, влив уже идёт — не вливать", () => {
        assert.equal(autoMergeAct({ on: false, t: ready(), final: true }).act, "");
        assert.equal(autoMergeAct({ drain: true, t: ready(), final: true }).act, "");
        assert.match(autoMergeAct({ t: ready(), final: true, mergeLive: true }).why, /другой влив/);
    });
    test("Т2/Т4 20.11: конфликт package.json — не вливать, конфликт ещё считается — тоже", () => {
        assert.match(autoMergeAct({ t: ready({ conflict: ["package.json"] }), final: true }).why, /конфликт со staging: package\.json/);
        assert.match(autoMergeAct({ t: ready({ conflict: null }), final: true }).why, /считается/);
    });
    test("непройденная станция, правки в папке, невлитая зависимость, нечего вливать — не вливать", () => {
        assert.match(autoMergeAct({ t: ready({ stages: st({ review: false }) }), final: true }).why, /не пройдены: review/);
        assert.equal(autoMergeAct({ t: ready({ dirtyTracked: 2 }), final: true }).act, "");
        assert.match(autoMergeAct({ t: ready({ deps: [{ tag: "Т3", merged: false }] }), final: true }).why, /сначала влить Т3/);
        assert.equal(autoMergeAct({ t: ready({ ahead: 0 }), final: true }).act, "");
        assert.equal(autoMergeAct({ t: ready({ verdict: { merged: true } }), final: true }).act, "");
    });
    test("оркестратор и разведка не вливаются", () => {
        assert.equal(autoMergeAct({ t: ready({ kind: "orch" }), final: true }).act, "");
        assert.equal(autoMergeAct({ t: ready({ readOnly: true }), final: true }).act, "");
    });
    test("27.11 правило владельца: ветка вливается сама без «ГОТОВО», если агент свободен и не держит влив причиной про код", () => {
        const fp = "fpA";
        assert.equal(autoMergeAct({ t: ready({ fp }), final: false }).act, "merge", "«ПРИНЯЛ» при зелёном — вливать");
        assert.match(autoMergeAct({ t: ready({ fp }), final: false }).why, /ГОТОВО» не нужен/);
        assert.match(autoMergeAct({ t: ready({ fp }), final: false, busy: true }).why, /занят ходом/);
        const hold = holdReason({ word: "ЖДУ", detail: "ответа оркестратора: какой формат поля date_from", fp }, fp);
        assert.match(autoMergeAct({ t: ready({ fp }), final: false, hold }).why, /агент ждёт: ответа оркестратора/);
        assert.equal(holdReason({ word: "ЖДУ", detail: "ручной приёмки i1–i4 на стенде", fp }, fp), "", "«ЖДУ» ради приёмки — не причина");
        assert.equal(holdReason({ word: "ЖДУ", detail: "вердикта владельца", fp }, fp), "");
        assert.equal(holdReason({ word: "ЖДУ", detail: "", fp }, fp), "", "«ЖДУ» без причины — не держит");
        assert.equal(holdReason({ word: "ПРИНЯЛ", detail: "что-то", fp }, fp), "");
        assert.equal(holdReason({ word: "ЖДУ", detail: "правки схемы", fp: "старый" }, fp), "", "решение на другом коде не держит");
    });
    test("у вагона поезда без «ГОТОВО» не вливать; «ГОТОВО» вагона переживает подтягивание staging", () => {
        assert.match(autoMergeAct({ t: ready({ train: true, wagon: "WV-9101", wagons: [{ wave: "WV-9101", times: {} }] }), final: false }).why, /ГОТОВО/);
        const tr = ready({ train: true, wagon: "WV-1113", wagons: [{ wave: "WV-1113", times: { doneAt: 1 } }, { wave: "WV-1114", times: {} }] });
        assert.equal(wagonDone(tr), true);
        assert.equal(autoMergeAct({ t: tr, final: false }).act, "merge");
        assert.equal(wagonDone({ ...tr, wagon: "WV-1114" }), false);
    });
});

describe("20.11 автоподтягивание: autoSyncAct", () => {
    const c = (o = {}) => ready({ behind: 2, conflict: ["package.json"], ...o });
    test("конфликт, агент свободен — подтянуть", () => {
        assert.equal(autoSyncAct({ t: c() }).act, "sync");
    });
    test("без конфликта не подтягивать: ветка вливается и так, проверки не сбрасываются", () => {
        assert.equal(autoSyncAct({ t: c({ conflict: [] }) }).act, "");
        assert.equal(autoSyncAct({ t: c({ conflict: null }) }).act, "");
    });
    test("красная станция и отставание сами по себе не требуют синхронизации", () => {
        const d = autoSyncAct({ t: c({ conflict: [] }), red: true });
        assert.equal(d.act, "");
        assert.equal(autoSyncAct({ t: c({ conflict: [] }), red: true, tried: true }).act, "", "на этом staging и коде уже подтягивали");
        assert.equal(autoSyncAct({ t: c({ conflict: [] }), red: true, busy: true }).act, "", "агент в ходе");
        assert.equal(autoSyncAct({ t: c({ conflict: null }), red: true }).act, "", "конфликт ещё считается — ждать");
        assert.equal(autoSyncAct({ t: c({ conflict: [], behind: 0 }), red: true }).act, "", "staging не ушёл — подтягивать нечего");
    });
    test("агент занят, уже подтягивали на этом staging, правки в папке, выключено — не подтягивать", () => {
        assert.equal(autoSyncAct({ t: c(), busy: true }).act, "");
        assert.equal(autoSyncAct({ t: c(), tried: true }).act, "");
        assert.equal(autoSyncAct({ t: c({ dirtyTracked: 1 }) }).act, "");
        assert.equal(autoSyncAct({ on: false, t: c() }).act, "");
    });
    test("влитая ветка и ветка без своих коммитов — не наше дело (перемотка — autoSyncSlots)", () => {
        assert.equal(autoSyncAct({ t: c({ verdict: { merged: true } }) }).act, "");
        assert.equal(autoSyncAct({ t: c({ ahead: 0 }) }).act, "");
    });
});

describe("22.11 «ГОТОВО» не доложен: спросить агента (askDoneAct) и не вливать вагон кнопкой (wagonUnfinished)", () => {
    const t2 = (o = {}) => ready({ key: "tr-infra2-x", fp: "fp1", train: true, wagon: "WV-1114", wagons: [{ wave: "WV-1114", times: {} }], ...o });
    test("Т2 20.11: станции зелёные, доклада нет — спросить агента один раз на этом коде", () => {
        const d = autoMergeAct({ t: t2(), final: false });
        assert.equal(d.why, NOT_DONE_WHY);
        assert.equal(askDoneAct({ d, t: t2() }).act, "ask");
        assert.equal(askDoneAct({ d, t: t2(), asked: "fp1" }).act, "", "на том же коде второй раз не спрашиваем");
        assert.equal(askDoneAct({ d, t: t2({ fp: "fp2" }), asked: "fp1" }).act, "ask", "код поменялся — спросить снова");
        assert.equal(askDoneAct({ d, t: t2(), busy: true }).act, "", "агент в ходе или идут прогоны — после");
    });
    test("любой другой отказ автовлива агента не будит: станция, конфликт, «ещё считается», перезапуск, уже вливаем", () => {
        for (const d of [
            autoMergeAct({ t: t2({ stages: st({ tests: false }) }), final: false }),
            autoMergeAct({ t: t2({ conflict: ["package.json"] }), final: false }),
            autoMergeAct({ t: t2({ conflict: null }), final: false }),
            autoMergeAct({ drain: true, t: t2(), final: false }),
            autoMergeAct({ t: t2(), final: true }),
        ])
            assert.equal(askDoneAct({ d, t: t2() }).act, "", d.why);
        assert.equal(askDoneAct({ d: { act: "", why: NOT_DONE_WHY }, t: t2({ fp: "" }) }).act, "", "без отпечатка кода не спрашиваем");
    });
    test("вопрос зовёт ответ в формате доклада, который ловит диспетчерская", () => {
        const s = askDoneText(t2());
        assert.match(s, /\(слот tr-infra2-x\): ГОТОВО/);
        assert.match(s, /вагона WV-1114/);
        assert.match(s, /продолжай со следующего шага/);
        assert.match(s, /ручная приёмка .* после влива/i, "приёмка «руками» — не повод для «ЖДУ»");
    });
    test("Т2 21.11 09:39: вагон после первого шага (только спеки) не вливается кнопкой; доклад или «ГОТОВО» вагона — вливается", () => {
        assert.equal(wagonUnfinished(t2({ wagon: "WV-1117", wagons: [{ wave: "WV-1117", times: { issuedAt: 1 } }] }), false), true);
        assert.equal(wagonUnfinished(t2(), true), false, "доклад «ГОТОВО» на этом коде");
        assert.equal(wagonUnfinished(t2({ wagons: [{ wave: "WV-1114", times: { doneAt: 1 } }] }), false), false, "«ГОТОВО» вагона переживает подтягивание staging");
        assert.equal(wagonUnfinished(ready(), false), false, "обычный слот (не поезд) кнопкой вливается как раньше");
    });
});

describe("mergePin — влив ровно проверенного коммита", () => {
    const H = "72dcef23f7" + "0".repeat(30);
    test("ветка на коммите снимка — вливается её полный sha", () => {
        assert.deepEqual(mergePin({ head: H, snapSha: "72dcef23f7" }), { ok: true, sha: H, why: "" });
    });
    test("ветка ушла вперёд после снимка — не вливаем, причина с обоими коммитами", () => {
        const r = mergePin({ head: "6c8db148ba" + "1".repeat(30), snapSha: "ddc585aa85" });
        assert.equal(r.ok, false);
        assert.match(r.why, /ушла вперёд после снимка \(ddc585aa85 → 6c8db148ba\)/);
    });
    test("нет коммита ветки или снимка — не вливаем", () => {
        assert.equal(mergePin({ head: "", snapSha: "abc" }).ok, false);
        assert.equal(mergePin({ head: H, snapSha: "" }).ok, false);
    });
});

describe("конфликт со staging при выключенном автоподтягивании — агенту говорится (Т1 03:05)", () => {
    const c = (o = {}) => ready({ conflict: ["apps/backend/src/a.ts"], behind: 2, branch: "dev/tr-x", ...o });
    test("конфликт, агент свободен, ещё не сказано — сказать; текст: файлы и «влей staging»", () => {
        assert.equal(conflictTellAct({ t: c() }).act, "tell");
        const m = conflictTellText(c());
        assert.match(m, /dev\/tr-x конфликтует со staging/);
        assert.match(m, /- apps\/backend\/src\/a\.ts/);
        assert.match(m, /git merge staging/);
    });
    test("автоподтягивание включено, конфликта нет, занят, уже сказано, влито — молчать", () => {
        assert.equal(conflictTellAct({ on: true, t: c() }).act, "");
        assert.equal(conflictTellAct({ t: c({ conflict: [] }) }).act, "");
        assert.equal(conflictTellAct({ t: c({ conflict: null }) }).act, "");
        assert.equal(conflictTellAct({ t: c(), busy: true }).act, "");
        assert.equal(conflictTellAct({ t: c(), told: true }).act, "");
        assert.equal(conflictTellAct({ t: c({ verdict: { merged: true } }) }).act, "");
    });
});

test("тишина после просьбы о «ГОТОВО»: через 8 минут зовём человека, раньше — ждём", () => {
    const asked = { fp: "f1", at: 1000 }, now = 1000 + ASK_DONE_WAIT_MS;
    assert.equal(silentDoneDue({ asked, fp: "f1", why: NOT_DONE_WHY, now }), true);
    assert.equal(silentDoneDue({ asked, fp: "f1", why: NOT_DONE_WHY, now: now - 1 }), false, "рано");
    assert.equal(silentDoneDue({ asked: { fp: "f0", at: 1000 }, fp: "f1", why: NOT_DONE_WHY, now }), false, "код сменился — спросим заново");
    assert.equal(silentDoneDue({ asked, fp: "f1", why: "другая причина", now }), false, "дело не в докладе");
    assert.equal(silentDoneDue({ asked, fp: "f1", why: NOT_DONE_WHY, busy: true, now }), false, "агент занят");
    assert.equal(silentDoneDue({}), false);
});

test("выключенный автопоезд не вливается при общем обходе", () => {
    const settings = { autoMerge: true, autoTrainOff: { a: 123 } };
    assert.equal(mergeEnabled(settings, "a"), false);
    assert.equal(mergeEnabled(settings, "b"), true);
    assert.equal(mergeEnabled(settings), true);
    assert.equal(mergeEnabled({ autoMerge: false }, "b"), false);
});

test("ранняя синхронизация только при подтверждённом пересечении или готовой зависимости", async () => {
    const {syncBeforeChecks} = await import("./auto-merge-rules.mjs");
    const slot = {plannedBranch:"dev/demo"};
    const t = {kind:"slot",exists:true,branch:"dev/demo",ahead:1,behind:2,conflict:[]};
    assert.equal(syncBeforeChecks(t,slot),false);
    assert.equal(syncBeforeChecks(t,slot,"independent"),false);
    assert.equal(syncBeforeChecks(t,slot,"unknown"),false);
    assert.ok(syncBeforeChecks(t,slot,"overlap"));
    assert.ok(syncBeforeChecks({...t,after:["api"],deps:[{key:"api",merged:true,present:false}]},slot));
    for (const change of [{dirtyTracked:1},{dirtyUntracked:1},{conflict:["a"]},{behind:0},{deps:[{merged:false}]},{branch:"main"},{readOnly:true}])
        assert.equal(syncBeforeChecks({...t,...change},slot,"overlap"),false);
});

test("провал общей проверки останавливает автоповтор только для этой пары коммитов", async () => {
    const {failedCandidate}=await import("./auto-merge-rules.mjs");
    const pin={branch:"dev/demo",base:"a",source:"b"};
    const j={id:"j1",task:"merge",slot:"slot",mergeCandidate:{...pin,status:"failed",tree:"c"}};
    assert.equal(failedCandidate([j],"slot",pin),"j1");
    assert.equal(failedCandidate([j],"other",pin),undefined);
    for (const change of [{base:"z"},{source:"z"},{branch:"dev/other"}])
        assert.equal(failedCandidate([j],"slot",{...pin,...change}),undefined);
    assert.equal(failedCandidate([j,{id:"j2",task:"merge",slot:"slot",status:"ok",actionPin:pin}],"slot",pin),undefined);
});
