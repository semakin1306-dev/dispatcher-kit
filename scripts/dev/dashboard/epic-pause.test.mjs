// epic-pause.test.mjs — пауза в реестре эпиков: запись поля, чтение признака, отказ для слота, отказ в сухом режиме.
// Проверяем настоящий файл реестра во временной папке (DASH_EPIC_FILE), без процессов и git.
//   node --test scripts/dev/dashboard/epic-pause.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epic-pause-"));
process.env.DASH_DATA = path.join(dir, "data");
process.env.DASH_EPIC_FILE = path.join(dir, "epics.json");
fs.mkdirSync(process.env.DASH_DATA, { recursive: true });
fs.writeFileSync(
    process.env.DASH_EPIC_FILE,
    JSON.stringify({
        active: "demo-catalog",
        epics: [
            {
                id: "demo-catalog",
                title: "Учебный каталог: поиск, фильтры",
                status: "open",
                orch: { branch: "dev/epic-demo-catalog", path: path.join(dir, "wt", "epic-demo-catalog") },
                slots: [{ slot: "tr-backend-demo-catalog", tag: "Т1", title: "Поиск", branch: "dev/tr-backend-demo-catalog", area: "backend" }],
            },
            {
                id: "demo-epic-parity",
                title: "CPA паритет",
                status: "open",
                orch: { branch: "dev/epic-demo-epic-parity", path: path.join(dir, "wt", "epic-demo-epic-parity") },
                slots: [],
            },
            {
                id: "closed-one",
                title: "Закрытый",
                status: "closed",
                orch: { branch: "dev/old", path: path.join(dir, "wt", "old") },
                slots: [],
            },
        ],
    }),
);

const { epicPaused, guardEpic, pauseRefusalFor, pausedEpic, pausedEpicIds, setEpicPaused } = await import("./epic-pause.mjs");
const { loadEpics } = await import("../slots.mjs");

const reg = () => loadEpics().epics.find((e) => e.id === "demo-catalog");

test("до нажатия никто не на паузе — отказов нет", () => {
    assert.equal(epicPaused("demo-catalog"), false);
    assert.deepEqual([...pausedEpicIds()], []);
    assert.equal(pauseRefusalFor("tr-backend-demo-catalog", "прогон"), "");
    assert.doesNotThrow(() => guardEpic("tr-backend-demo-catalog", "агент"));
});

test("пауза пишется в реестр и сразу видна по слоту и оркестратору эпика", () => {
    const r = setEpicPaused("demo-catalog", true, { by: "вкладка эпика", now: new Date("2026-12-04T06:29:00.000Z") });
    assert.equal(r.code, 200);
    assert.equal(r.body.paused, true);
    assert.match(r.body.message, /на паузе/);
    assert.equal(reg().pausedAt, "2026-12-04T06:29:00.000Z");
    assert.equal(reg().pausedBy, "вкладка эпика");
    assert.equal(epicPaused("demo-catalog"), true);
    assert.deepEqual([...pausedEpicIds()], ["demo-catalog"]);
    assert.equal(pausedEpic("demo-catalog").pausedBy, "вкладка эпика");
    // слот и оркестратор этого эпика — на паузе; чужой эпик и общие линии (staging) — нет
    assert.match(pauseRefusalFor("tr-backend-demo-catalog", "прогон"), /эпик «Учебный каталог» на паузе.*прогон не запускается/);
    assert.match(pauseRefusalFor("orchestrator@demo-catalog", "агент"), /агент не запускается/);
    assert.equal(pauseRefusalFor("orchestrator@demo-epic-parity", "прогон"), "");
    assert.equal(pauseRefusalFor("orchestrator-staging", "прогон"), "");
    assert.throws(() => guardEpic("tr-backend-demo-catalog", "агент"), /на паузе/);
});

test("повторная пауза и снятие не на паузе — отказ с причиной, а не тихая запись", () => {
    assert.equal(setEpicPaused("demo-catalog", true).code, 409);
    assert.equal(setEpicPaused("nope", true).code, 404);
    assert.equal(setEpicPaused("closed-one", true).code, 409);
});

test("снятие паузы убирает поле совсем — в реестре не остаётся «пауза с»", () => {
    const r = setEpicPaused("demo-catalog", false);
    assert.equal(r.code, 200);
    assert.equal(r.body.paused, false);
    assert.equal(reg().pausedAt, undefined);
    assert.equal(reg().pausedBy, undefined);
    assert.equal(epicPaused("demo-catalog"), false);
    assert.equal(pauseRefusalFor("tr-backend-demo-catalog", "прогон"), "");
    assert.equal(setEpicPaused("demo-catalog", false).code, 409); // уже не на паузе
});

test("кеш паузы не отстаёт: правка реестра снаружи (epic.mjs в терминале) видна сразу", () => {
    const cur = loadEpics();
    cur.epics.find((e) => e.id === "demo-catalog").pausedAt = "2026-12-04T07:00:00.000Z";
    fs.writeFileSync(process.env.DASH_EPIC_FILE, JSON.stringify(cur));
    assert.equal(epicPaused("demo-catalog"), true);
    assert.equal(pausedEpic("demo-catalog").pausedAt, "2026-12-04T07:00:00.000Z");
});
