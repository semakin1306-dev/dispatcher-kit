// Правила приёмки (accept-rules.mjs): разбор чек-листа, метки [iN] в выводе прогона, запись волны через повторные
// вливы, напоминания «ПОСЛЕ ВЫКАТА».
//   node --test scripts/dev/dashboard/accept-rules.test.mjs
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as R from "./accept-rules.mjs";

const CHK =
    "WV-0001\n```checklist\n- i1 | /orders | открыть список заказов | видна таблица из 3 строк | авто\n- " +
    "i2 | /orders/new | отправить пустую форму | ошибка «Заполните имя» | руками\n- i2b | /orders/new | " +
    "имя из 300 знаков | ошибка длины | auto\n```\nПрочее — руками.";

describe("чек-лист: строгий формат", () => {
    test("пять полей, id, «авто»/«руками»; текст вне блока не берётся", () => {
        const { items, errors } = R.parseChecklist(CHK);
        assert.deepEqual(errors, []);
        assert.deepEqual(items.map((x) => [x.id, x.how]), [["i1", "auto"], ["i2", "manual"], ["i2b", "auto"]]);
        assert.deepEqual(items[0], { id: "i1", where: "/orders", todo: "открыть список заказов", expect: "видна таблица из 3 строк", how: "auto", state: "todo", comment: "" });
    });
    test("без блока checklist — ничего, с причиной", () => {
        const r = R.parseChecklist("- i1 | / | x | y | авто");
        assert.deepEqual(r.items, []);
        assert.match(r.errors[0], /нет блока/);
    });
    test("кривые строки — в ошибки, годные — в пункты; повтор id не берётся; «|» внутри ожидаемого сохраняется", () => {
        const r = R.parseChecklist(
            "```checklist\n- i1 | / | x | y | авто\n- шаг без id | a | b | c | авто\n- i2 | / | x | авто\n- i3 | " +
                "/ | x | y | может быть\n- i1 | / | снова | z | руками\n- i4 | / | x | a | b | руками\n```",
        );
        assert.deepEqual(r.items.map((x) => x.id), ["i1", "i4"]);
        assert.equal(r.items[1].expect, "a | b");
        assert.equal(r.errors.length, 4);
        assert.match(r.errors.join("\n"), /без id/);
        assert.match(r.errors.join("\n"), /i2: нужно пять полей/);
        assert.match(r.errors.join("\n"), /i3: последнее поле/);
        assert.match(r.errors.join("\n"), /i1: такой пункт уже есть/);
    });
    test("просьба к агенту описывает формат и метки; без команды приёмки — всё «руками»", () => {
        const w = { tag: "П1", key: "wv0001-a", wave: "WV-0001" };
        const t = R.acceptAskText(w, { specs: ["e2e/wv-0001.accept.spec.ts"], standUrl: "https://stand.example.com", runnable: true });
        assert.match(t, /```checklist/);
        assert.match(t, /\[iN\]/);
        assert.match(t, /stand\.example\.com/);
        assert.match(t, /wv-0001\.accept\.spec\.ts/);
        assert.match(R.acceptAskText(w, {}), /все пункты — «руками»/);
        assert.doesNotMatch(t, /по вагону/, "у обычной волны шапки вагона нет");
    });
    test("вагон поезда: просьба называет вагон, ответ про другой вагон не принимается", () => {
        const h = R.wagonAskHead({ wave: "WV-0007", title: "WV-0007 Поиск", merge: { sha: "abcdef1234567" } });
        assert.match(h, /по вагону WV-0007 \(«Поиск»\)/);
        assert.match(h, /коммитом abcdef1234/);
        assert.equal(R.checklistForWave("WV-0007\n" + CHK, "WV-0007").ok, true);
        assert.match(R.checklistForWave("WV-0008: чек-лист", "WV-0007").why, /начинается с WV-0008, а спрашивали WV-0007/);
        assert.equal(R.checklistForWave("без номера", "WV-0007").ok, false);
        assert.equal(R.checklistForWave("любой", "").ok, true);
    });
});

describe("вывод прогона: метки [iN] → пункты", () => {
    test("строки разных раннеров: ✓/✘/×/✕, PASSED/FAILED, пропуск", () => {
        const cases = [
            ["  ✓  1 [chromium] › e2e/wv-0001.accept.spec.ts:5:3 › [i1] список заказов (1.2s)", "ok"],
            ["  ✘  2 [chromium] › e2e/wv-0001.accept.spec.ts:9:3 › [i2] пустая форма (3.4s)", "bad"],
            ["    ✓ [i1] список заказов (5 ms)", "ok"],
            ["    ✕ [i2] пустая форма (12 ms)", "bad"],
            [" × e2e/wv-0001.spec.ts > [i3] длина имени", "bad"],
            ["tests/test_orders.py::test_list[i1] PASSED   [ 50%]", "ok"],
            ["tests/test_orders.py::test_form[i2] FAILED   [100%]", "bad"],
            ["  -  3 [chromium] › e2e/a.spec.ts:12:3 › [i4] позже", "skip"],
            ["    ○ skipped [i5] позже", "skip"],
            ["  ● [i2] пустая форма", "bad"],
            ["ошибка в шаге [i2]: ожидалось «Заполните имя»", ""],
            ["  ✓ без метки", ""],
        ];
        for (const [l, st] of cases)
            assert.equal(R.lineStatus(l), st, l);
    });
    test("волна строки — по номеру в имени файла, при одной волне — она; итог по пункту — худший; повтор после ✗ — «flaky»", () => {
        const out = [
            "  ✓  1 › e2e/wv-0001.accept.spec.ts:5:3 › [i1] список",
            "  ✘  2 › e2e/wv-0002.accept.spec.ts:5:3 › [i1] поиск",
            "  ✓  3 › e2e/wv-0002.accept.spec.ts:5:3 › [i1] поиск (retry #1)",
            "  ✓  4 › e2e/wv-0001.accept.spec.ts:9:3 › [i2] форма",
            "  ✘  5 › e2e/wv-0001.accept.spec.ts:9:3 › [i2] форма, мобильный вид",
            "  ✓  6 › e2e/wv-0003.accept.spec.ts:1:1 › [i1] чужая волна",
        ].join("\n");
        const r = R.parseAcceptOutput(out, ["WV-0001", "WV-0002"]);
        const by = Object.fromEntries(r.map((x) => [x.wave + " " + x.id, x.st]));
        assert.deepEqual(by, { "WV-0001 i1": "ok", "WV-0002 i1": "flaky", "WV-0001 i2": "bad", "WV-0003 i1": "ok" });
        const one = R.parseAcceptOutput("    ✓ [i1] список (5 ms)\n    ✕ [i2] форма", ["wv-0009"]);
        assert.deepEqual(one.map((x) => [x.wave, x.id, x.st, x.title]), [["WV-0009", "i1", "ok", "[i1] список"], ["WV-0009", "i2", "bad", "[i2] форма"]]);
    });
    test("итоги на пункты: худший остаётся, тест без пункта — «без пункта», перепрогон одного пункта не трогает другие", () => {
        const e = { items: R.parseChecklist(CHK).items };
        const s = R.applyResults(e, [{ id: "i1", st: "ok", title: "[i1] a" }, { id: "i2", st: "bad", title: "[i2] b" }, { id: "i9", st: "ok", title: "[i9] лишний" }], { job: "j1", at: 1 });
        assert.deepEqual(s, { ok: 2, bad: 1, skip: 0, stray: 1 });
        assert.equal(e.items[0].auto.st, "ok");
        assert.equal(e.items[1].auto.st, "bad");
        assert.equal(e.items[2].auto, undefined);
        assert.deepEqual(e.autoStray.map((a) => a.title), ["[i9] лишний"]);
        R.applyResults(e, [{ id: "i2", st: "ok", title: "[i2] b" }], { job: "j2", at: 2, only: ["i2"] });
        assert.equal(e.items[1].auto.st, "ok");
        assert.equal(e.items[0].auto.job, "j1", "i1 не гонялся — прежний итог");
        assert.deepEqual(e.autoRun, { job: "j2", at: 2 });
    });
    test("итоги, пришедшие раньше чек-листа, ложатся на пункты по меткам (и подпункт i2b)", () => {
        const e = { items: R.parseChecklist(CHK).items, autoStray: [{ st: "bad", title: "[i2b] длина", job: "j1", at: 2 }, { st: "ok", title: "служебный тест", job: "j1", at: 3 }] };
        assert.equal(R.accRestray(e), true);
        assert.equal(e.items[2].auto.st, "bad");
        assert.equal(e.autoStray.length, 1);
    });
    test("метки для перепрогона части пунктов и спеки волны по номеру в пути", () => {
        assert.equal(R.itemsGrep(["i1", "i3", "i1"]), "\\[i1\\]|\\[i3\\]");
        assert.ok(new RegExp(R.itemsGrep(["i1", "i3"])).test("[i3] форма"));
        assert.deepEqual(
            R.specsForWave(
                [
                    "e2e/wv-0001.accept.spec.ts",
                    "e2e/wv0001-extra.accept.spec.ts",
                    "e2e/wv-0010.accept.spec.ts",
                    "e2e/common.accept.spec.ts",
                ],
                "WV-0001",
            ),
            ["e2e/wv-0001.accept.spec.ts", "e2e/wv0001-extra.accept.spec.ts"],
        );
        assert.deepEqual(R.specsForWave(["a"], ""), []);
    });
});

describe("приёмка: пустая спека, «руками владельца», каскад пропусков и чужое красное staging", () => {
    test("спека приёмки не написана — это задача дописать, а не «всё руками»", () => {
        const w = { tag: "П1", key: "wv0001-a", wave: "WV-0001" }, due = Date.UTC(2026, 11, 8, 9, 0);
        const t = R.acceptAskText(w, { runnable: true, specGlob: "e2e/**/*.accept.spec.ts", specDueAt: due });
        assert.match(t, /допиши спеку приёмки/);
        assert.match(t, /2026-12-08 09:00 UTC/);
        assert.doesNotMatch(t, /Пометь ВСЕ пункты/);
        assert.match(t, /руками владельца/);
        assert.equal(R.acceptSpecDue(1000, 2000), 3000);
    });
    test("ручной пункт про деньги/почту — «руками владельца», авто с той же темой — нет", () => {
        const r = R.parseChecklist(
            "```checklist\n- i1 | /balance | пополнить баланс на стенде | сумма выросла | руками\n" +
                "- i2 | /mail | письмо пришло | есть в инбоксе | авто\n" +
                "- i3 | /orders | открыть список | строки видны | руками\n```",
        );
        assert.deepEqual(r.items.map((x) => [x.id, x.role || ""]), [["i1", "owner"], ["i2", ""], ["i3", ""]]);
    });
    test("перепрогон красных берёт и пропущенные той же serial-спеки; итог с пропуском — неполный", () => {
        const items = [
            { id: "i1", how: "auto", auto: { st: "bad" } },
            { id: "i2", how: "auto", auto: { st: "skip" } },
            { id: "i3", how: "manual", state: "todo" },
        ];
        assert.deepEqual(R.rerunItemIds(items), ["i1", "i2"]);
        assert.deepEqual(R.rerunItemIds([{ id: "i1", how: "auto", auto: { st: "skip" } }]), [], "без красного пропуск не гоняем");
        assert.deepEqual(R.runIncomplete({ skip: 2 }), { incomplete: true, why: "пропущено 2 — не проверено" });
        assert.deepEqual(R.runIncomplete({ skip: 0 }), { incomplete: false, why: "" });
    });
    test("чужое красное staging: свой эпик — не блокирует, чужой или без атрибуции — блокирует", () => {
        const red = { "a.spec.ts": { jobId: "j1" }, "b.spec.ts": { jobId: "j2" }, "c.spec.ts": { jobId: "j3" } };
        const epicOfJob = (id) => (id === "j1" ? "mine" : id === "j2" ? "other" : "");
        assert.deepEqual(R.foreignStagingRed(red, { epic: "mine", epicOfJob }), ["b.spec.ts", "c.spec.ts"]);
        assert.deepEqual(R.foreignStagingRed(red, { epic: "mine", epicOfJob: () => "mine" }), []);
        assert.deepEqual(R.foreignStagingRed({}, { epic: "mine" }), []);
    });
});

describe("приёмка: потолок вопросов и свежесть стенда", () => {
    test("потолок видит задачу вагона (accFor), а не только ключ слота", () => {
        const jobs = [
            { task: "accept-ask", tree: "train-1#WV-1", accFor: "train-1", status: "ok", fpStart: "fp" },
            { task: "accept-ask", tree: "train-1", status: "ok", fpStart: "fp" },
            { task: "accept-ask", tree: "train-1", status: "fail", fpStart: "fp" },
        ];
        assert.deepEqual(R.askCapReached(jobs, { tree: "train-1", fp: "fp" }), { reached: true, n: 3, limit: 3 });
        assert.equal(R.askCapReached(jobs, { tree: "train-1", fp: "other" }).n, 0);
    });
    test("повторный чек-лист сохраняет ручные отметки по неизменённым пунктам, авто — нет", () => {
        const prev = [
            { id: "i1", how: "manual", todo: "открыть", expect: "таблица", state: "ok", comment: "норм" },
            { id: "i2", how: "auto", todo: "нажать", expect: "ошибка", state: "ok" },
            { id: "i3", how: "manual", todo: "старое", expect: "x", state: "bad" },
        ];
        const next = [
            { id: "i1", how: "manual", todo: "открыть", expect: "таблица", state: "todo" },
            { id: "i2", how: "auto", todo: "нажать", expect: "ошибка", state: "todo" },
            { id: "i3", how: "manual", todo: "новое", expect: "x", state: "todo" },
        ];
        const got = R.carryManualMarks(prev, next);
        assert.deepEqual(got.map((x) => x.state), ["ok", "todo", "todo"]);
        assert.equal(got[0].comment, "норм");
    });
    test("стенд отстал после влива; выкат после вливов — свежий", () => {
        assert.deepEqual(R.standStale(0, [10]), { stale: false, merges: 0, at: 0 }, "выката в истории нет — не судим");
        assert.deepEqual(R.standStale(10, [5, 9, 10]), { stale: false, merges: 0, at: 10 });
        assert.deepEqual(R.standStale(10, [5, 11, 12]), { stale: true, merges: 2, at: 10 });
    });
});

describe("запись приёмки волны через повторные вливы", () => {
    const items = (st = {}) => R.parseChecklist(CHK).items.map((x) => ({ ...x, state: st[x.id] || "todo" }));
    const pfOf = (m) => (s) => m[s];
    test("ключ — по самому раннему вливу; уже заведённая запись находится и по учтённым ею вливам", () => {
        assert.equal(R.accBaseKey({}, "w", ["c", "b", "a"]), "w|a");
        assert.equal(R.accBaseKey({ "w|old": { merges: ["old", "a"] } }, "w", ["b", "a"]), "w|old");
        assert.equal(R.accBaseKey({ "w-x|a": { merges: ["a"] } }, "w", ["a"]), "w|a", "чужая волна с похожим ключом не берётся");
        assert.equal(R.accBaseKey({}, "w", []), "w|");
    });
    test("новый влив с кодом продукта снимает вердикт «на разбор», отметки остаются с пометкой", () => {
        const acc = { "w|a": { ...R.accFresh("w", ["a"]), items: items({ i1: "ok", i2: "bad" }), verdict: "rejected", sentAt: 5 } };
        const r = R.accAdvance(acc, "w", ["b", "a"], pfOf({ b: ["src/orders.ts"] }), 1000);
        const e = acc[r.key];
        assert.equal(r.changed, true);
        assert.equal(e.verdict, null);
        assert.equal(e.sentAt, null);
        assert.deepEqual({ sha: e.reopened.sha, prev: e.reopened.prev, n: e.reopened.n, marked: e.reopened.marked }, { sha: "b", prev: "rejected", n: 1, marked: 2 });
        assert.equal(e.items[0].before, "b");
        assert.equal(e.items[2].before, undefined);
        assert.equal(R.accAdvance(acc, "w", ["b", "a"], pfOf({ b: ["src/orders.ts"] })).changed, false, "идемпотентно");
    });
    test("влив только тестов после «принято» приёмку не трогает; git не ответил — обход ждёт", () => {
        const acc = { "w|a": { ...R.accFresh("w", ["a"]), items: items({ i1: "ok" }), verdict: "accepted", sentAt: 9 } };
        R.accAdvance(acc, "w", ["c", "b", "a"], pfOf({ b: [] }));
        assert.equal(acc["w|a"].verdict, "accepted");
        assert.deepEqual(acc["w|a"].merges, ["a", "b"], "c ещё не посчитан");
    });
    test("автозакрытие — только если ни один влив не трогал код продукта и вердикта не было", () => {
        assert.equal(R.accAutoCloseDue(undefined, ["x", "y"], pfOf({ x: [], y: [] })), true);
        assert.equal(R.accAutoCloseDue({}, ["x", "y"], pfOf({ x: [], y: ["src/a.ts"] })), false);
        assert.equal(R.accAutoCloseDue({}, ["x", "y"], pfOf({ x: [] })), false, "не всё известно");
        assert.equal(R.accAutoCloseDue({ verdict: "rejected" }, ["x"], pfOf({ x: [] })), false);
        assert.equal(R.accAutoCloseDue({ prod: true }, ["x"], pfOf({ x: [] })), false);
    });
});

describe("итоги и напоминания", () => {
    test("письмо агенту: «не принято» — его плохие пункты и комментарий; «принято» — подтверждение", () => {
        const e = { verdict: "rejected", comment: "форма", items: items2() };
        const t = R.verdictText({ tag: "П1", merge: { sha: "abcdef12345" } }, e);
        assert.match(t, /НЕ ПРИНЯТО \(П1, влив abcdef1234\)/);
        assert.match(t, /\[i2\] \/orders\/new/);
        assert.match(R.verdictText({ tag: "П1" }, { verdict: "accepted", items: [] }), /ПРИНЯТО \(П1\)/);
        assert.match(R.summaryText([{ tag: "П1", title: "заказы" }], [{ tag: "П2", comment: "" }]), /Принято: П1 заказы[\s\S]*П2 — см\. пункты/);
    });
    test("строки «ПОСЛЕ ВЫКАТА»: что :: задача; «делать нечего» без команды — не напоминание", () => {
        const r = R.reminderLines("Готово.\nПОСЛЕ ВЫКАТА: засеять демо-данные :: seed-stand\n> ПОСЛЕ ВЫКАТА СТЕНДА: проверить письма\nПОСЛЕ ВЫКАТА: ничего не нужно\nПОСЛЕ ВЫКАТА: ok");
        assert.deepEqual(r, [{ what: "засеять демо-данные", cmd: "seed-stand" }, { what: "проверить письма", cmd: "" }]);
    });
    test("строка «ПОСЛЕ ВЫКАТА И НА ПРОДЕ» — пометка прода; третье поле «проверка:» — проба", () => {
        assert.deepEqual(R.reminderLines("ПОСЛЕ ВЫКАТА И НА ПРОДЕ: пересев вики :: `cd x && y` :: проверка: test -f /tmp/a"), [
            { what: "пересев вики", cmd: "cd x && y", prod: true, check: "test -f /tmp/a" },
        ]);
        assert.deepEqual(R.reminderLines("ПОСЛЕ ВЫКАТА ПРОДА: x y z :: q")[0], undefined, "«после выката прода» без стенда — не эта строка");
    });
    test("с кнопки — только задача проекта без ввода", () => {
        const re = R.remCmdRe({ seed: { id: "seed", input: null }, "api-test": { id: "api-test", input: { label: "x" } } });
        assert.ok(re.test("seed"));
        assert.equal(re.test("api-test"), false);
        assert.equal(re.test("seed; rm -rf /"), false);
        assert.equal(R.remCmdRe({}).test(""), false);
    });
});

function items2() {
    return R.parseChecklist(CHK).items.map((x) => ({ ...x, state: x.id === "i2" ? "bad" : "ok" }));
}

test("«на стенде» вагона — по его вливу, а не по последнему вливу дерева (уже выкаченные не лгут «не на стенде»)", () => {
    // Дефект 06.12.2026: станция «На стенде» ставится по последнему вливу дерева; новый вагон гасил её всем,
    // и WV-1238/1239… показывались «не на стенде», хотя были на стенде с прошлого выката.
    const wagon = { train: true, wave: "WV-1238", standWaves: ["WV-1237", "WV-1238"], stages: [{ id: "stand", done: false }] };
    assert.equal(R.accWaveOnStand(wagon), true, "влив вагона был до выката — на стенде");
    const row = { ...wagon, train: false, wagonOf: "tr-x" };
    assert.equal(R.accWaveOnStand(row), true);
    assert.equal(R.accWaveOnStand({ ...row, wave: "WV-1295", stages: [{ id: "stand", done: true }] }), false);
    assert.equal(R.accWaveOnStand({ ...wagon, wave: "WV-1295" }), false, "новый вагон после выката — не на стенде");
    assert.equal(R.accWaveOnStand({ train: false, stages: [{ id: "stand", done: true }] }), true, "слот — по станции");
    assert.equal(R.accWaveOnStand({ train: false, stages: [{ id: "stand", done: false }] }), false);
});

test("правила подтягивания staging живут в sync-rules.mjs, а не в модуле приёмки (ядро не зависит от приёмки)", () => {
    for (const k of ["conflictNext", "dirtyBlockers", "inEpic", "isSyncAsk", "parseSync", "syncConflictText", "syncDirtyText"])
        assert.equal(R[k], undefined, k);
});

test("худший итог пункта из нескольких проектов: пропуск (не проверено) не прячется за зелёным со второй попытки", () => {
    const e = { items: [{ id: "i1", how: "auto", state: "todo" }, { id: "i2", how: "auto", state: "todo" }] };
    const res = [
        { id: "i1", st: "flaky", title: "стол [i1]" },
        { id: "i1", st: "skip", title: "телефон [i1]" },
        { id: "i2", st: "skip", title: "стол [i2]" },
        { id: "i2", st: "bad", title: "телефон [i2]" },
    ];
    R.applyResults(e, res, { job: "j1" });
    assert.equal(e.items[0].auto.st, "skip", "skip хуже flaky");
    assert.equal(e.items[1].auto.st, "bad", "красный хуже пропуска");
});

describe("приёмка после выката: готовность стенда и предел запросов (ночь 27.11: 502 входа персон, 429 загрузок)", () => {
    test("готовность: 5xx и обрыв — не готов, прочее — готов", () => {
        for (const s of [502, 503, 504, 500, 0, undefined])
            assert.equal(R.standReady(s), false, String(s));
        for (const s of [200, 301, 401, 404])
            assert.equal(R.standReady(s), true, String(s));
    });
    test("пункты на 429: ошибка после строки пункта помечает его; зелёные и чужие ошибки — нет", () => {
        const out = [
            "  ✘  1 [chromium] › wv-1201.spec.ts:10 › WV-1201 [i12] загрузка файла",
            "    Error: expected 200, got 429 RATE_LIMITED",
            "  ✘  2 [chromium] › wv-1201.spec.ts:20 › WV-1201 [i13] вторая загрузка",
            "    Error: expect(received).toBe(expected)",
            "  ✓  3 [chromium] › wv-1201.spec.ts:30 › WV-1201 [i14] список",
        ].join("\n");
        const results = R.parseAcceptOutput(out, ["WV-1201"]);
        assert.deepEqual(R.rateLimitedItems(out, results, undefined, ["WV-1201"]), [{ wave: "WV-1201", id: "i12" }]);
    });
});

describe("напоминания «после выката» с командой не вида «задача проекта»", () => {
    const ex = { ssh: "stand", dir: "/srv/demo", env: "set -a; . ./.env; set +a;", deny: ["nginx", "\\bsudo\\b"] };
    test("medusa exec — на стенде; nginx-apply и sudo — только показать; без release.stand.exec — не запускается", () => {
        assert.equal(R.remRawMode("cd apps/backend && npx medusa exec ./src/scripts/rollup.ts", ex).mode, "stand");
        assert.equal(R.remRawMode("bash deploy/nginx-apply.sh", ex).mode, "deny");
        assert.equal(R.remRawMode("sudo rm -rf /tmp/x", ex).mode, "deny");
        assert.equal(R.remRawMode("echo a\nrm -rf /", ex).mode, "deny");
        assert.equal(R.remRawMode("npx medusa exec x", null).mode, "");
    });
    test("ssh: в папке стенда, с префиксом окружения, одной строкой bash -lc", () => {
        const [file, args] = R.standExecArgs("cd apps/backend && npx medusa exec ./x.ts", ex);
        assert.equal(file, "ssh");
        assert.deepEqual(args.slice(-2), ["stand", "bash -lc 'cd '\\''/srv/demo'\\'' && set -a; . ./.env; set +a; cd apps/backend && npx medusa exec ./x.ts'"]);
    });
});

describe("напоминания: одна команда — одна карточка, закрытие по событиям, шаги прода", () => {
    const ex = { ssh: "stand", dir: "/var/www/stand", env: ". scripts/node-bin.sh && export PATH=\"$(nb):$PATH\" APP_ENV=staging &&" };
    const seed = "cd apps/backend && TS_NODE_TRANSPILE_ONLY=true WIKI_SEED_APPLY=1 npx medusa exec ./src/scripts/seed-wiki-articles.ts";
    test("ключ команды: пробелы, обратные кавычки и порядок переменных окружения не в счёт; значения — в счёт", () => {
        const k = R.remCmdKey(seed);
        assert.equal(R.remCmdKey("  cd apps/backend &&WIKI_SEED_APPLY=1   TS_NODE_TRANSPILE_ONLY=true npx medusa exec ./src/scripts/seed-wiki-articles.ts "), k);
        assert.equal(R.remCmdKey("`" + seed + "`"), k);
        assert.notEqual(R.remCmdKey("cd apps/backend && WV0413_BACKFILL_DAYS=120 npx medusa exec ./a.ts"), R.remCmdKey("cd apps/backend && npx medusa exec ./a.ts"));
        assert.notEqual(R.remCmdKey("echo 'a  b'"), R.remCmdKey("echo 'a b'"), "в кавычках пробелы значимы");
        assert.equal(R.remCmdKey(""), "");
    });
    test("та же команда, выполненная через ssh целиком (cd в папку стенда и префикс окружения стенда), — та же", () => {
        const full = "cd /var/www/stand/ && . scripts/node-bin.sh && export PATH=\"$(nb):$PATH\" APP_ENV=staging && " + seed;
        assert.equal(R.remCmdKey(full, ex), R.remCmdKey(seed, ex));
        assert.equal(R.remCmdKey("cd /var/www/stand && " + seed, ex), R.remCmdKey(seed, ex));
        assert.notEqual(R.remCmdKey("cd /other && " + seed, ex), R.remCmdKey(seed, ex));
    });
    test("шаг нужен и на проде: явное поле главнее текста; по тексту — «на проде», «и проде», «выката прода»", () => {
        for (const t of ["тот же шаг на проде", "nginx-apply на стенде и проде", "после выката прода повторить", "на /store/ прода и стенда"])
            assert.equal(R.remWantsProd(t), true, t);
        for (const t of ["догнать свёртку кликов стенда", "продукт и продажи", "проверить продление"])
            assert.equal(R.remWantsProd(t), false, t);
        assert.equal(R.remWantsProd("на проде тоже", false), false);
        assert.equal(R.remWantsProd("только стенд", true), true);
        assert.equal(R.remWantsProd("на сервере Б", undefined, "сервере\\s+Б"), true, "регулярка из конфига");
    });
    test("слияние: в ждущую карточку стенда — источник, пометка прода и проба; закрытую и карточку прода не трогает", () => {
        const list = [{ id: "a", text: "x", cmd: "", cmdRaw: seed, from: "wv1", status: "wait" }];
        const m = R.remMerge(list, { cmdRaw: seed.replace(" && ", " &&  "), from: "orch", prod: true, check: "test -f a" });
        assert.equal(m, list[0]);
        assert.deepEqual([R.remSources(m), m.prod, m.check], [["wv1", "orch"], true, "test -f a"]);
        R.remMerge(list, { cmdRaw: seed, from: "orch" });
        assert.deepEqual(R.remSources(m), ["wv1", "orch"], "источник не повторяется");
        assert.equal(R.remMerge([{ ...list[0], status: "done" }], { cmdRaw: seed }), null);
        assert.equal(R.remMerge([{ ...list[0], stage: "prod" }], { cmdRaw: seed }), null, "на стенде шаг снова нужен — новая карточка");
        assert.equal(R.remMerge(list, { cmdRaw: "" }), null);
    });
    test("ran: стенд закрывает карточки стенда, шаг прода переезжает; прод закрывает шаги прода; без прода у проекта — закрыт сразу", () => {
        const L = () => [
            { id: "s", cmdRaw: seed, status: "wait" },
            { id: "p", cmdRaw: seed, status: "wait", prod: true },
            { id: "o", cmdRaw: "npx other", status: "wait" },
            { id: "d", cmdRaw: seed, status: "done" },
        ];
        let list = L();
        assert.deepEqual(R.remApplyRan(list, { cmd: seed, where: "stand", by: "b", at: 5 }), [{ id: "s", result: "done" }, { id: "p", result: "moved" }]);
        assert.deepEqual([list[1].stage, list[1].standDoneAt, list[1].status], ["prod", 5, "wait"]);
        assert.deepEqual(R.remApplyRan(list, { cmd: seed, where: "prod", by: "b" }), [{ id: "p", result: "done" }]);
        list = L();
        assert.deepEqual(R.remApplyRan(list, { cmd: seed, where: "prod" }), [{ id: "p", result: "prod-noted" }], "прод раньше стенда — запомнить");
        assert.deepEqual(R.remApplyRan(list, { cmd: seed, where: "stand" }).map((x) => x.result), ["done", "done"]);
        list = L();
        assert.deepEqual(R.remApplyRan(list, { cmd: seed, where: "stand", prodOn: false }).map((x) => x.result), ["done", "done"]);
        assert.deepEqual(R.remApplyRan(list, { cmd: "" }), []);
    });
    test("повтор строки: команда закрыта после последнего выката — не заводить снова; закрыта до выката — новая карточка", () => {
        const list = [{ id: "a", cmdRaw: seed, status: "done", doneAt: 50 }, { id: "b", cmdRaw: "npx x", status: "dismissed", dismissedAt: 50 }, { id: "c", cmdRaw: "npx old", status: "dismissed" }];
        assert.equal(R.remRepeatOf(list, seed.replace(" &&", "  &&"), 40).id, "a");
        assert.equal(R.remRepeatOf(list, "npx x", 40).id, "b");
        assert.equal(R.remRepeatOf(list, seed, 60), null, "после закрытия был выкат");
        assert.equal(R.remRepeatOf(list, "npx old", 0), null, "убрана без времени (старый код) — не в счёт");
        assert.equal(R.remRepeatOf(list, "", 0), null);
    });
});

describe("счётчики приёмки (acceptanceCounts)", () => {
    test("волны приняты/не приняты/ждут и ручные пункты отдельно от авто", () => {
        const waves = [{ key: "a" }, { key: "b" }, { key: "c" }];
        const acc = {
            a: { verdict: "accepted", items: [{ how: "auto", state: "todo" }, { how: "manual", state: "ok" }] },
            b: { verdict: "rejected", items: [{ how: "manual", state: "bad" }, { how: "manual", state: "todo" }] },
            c: { items: [{ how: "auto", state: "ok" }] },
        };
        assert.deepEqual(R.acceptanceCounts(waves, (t) => acc[t.key]), {
            wavesTotal: 3, wavesAccepted: 1, wavesRejected: 1, wavesWaiting: 1,
            manualTotal: 3, manualDone: 2, manualOk: 1, manualBad: 1,
        });
    });
});

describe("автоприёмка после выката (autoAcceptKeys)", () => {
    const wave = (o = {}) => ({ key: "tr-x", onStand: true, verdict: null, items: [{ id: "i1" }], specs: ["wv-1.accept.spec.ts"], autoRun: null, ...o });
    test("берёт волну на стенде, у которой есть чек-лист и спека, вердикта нет", () => {
        assert.deepEqual(R.autoAcceptKeys([wave()], { standAt: 100 }), ["tr-x"]);
    });
    test("не берёт: не на стенде, без чек-листа, без спеки, с вердиктом, уже прогнанную на этом выкате", () => {
        assert.deepEqual(R.autoAcceptKeys([
            wave({ key: "a", onStand: false }),
            wave({ key: "b", items: [] }),
            wave({ key: "c", specs: [] }),
            wave({ key: "d", verdict: "accepted" }),
            wave({ key: "e", autoRun: { at: 100 } }),
        ], { standAt: 100 }), []);
    });
    test("новый выкат — прогон заново; старый — нет", () => {
        const w = wave({ autoRun: { at: 100 } });
        assert.deepEqual(R.autoAcceptKeys([w], { standAt: 101 }), ["tr-x"]);
        assert.deepEqual(R.autoAcceptKeys([w], { standAt: 99 }), []);
    });
    test("тот же merge-sha после красного — авто-повтор не ставим, кроме первого красного окружения", () => {
        const same = (o = {}) => wave({ mergeSha: "abc123", autoRun: { at: 100, sha: "abc123" }, redStreak: 1, ...o });
        assert.deepEqual(R.autoAcceptKeys([same()], { standAt: 101 }), [], "спеку/продукт/данные на том же коде не повторяем");
        assert.deepEqual(R.autoAcceptKeys([same({ triage: { total: 1, by: { env: 1 } } })], { standAt: 101 }), ["tr-x"], "первый красный окружения — один повтор");
        assert.deepEqual(R.autoAcceptKeys([same({ redStreak: 2, triage: { total: 1, by: { env: 1 } } })], { standAt: 101 }), [], "второй красный — стоп");
        assert.deepEqual(R.autoAcceptKeys([same({ triage: { total: 2, by: { env: 1, spec: 1 } } })], { standAt: 101 }), [], "смешанный класс — не окружение");
        assert.deepEqual(R.autoAcceptKeys([same({ mergeSha: "def456" })], { standAt: 101 }), ["tr-x"], "новый код — новый прогон");
        const freshEnv = same({ autoRun: { at: 102, sha: "abc123" }, triage: { total: 1, by: { env: 1 } } });
        assert.deepEqual(R.autoAcceptKeys([freshEnv], { standAt: 101 }), ["tr-x"], "первый красный окружения повторяем и после выката");
        const freshSpec = same({ autoRun: { at: 102, sha: "abc123" }, triage: { total: 1, by: { spec: 1 } } });
        assert.deepEqual(R.autoAcceptKeys([freshSpec], { standAt: 101 }), [], "спеку на том же коде после выката не крутим");
    });
    test("applyResults запоминает merge-sha прогона: по нему авто-повтор отличает тот же код", () => {
        const e = { key: "tr-x", items: [{ id: "i1", how: "auto" }] };
        R.applyResults(e, [{ id: "i1", st: "bad", title: "[i1] x" }], { job: "j3", at: 3, sha: "abc123" });
        assert.deepEqual(e.autoRun, { job: "j3", at: 3, sha: "abc123" });
    });
});

test("приёмка и перевыкат: старый sha стенда отбрасывает результаты", () => {
    const job = { standSha: "aaa", startedAt: 1000 };
    assert.equal(R.standChangedDuring(job, { sha: "aaa", endedAt: 2000 }), false);
    assert.equal(R.standChangedDuring(job, { sha: "bbb", endedAt: 2000 }), true, "выкат после старта — результаты старые");
    assert.equal(R.standChangedDuring(job, { sha: "bbb", endedAt: 500 }), false, "выкат был до старта — не считается");
    assert.equal(R.standChangedDuring({}, { sha: "bbb", endedAt: 2000 }), false, "sha не записан — не блокируем");
});

test("подробности Playwright привязаны к своему пункту, содержимое ответа не сохраняется", () => {
    const text = ["✘ 1 [i1] форма", "✘ 2 [i2] список", "1) [desktop] › [i1] форма", "Error: Test timeout of 60000ms exceeded.",
        "2) [desktop] › [i2] список","Error: ECONNRESET персональные данные"].join("\n");
    const rows = R.parseAcceptOutput(text,["WV-0001"]);
    assert.deepEqual(rows.map(x=>x.err),["Test timeout","ECONNRESET"]);
});

test("из ответа сохраняется только HTTP-статус, посторонние числа отбрасываются", () => {
    const text = ["✘ 1 [i1] запись", "✘ 2 [i2] ответ", "1) [i1] запись", "Received: 1234567", "2) [i2] ответ", "Expected: 200", "Received: 400"];
    assert.deepEqual(R.parseAcceptOutput(text.join("\n"), ["WV-0001"]).map(r => r.err), [undefined, "Received: 400"]);
});

test("волна с приёмочной спекой требует результат, даже если изменены только тесты", () => {
    const e = {verdict:"accepted",autoClosed:R.AUTO_CLOSE_TEXT,sentAt:1,items:[]};
    assert.equal(R.reopenAcceptanceWithSpec(e,true),true);
    assert.deepEqual(e,{items:[]});
    assert.equal(R.accAutoCloseDue(e,["sha"],()=>[],true),false);
    assert.equal(R.accAutoCloseDue(e,["sha"],()=>[],false),true);
    assert.equal(R.accAutoCloseDue({items:[{id:"i1"}]},["sha"],()=>[]),false);
    assert.equal(R.reopenAcceptanceWithSpec({verdict:"accepted"},true),false);
});
