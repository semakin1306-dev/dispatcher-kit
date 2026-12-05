// epic-freeze.test.mjs — постановка эпика на паузу останавливает то, что УЖЕ идёт: живых агентов эпика и его прогоны.
// Владелец 04.12.2026: «если нажата пауза, то там стоит запрет на запуск агентов, на написание кода, вообще на любые
// операции этого эпика». Запрет «вперёд» проверяют тесты epic-pause*, здесь — «остановить идущее».
// Агенты и прогоны подставные: настоящие процессы не запускаются, git не трогается.
//   node --test scripts/dev/dashboard/epic-freeze.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epic-freeze-"));
process.env.DASH_DRY = "1";
process.env.DASH_DATA = path.join(dir, "data");
process.env.DASH_EPIC_FILE = path.join(dir, "epics.json");
fs.mkdirSync(process.env.DASH_DATA, { recursive: true });
fs.writeFileSync(
    process.env.DASH_EPIC_FILE,
    JSON.stringify({
        active: "cabinet-honesty",
        epics: [
            {
                id: "cabinet-honesty",
                title: "Кабинет без вранья: деньги",
                status: "open",
                pausedAt: "2026-12-04T06:29:00.000Z",
                orch: { branch: "dev/epic-cabinet-honesty", path: path.join(dir, "wt", "epic-cabinet-honesty") },
                slots: [
                    { slot: "tr-backend-cabinet-honesty", tag: "Т1", title: "Деньги", branch: "dev/tr-backend-cabinet-honesty", area: "backend" },
                    { slot: "tr-storefront-cabinet-honesty", tag: "Т2", title: "Экраны", branch: "dev/tr-storefront-cabinet-honesty", area: "storefront" },
                ],
            },
            {
                id: "cpa-scaleo-parity",
                title: "CPA паритет",
                status: "open",
                orch: { branch: "dev/epic-cpa-scaleo-parity", path: path.join(dir, "wt", "epic-cpa-scaleo-parity") },
                slots: [{ slot: "tr-backend-cpa-scaleo-parity", tag: "Т1", title: "CPA", branch: "dev/tr-backend-cpa-scaleo-parity", area: "backend" }],
            },
        ],
    }),
);

await import("./wiring.mjs");
const { S } = await import("./state.mjs");
const { agents } = await import("./agents.mjs");
const { addJob, jobList, loadJobs } = await import("./jobs.mjs");
const { addCard, inboxCards, loadInbox } = await import("./inbox.mjs");
loadJobs([]); // пустой журнал прогонов: тест не читает настоящий
loadInbox(); // карточки — из пустой папки данных теста
const { freezeEpic, pauseWatch } = await import("./epic-freeze.mjs");

const fakeAgent = (key) => ({ key, dead: false, busy: true, stopping: false, items: [], rev: 0, pending: new Map(), proc: null });

test("пауза останавливает живых агентов эпика, снимает его прогоны и карточки — чужое не трогает", async () => {
    const mine = fakeAgent("tr-backend-cabinet-honesty"), orch = fakeAgent("orchestrator@cabinet-honesty"), other = fakeAgent("tr-backend-cpa-scaleo-parity")
    agents.set(mine.key, mine);
    agents.set(orch.key, orch);
    agents.set(other.key, other);
    addJob({ id: "j1", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", task: "be-jest", status: "running", lane: "test" });
    addJob({ id: "j2", epic: "cabinet-honesty", tree: "tr-storefront-cabinet-honesty", task: "sf-vitest", status: "queued", lane: "test" });
    addJob({ id: "j3", epic: "cpa-scaleo-parity", tree: "tr-backend-cpa-scaleo-parity", task: "be-jest", status: "running", lane: "test" });
    addJob({ id: "j4", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", task: "be-jest", status: "ok", lane: "test" });
    addCard({ id: "ib1", kind: "relay", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", to: "tr-backend-cabinet-honesty", at: Date.now() });
    addCard({ id: "ib2", kind: "slotstart", epic: "cabinet-honesty", tree: "tr-storefront-cabinet-honesty", at: Date.now() });
    addCard({ id: "ib3", kind: "ownerq", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", at: Date.now() }); // вопрос владельцу — не работа, остаётся
    addCard({ id: "ib4", kind: "relay", epic: "cpa-scaleo-parity", tree: "tr-backend-cpa-scaleo-parity", to: "tr-backend-cpa-scaleo-parity", at: Date.now() });

    const r = await freezeEpic("cabinet-honesty", { why: "эпик на паузе" });
    assert.deepEqual(r, { agents: 2, jobs: 2, cards: 2 });

    // агенты эпика остановлены (stopAgent ставит stopping), чужой — нет
    assert.equal(mine.stopping, true);
    assert.equal(orch.stopping, true);
    assert.equal(other.stopping, false);
    // прогоны эпика сняты, законченный и чужой — не тронуты
    const by = (id) => jobList().find((j) => j.id === id);
    // идущий прогон получает отметку cancelled: процесс снимается, итог «cancelled» ставит сам прогон, когда закончится
    assert.equal(by("j1").cancelled, true);
    assert.equal(by("j2").status, "cancelled");
    assert.equal(by("j3").status, "running");
    assert.equal(by("j4").status, "ok");
    assert.match(by("j1").summary, /снят: эпик на паузе/);
    // карточки работы эпика убраны, вопрос владельцу и чужая карточка остались
    const ids = inboxCards().map((c) => c.id);
    assert.ok(!ids.includes("ib1"));
    assert.ok(!ids.includes("ib2"));
    assert.ok(ids.includes("ib3"));
    assert.ok(ids.includes("ib4"));
});

test("сторож добивает пережившее нажатие (пауза из терминала, пауза до перезапуска) и молчит без паузы", async () => {
    // процессы «уже умерли» (stopAgent снял их в прошлом тесте), а в очередь успел встать новый прогон эпика
    agents.get("tr-backend-cabinet-honesty").dead = true;
    agents.get("orchestrator@cabinet-honesty").dead = true;
    addJob({ id: "j5", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", task: "be-jest", status: "queued", lane: "test" });
    const r = await pauseWatch();
    assert.deepEqual(r, [{ epic: "cabinet-honesty", agents: 0, jobs: 1, cards: 0 }]);
    assert.equal(jobList().find((j) => j.id === "j5").status, "cancelled");
    // сняли паузу (как epic.mjs resume или кнопка ▶) — сторож не трогает ничего
    const reg = JSON.parse(fs.readFileSync(process.env.DASH_EPIC_FILE, "utf8"));
    delete reg.epics.find((e) => e.id === "cabinet-honesty").pausedAt;
    fs.writeFileSync(process.env.DASH_EPIC_FILE, JSON.stringify(reg));
    addJob({ id: "j6", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", task: "be-jest", status: "queued", lane: "test" });
    assert.deepEqual(await pauseWatch(), []);
    assert.equal(jobList().find((j) => j.id === "j6").status, "queued");
    assert.equal(agents.get("tr-backend-cpa-scaleo-parity").stopping, false);
});

test("прогон эпика на паузе не берётся из очереди, прогон соседнего эпика — берётся", async () => {
    // вернуть паузу (как кнопка ⏸): пишем реестр напрямую — в сухом режиме setEpicPaused отказывает
    const reg = JSON.parse(fs.readFileSync(process.env.DASH_EPIC_FILE, "utf8"));
    reg.epics.find((e) => e.id === "cabinet-honesty").pausedAt = "2026-12-04T06:29:00.000Z";
    fs.writeFileSync(process.env.DASH_EPIC_FILE, JSON.stringify(reg));
    const { holdOk } = await import("./runner.mjs");
    agents.get("tr-backend-cpa-scaleo-parity").dead = true; // чужой слот свободен: держать его нечему, кроме паузы
    const mine = { id: "j8", epic: "cabinet-honesty", tree: "tr-backend-cabinet-honesty", task: "be-jest", status: "queued" };
    const other = { id: "j9", epic: "cpa-scaleo-parity", tree: "tr-backend-cpa-scaleo-parity", task: "be-jest", status: "queued" };
    assert.equal(holdOk(mine), false);
    assert.equal(mine.waitReason, "эпик на паузе");
    assert.equal(holdOk(other), true);
});
