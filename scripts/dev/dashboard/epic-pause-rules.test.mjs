// epic-pause-rules.test.mjs — правила паузы эпика: признак, запись реестра, текст отказа, что останавливать.
// Владелец 04.12.2026: «если нажата пауза, то там стоит запрет на запуск агентов, на написание кода, вообще на любые
// операции этого эпика». Проверяем то, что решает «можно/нельзя» и «что остановить», — без процессов и git.
//   node --test scripts/dev/dashboard/epic-pause-rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { freezeSummary, pauseAllowed, pauseAudit, pauseBadge, pauseOf, pausePatch, pauseRefusal, shortEpicName } from "./epic-pause-rules.mjs";

const EPIC = { id: "cabinet-honesty", title: "Кабинет без вранья: деньги, экраны, тексты", status: "open" };

test("пауза — поле реестра: постановка и снятие не оставляют следов в другом направлении", () => {
    assert.deepEqual(pauseOf(EPIC), { paused: false, since: "", by: "" });
    const on = pausePatch(EPIC, true, { at: "2026-12-04T06:29:00.000Z", by: "вкладка эпика" });
    assert.equal(on.pausedAt, "2026-12-04T06:29:00.000Z");
    assert.equal(on.pausedBy, "вкладка эпика");
    assert.deepEqual(pauseOf(on), { paused: true, since: "2026-12-04T06:29:00.000Z", by: "вкладка эпика" });
    const off = pausePatch(on, false);
    assert.equal(off.pausedAt, undefined);
    assert.equal(off.pausedBy, undefined);
    assert.deepEqual(pauseOf(off), { paused: false, since: "", by: "" });
    // исходная запись не меняется: реестр правит вызывающий, а не эта функция
    assert.equal(EPIC.pausedAt, undefined);
});

test("имя эпика для текстов — до двоеточия", () => {
    assert.equal(shortEpicName(EPIC), "Кабинет без вранья");
    assert.equal(shortEpicName({ id: "x" }), "x");
    assert.equal(shortEpicName(null), "");
});

test("отказ говорит, что именно стоит и как это снять — один текст на все места", () => {
    // Время — местное, как его показывает человеку диспетчерская: строим дату из местных частей,
    // иначе на CI с UTC тест ждал бы 07:29 при 06:29 UTC.
    const at = new Date(2026, 11, 4, 7, 29, 0);
    const on = pausePatch(EPIC, true, { at: at.toISOString() });
    const why = pauseRefusal(on, "прогон", new Date(2026, 11, 4, 12, 0, 0));
    assert.match(why, /эпик «Кабинет без вранья» на паузе/);
    assert.match(why, /прогон не запускается/);
    assert.match(why, /с сегодня 07:29/); // тот же день — без даты, время местное
    assert.match(why, /▶ на вкладке эпика/);
    // другой день — с датой
    assert.match(pauseRefusal(on, "влив", new Date(2026, 11, 5, 12, 0, 0)), /с 04\.12, 07:29/);
    // до паузы отказ не врёт про время
    assert.match(pauseRefusal(on, "влив", new Date(2026, 11, 5, 12, 0, 0)), /влив не запускается/);
    // без паузы отказа нет вовсе
    assert.equal(pauseRefusal(EPIC, "прогон"), "");
    assert.equal(pauseBadge(EPIC), "");
    assert.match(pauseBadge(on), /^на паузе с /);
});

test("на паузе останавливают живых агентов эпика и его незаконченные прогоны — и только их", () => {
    const agents = [
        { key: "orchestrator@cabinet-honesty", epic: "cabinet-honesty", running: true },
        { key: "tr-backend-cabinet-honesty", epic: "cabinet-honesty", running: true },
        { key: "tr-backend-cabinet-honesty", epic: "cabinet-honesty", running: false }, // уже мёртв — не трогаем
        { key: "orchestrator@cpa-scaleo-parity", epic: "cpa-scaleo-parity", running: true }, // чужой эпик — не трогаем
    ];
    const jobs = [
        { id: "j1", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", status: "running" },
        { id: "j2", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", status: "queued" },
        { id: "j3", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", status: "ok" }, // закончен — не трогаем
        { id: "j4", epic: "cpa-scaleo-parity", tree: "tr-backend-cpa-scaleo-parity", status: "running" },
        { id: "j5", epic: "cabinet-honesty", tree: "orchestrator-staging", status: "waiting" },
    ];
    const r = pauseAudit({ paused: ["cabinet-honesty"], agents, jobs });
    assert.deepEqual(r.stopAgents, ["orchestrator@cabinet-honesty", "tr-backend-cabinet-honesty"]);
    assert.deepEqual(r.cancelJobs, ["j1", "j2", "j5"]);
    // пустой список паузы — никого не останавливаем
    assert.deepEqual(pauseAudit({ paused: [], agents, jobs }), { stopAgents: [], cancelJobs: [] });
});

test("итог постановки на паузу — человеческий, а не «ok»", () => {
    assert.equal(freezeSummary({}), "работы не было — останавливать нечего");
    assert.equal(freezeSummary({ agents: 3 }), "остановлено агентов: 3");
    assert.equal(freezeSummary({ agents: 2, jobs: 1, cards: 4 }), "остановлено агентов: 2, снято прогонов: 1, снято карточек работы: 4");
});

test("закрытый эпик: пауза не нужна, снимать нечего", () => {
    assert.deepEqual(pauseAllowed({ status: "closed", paused: false }), { pause: false, resume: false, why: "эпик закрыт" });
    assert.deepEqual(pauseAllowed({ status: "open", paused: false }), { pause: true, resume: false, why: "" });
    assert.deepEqual(pauseAllowed({ status: "open", paused: true }), { pause: false, resume: true, why: "" });
});
