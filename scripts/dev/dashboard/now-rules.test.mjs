// now-rules.test.mjs — правила панели «Сейчас»: очередь решений, режим, здоровье, смена, безопасное состояние.
// Без браузера: чистые функции, на вход данные, на выход объекты.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ageText, groupItems, healthView, inFlight, modeView, operatorInbox, rankItems, settingChanges, shiftDigest } from "./ui/now-rules.js";

test("rankItems: сначала последствие, потом возраст, потом исходный порядок", () => {
    const now = 1_000_000;
    const items = [
        { k: "warn", at: now - 1_000, t: "новое ожидание" },
        { k: "warn", at: now - 90_000, t: "старое ожидание" },
        { k: "bad", at: now - 5_000, t: "новый блокер" },
        { k: "bad", at: now - 50_000, t: "старый блокер" },
        { k: "info", t: "к сведению" },
    ];
    const r = rankItems(items, now);
    assert.deepEqual(r.map((x) => x.t), ["старый блокер", "новый блокер", "старое ожидание", "новое ожидание", "к сведению"]);
    assert.equal(r[0].ageMs, 50_000);
    assert.equal(r[4].ageMs, null);
    // вход не мутирован
    assert.equal(items[0].ageMs, undefined);
});

test("groupItems: группировка по смыслу, а не по типу", () => {
    const g = groupItems([
        { k: "bad", group: "Вопросы", t: "a" },
        { k: "warn", group: "Вопросы", t: "b" },
        { k: "bad", group: "Слоты", t: "c" },
        { k: "info", t: "d" },
    ]);
    assert.deepEqual(Object.keys(g), ["Вопросы", "Слоты", "Прочее"]);
    assert.equal(g["Вопросы"].length, 2);
    assert.equal(g["Прочее"].length, 1);
});

test("modeView: ручной, коммит, влив и стоп говорят, что будет дальше", () => {
    const manual = modeView({});
    assert.equal(manual.id, "manual");
    assert.equal(manual.label, "Ручной");
    assert.match(manual.next, /ждёт вашего «Влить»/);
    assert.equal(manual.flags[0], "автопоезд выкл.");

    const commit = modeView({ autoCommit: true, autoTrain: true, selfCommit: "station" });
    assert.equal(commit.id, "commit");
    assert.match(commit.next, /автокоммит/);
    assert.equal(commit.flags[0], "автопоезд");
    assert.equal(commit.flags[1], "коммит: после станции");

    const merge = modeView({ autoMerge: true });
    assert.equal(merge.id, "merge");
    assert.match(merge.next, /автовлив/);
    assert.equal(merge.tone, "warn");

    const hold = modeView({ autoMerge: true }, { drain: { by: "стоп всё" } });
    assert.equal(hold.id, "hold");
    assert.equal(hold.tone, "bad");
    assert.match(hold.next, /заморожены/);
    const standby = modeView({ autoMerge: true }, { drain: { standby: true } });
    assert.equal(standby.label, "Ожидание");
    assert.match(standby.next, /не запускаются/);
});

test("healthView: свежий пульт зелёный, старый пульс и мало памяти — сбой", () => {
    const ok = healthView({
        pulse: { ageSec: 12 },
        snapAgeSec: 8,
        agents: { a: { running: true, busy: true, pending: 0 }, b: { running: true, busy: false } },
        queue: { q: 2 },
        mem: { freeCommitGB: 20 },
        serverOnline: true,
    });
    assert.equal(ok.tone, "ok");
    assert.equal(ok.text, "всё живо");

    const bad = healthView({
        pulse: { ageSec: 240 },
        snapAgeSec: 600,
        agents: { a: { running: true, busy: false, pending: 1 } },
        queue: { q: 25 },
        mem: { freeCommitGB: 2 },
        serverOnline: false,
        drain: { since: 1, by: "стоп всё" },
    });
    assert.equal(bad.tone, "bad");
    assert.equal(bad.text, "есть сбой");
    const labels = bad.items.map((x) => x.label);
    assert.ok(labels.includes("пульс"));
    assert.ok(labels.includes("снимок"));
    assert.ok(labels.includes("связь"));
    assert.ok(labels.includes("движение"));
    assert.equal(bad.items.find((x) => x.label === "пульс").value, "нет 4 мин");
    assert.equal(bad.items.find((x) => x.label === "память").tone, "bad");
});

test("settingChanges: только отличия от безопасных умолчаний", () => {
    assert.deepEqual(settingChanges({}), []);
    const c = settingChanges({ autoMerge: true, selfCommit: "station", commitTrailer: "Wave: WV-1", autoTrain: false });
    assert.deepEqual(c.map((x) => x.label), ["автовлив", "коммит агента", "подпись коммита"]);
    assert.equal(c.find((x) => x.key === "selfCommit").value, "после станции");
    assert.equal(c.find((x) => x.key === "commitTrailer").value, "задана");
});

test("shiftDigest: влилось, упало, ждёт, изменилось, подозрительно", () => {
    const now = 10_000_000;
    const S = {
        jobs: [
            { id: "j1", task: "merge", tree: "П2", status: "ok", endedAt: now - 1_000 },
            { id: "j2", task: "deploy-staging", status: "ok", endedAt: now - 2_000 },
            { id: "j3", task: "build", tree: "П1", status: "fail", endedAt: now - 3_000, envFail: true, summary: "ENOSPC" },
            { id: "j4", task: "tests", tree: "П1", status: "queued", queuedAt: now - 4_000, waitReason: "ждёт память" },
        ],
        inbox: [{ id: "q1", kind: "ownerq", tree: "П2", at: now - 7_200_000, text: "Разрешить scripts/**?" }],
        settings: { autoMerge: true },
        agents: { П1: { running: true, busy: false, idleSec: 4_000 } },
        snapAgeSec: 600,
        serverOnline: true,
    };
    const d = shiftDigest(S, { since: now - 12 * 3600e3, now });
    assert.equal(d.counts.merged, 2);
    assert.equal(d.counts.failed, 1);
    assert.equal(d.counts.waiting, 2);
    assert.equal(d.counts.changed, 1);
    assert.equal(d.counts.suspicious, 2); // молчащий агент + старый снимок
    assert.equal(d.counts.total, 8);
    assert.equal(d.failed[0].infra, true);
    assert.match(d.questions[0].text, /scripts/);
    assert.equal(d.changed[0].label, "автовлив");
    assert.match(d.suspicious[0].text, /молчит/);
});

test("shiftDigest: пустое окно — честный ноль, без выдуманных событий", () => {
    const d = shiftDigest({ jobs: [], inbox: [], settings: {}, agents: {} }, { since: 100, now: 200 });
    assert.equal(d.counts.total, 0);
    assert.deepEqual(d.merged, []);
    assert.deepEqual(d.failed, []);
});

test("inFlight: считает то, что нельзя убивать", () => {
    const f = inFlight({
        jobs: [
            { id: "j1", status: "running" },
            { id: "j2", status: "queued" },
            { id: "j3", status: "ok" },
        ],
        agents: { a: { busy: true }, b: { pending: 1 }, c: { busy: false } },
        drain: { by: "стоп всё" },
    });
    assert.equal(f.running.length, 1);
    assert.equal(f.waiting.length, 1);
    assert.equal(f.agents.length, 2);
    assert.equal(f.drain, true);
    assert.match(f.text, /1 прогон/);
    assert.match(f.text, /2 агент/);
    assert.match(f.text, /1 в очереди/);
});

test("ageText: минуты, часы, сутки", () => {
    assert.equal(ageText(30_000), "0 мин");
    assert.equal(ageText(35 * 60_000), "35 мин");
    assert.equal(ageText(2 * 3600_000 + 14 * 60_000), "2 ч 14 мин");
    assert.equal(ageText(2 * 86400_000 + 3 * 3600_000), "2 сут 3 ч");
});


test("light: вопрос владельцу и вердикт доступны без навигации по поездам", () => {
    const question = { k: "warn", group: "Вопросы", t: "Выбрать вариант" };
    const stall = { k: "warn", group: "Прогоны", t: "Ждёт ресурса" };
    const recent = { kind: "slot", exists: true, title: "Правка", review: { verdict: "ЗА", fresh: false, reportedAt: 12 } };
    const unrelated = { kind: "main", exists: true, review: { verdict: "ЗА", fresh: true } };
    const result = operatorInbox([question, stall], [recent, unrelated]);
    assert.deepEqual(result.decisions, [question]);
    assert.deepEqual(result.verdicts, [{ title: "Правка", verdict: "ЗА", current: false, at: 12 }]);
});
