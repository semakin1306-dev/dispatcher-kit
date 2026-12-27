// relay-context.test.mjs — агенту при передаче приходит только намеренное: подпись происхождения по правде, блок доклада
// и справка диспетчерской. Ни рассуждений из ответа, ни обрывков посреди строки без пометки «…».
//   node --test scripts/dev/dashboard/relay-context.test.mjs
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dk-relay-ctx-"));
process.env.DASH_DATA = path.join(TMP, "data");
process.env.DASH_DRY = "1";
process.env.DISPATCHER_WT = path.join(TMP, "wt");
process.env.DASH_EPIC_FILE = path.join(TMP, "epics.json");
const ORCH = "orchestrator@e1", A = "wv9201-a", B = "wv9202-b", C = "wv9203-c";
fs.mkdirSync(process.env.DASH_DATA, { recursive: true });
// папка дерева «есть», когда в ней есть .git (git.mjs exists)
for (const d of [path.join(TMP, "orch"), path.join(TMP, "wt", A), path.join(TMP, "wt", B)])
    fs.mkdirSync(path.join(d, ".git"), { recursive: true });
fs.writeFileSync(process.env.DASH_EPIC_FILE, JSON.stringify({
    active: "e1",
    epics: [{
        id: "e1", title: "т", status: "open", orch: { path: path.join(TMP, "orch"), branch: "orch/e1" },
        slots: [
            { slot: A, tag: "П1", branch: "dev/wv-9201-a", title: "а" },
            { slot: B, tag: "П2", branch: "dev/wv-9202-b", title: "б" },
            // папки нет — передача ждёт подготовку
            { slot: C, tag: "П3", branch: "dev/wv-9203-c", title: "в" },
        ],
    }],
}));
await import("./wiring.mjs");
const { applyEpics, treeByKey } = await import("./trees.mjs");
const { inboxCards, loadInbox } = await import("./inbox.mjs");
const { S } = await import("./state.mjs");
const R = await import("./relay.mjs");
const AG = await import("./agents.mjs");
const { loadJobs } = await import("./jobs.mjs");
const { short } = await import("./config.mjs");
const { prompt } = await import("../prompts.mjs");
const P = await import("./prompt.mjs");
after(async () => {
    await (await import("./store.mjs")).settled();
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const FENCE = "`".repeat(3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Поддельный живой агент: сообщения ему видны в ленте записями t:"user". */
function fake(key) {
    const a = { key, items: [], rev: 0, busy: false, dead: false, pinging: false, pending: new Map(), ready: true, rt: { send() { } } };
    AG.agents.set(key, a);
    return a;
}
const got = (a) => a.items.filter((x) => x.t === "user").map((x) => x.text);
const notes = (a) => a.items.filter((x) => x.t === "status").map((x) => x.text).join("\n");

let sends = [], real = null;
beforeEach(() => {
    applyEpics();
    loadInbox();
    loadJobs([]);
    R.loadRelaySent();
    S.inbox.length = 0;
    S.relaySent = [];
    S.orchHeld = {};
    // Справка о слоте собирается по снимку: без снимка она пустая, и сообщение видно целиком без git.
    S.snap = null;
    S.rebuilding = Promise.resolve();
    AG.agents.clear();
    real = real || { ...R._orchSteps };
    sends = [];
    Object.assign(R._orchSteps, real, { send: (key, text, about) => sends.push({ key, text, about }) });
});

// Ответ агента слота как он бывает: рассуждения, пересказ инструментов, блок доклада и решение.
const THINK = "Сначала посмотрю логи. Запустил grep по src, нашёл три места — РАССУЖДЕНИЕ-НЕ-ДЛЯ-ОРКЕСТРАТОРА. ".repeat(80);
const BLOCK = "WV-9201 (слот П1): ЖДУ.\nСделано: правка разбора.\nПродолжу, когда придёт итог прогона.";
const answer = (block = BLOCK, decision = "ДАЛЬШЕ: ОРКЕСТРАТОРУ") => THINK + "\n\n" + (block ? FENCE + "text\n" + block + "\n" + FENCE + "\n" : "") + decision;

// ── 1. передача без блока ──

test("решение «ДАЛЬШЕ: ОРКЕСТРАТОРУ» без блока ```text: оркестратору ничего, слоту — просьба оформить блоком", async () => {
    const slot = fake(A), orch = fake(ORCH);
    await R.applyDecision(slot, answer(""));
    assert.deepEqual(got(orch), [], "сырой ответ не ушёл оркестратору");
    assert.equal(inboxCards().filter((x) => x.kind === "relay").length, 0, "карточки с сырым ответом нет");
    const mine = sends.filter((x) => x.key === A);
    assert.equal(mine.length, 1, "слоту одно сообщение диспетчерской");
    assert.equal(mine[0].text, prompt("relay-no-block", { to: treeByKey(ORCH).tag }));
    assert.match(notes(slot), /не передан/);
    await R.applyDecision(slot, answer(""));
    assert.equal(sends.filter((x) => x.key === A).length, 1, "повтор той же ошибки подряд не порождает вторую просьбу (без пинг-понга)");
});

test("блок отсеян relayDecision («ЖДУ» без просьб), но слот явно решил «ОРКЕСТРАТОРУ»: уходит ровно блок, без рассуждений", async () => {
    const slot = fake(A), orch = fake(ORCH);
    await R.applyDecision(slot, answer());
    const m = got(orch);
    assert.equal(m.length, 1);
    assert.equal(m[0], R.relayMessage({ via: "agent", from: treeByKey(A), to: treeByKey(ORCH), body: BLOCK }));
    assert.doesNotMatch(m[0], /РАССУЖДЕНИЕ/);
});

test("блок уже передан: повтор решения не шлёт вместо него весь ответ", async () => {
    const slot = fake(A), orch = fake(ORCH);
    await R.applyDecision(slot, answer());
    orch.busy = false;
    await R.applyDecision(slot, answer());
    assert.equal(got(orch).length, 1, "второго сообщения нет");
    assert.match(notes(slot), /уже передан/);
});

test("решение «ДАЛЬШЕ: СЛОТУ П2»: соседу — заголовок, блок и ничего больше", async () => {
    const slot = fake(A), peer = fake(B);
    await R.applyDecision(slot, answer(BLOCK, "ДАЛЬШЕ: СЛОТУ П2"));
    assert.deepEqual(got(peer), [R.relayMessage({ via: "agent", from: treeByKey(A), to: treeByKey(B), body: BLOCK })]);
});

// ── 2. подпись происхождения ──

test("состав сообщения передачи: заголовок происхождения + блок + справка, и ничего больше", () => {
    const from = treeByKey(A), to = treeByKey(ORCH), facts = "── Справка диспетчерской о слоте ──\nфакт";
    for (const via of Object.keys(R.RELAY_VIA)) {
        const head = R.relayHead(via, { from, to });
        assert.equal(R.relayMessage({ via, from, to, body: BLOCK, facts }), head + "\n\n" + BLOCK + "\n\n" + facts);
        assert.equal(R.relayMessage({ via, from, to, body: BLOCK }), head + "\n\n" + BLOCK, "без справки — без хвоста");
        assert.ok(head.includes(R.RELAY_VIA[via]), via);
    }
    assert.throws(() => R.relayHead("кнопка", { from, to }), /происхождени/);
});

test("подпись по факту: кнопка — «кнопкой владельца», без признака — автоматика диспетчерской, а не кнопка", async () => {
    const orch = fake(ORCH), slot = fake(A);
    assert.equal((await R.doRelay(A, ORCH, BLOCK, false, false, "owner")).code, 200);
    assert.ok(got(orch)[0].startsWith(R.relayHead("owner", { from: treeByKey(A), to: treeByKey(ORCH) }) + "\n\n"));
    orch.busy = false;
    assert.equal((await R.doRelay(A, ORCH, BLOCK + "\nещё строка")).code, 200);
    assert.doesNotMatch(got(orch)[1], /кнопк/);
    assert.ok(got(orch)[1].startsWith(R.relayHead("auto", { from: treeByKey(A), to: treeByKey(ORCH) })));
    assert.equal((await R.doRelay(ORCH, A, "Сделай вот это и доложи.")).code, 200);
    assert.equal(got(slot)[0], R.relayMessage({ via: "auto", from: treeByKey(ORCH), to: treeByKey(A), body: "Сделай вот это и доложи." }));
    assert.doesNotMatch(got(slot)[0], /кнопк/);
});

test("начало сообщения узнаётся правилом orchWake при любом происхождении", async () => {
    const { orchWake } = await import("./loops.mjs");
    for (const via of Object.keys(R.RELAY_VIA))
        assert.equal(orchWake(R.relayMessage({ via, from: treeByKey(A), to: treeByKey(ORCH), body: BLOCK })).kind, "relay", via);
});

test("очередь: решение слота, отложенное занятым адресатом, уходит с подписью «по решению», а не кнопкой", async () => {
    const peer = fake(B);
    fake(A);
    peer.busy = true;
    const r = await R.doRelay(A, B, BLOCK, false, false, "agent");
    assert.equal(r.code, 202);
    const card = inboxCards().find((x) => x.kind === "relay" && x.to === B);
    assert.equal(card.via, "agent", "происхождение записано в карточку очереди");
    peer.busy = false;
    R.drainQueued(B);
    for (let i = 0; i < 50 && !got(peer).length; i++)
        await sleep(20);
    assert.deepEqual(got(peer), [R.relayMessage({ via: "agent", from: treeByKey(A), to: treeByKey(B), body: BLOCK })]);
});

test("пачка оркестратору: у каждого доклада своя подпись", async () => {
    const orch = fake(ORCH);
    const c1 = { id: "c1", kind: "relay", tree: A, to: ORCH, toTag: "ОРК", text: BLOCK, at: 1, queued: 1, via: "owner" };
    const c2 = { id: "c2", kind: "relay", tree: B, to: ORCH, toTag: "ОРК", text: "WV-9202 (слот П2): ГОТОВО.\nСделано всё.", at: 2, queued: 2, via: "agent" };
    S.inbox.push(c1, c2);
    await R.deliverOrchBatch(ORCH, [c1, c2]);
    const m = got(orch)[0];
    assert.match(m, /^Доклады слотов пачкой \(2\)/);
    assert.ok(m.includes(R.relayMessage({ via: "owner", from: treeByKey(A), to: treeByKey(ORCH), body: c1.text })));
    assert.ok(m.includes(R.relayMessage({ via: "agent", from: treeByKey(B), to: treeByKey(ORCH), body: c2.text })));
});

test("ожидание подготовки слота хранит происхождение в карточке", async () => {
    fake(ORCH);
    const r = await R.doRelay(ORCH, C, "Старт волны: план в папке эпика.", false, false, "owner");
    assert.equal(r.code, 202);
    assert.equal(inboxCards().find((x) => x.to === C).via, "owner");
});

// ── ревью: ответ автора ревьюеру — его доклад, а не весь ход ──

test("второй круг ревью: ревьюеру уходит блок доклада автора, а не хвост всего его хода", async () => {
    const { reviewContext } = await import("./review.mjs");
    const slot = fake(A);
    loadJobs([{ id: "j9", tree: A, task: "review", status: "fail", review: { verdict: "ВОПРОСЫ", text: "1. Нет теста на пустой ввод." } }]);
    slot.items.push({ t: "user", text: "── Ревью: замечания независимого ревьюера ──\n1. Нет теста на пустой ввод." },
        { t: "assistant", text: answer("WV-9201 (слот П1): ГОТОВО.\nПо ревью: 1 — согласен, тест на пустой ввод добавлен.", "ДАЛЬШЕ: ПЕРЕПРОГОН") });
    const { prev } = reviewContext(treeByKey(A));
    assert.match(prev, /тест на пустой ввод добавлен/);
    assert.doesNotMatch(prev, /РАССУЖДЕНИЕ/, "рассуждений автора ревьюер не получает");
    assert.deepEqual(bareCuts(prev), []);
});

// ── 3. вводная новой сессии оркестратора ──

test("вводная новой сессии: факты диспетчерской без обрывков старых ответов; вопрос и неотвеченное слово владельца — целиком", async () => {
    const { setMergeWait, dropMergeWait } = await import("./merge-wait.mjs");
    const orch = fake(ORCH);
    const SAID = "Решил: П2 переделывает разбор — СТАРЫЙ-ОТВЕТ. ".repeat(60), Q = "Брать период из имени файла? " + "уточнение ".repeat(200).trim();
    const LATE = "НОВОЕ-СЛОВО " + "подробность ".repeat(300).trim();
    orch.items.push({ t: "user", owner: true, text: "старое слово владельца, уже отвеченное" }, { t: "assistant", text: SAID }, { t: "user", owner: true, text: LATE });
    S.inbox.push({ id: "q1", kind: "ownerq", tree: B, text: Q, at: 1 });
    S.snap = { trees: [
        { key: A, tag: "П1", branch: "dev/wv-9201-a", exists: true, ahead: 0, verdict: { merged: true } },
        { key: B, tag: "П2", branch: "dev/wv-9202-b", exists: true, ahead: 2, verdict: { build: "ok", tests: "fail", guards: "green" } },
    ] };
    setMergeWait(B, { orch: ORCH, tag: "П2", at: 1, until: Date.now() + 3600e3, state: "wait", need: ["regress"], why: "" });
    try {
        const text = P.orchPrimer({ ep: "e1", orchDir: "/o", prevId: "p", ctx: 1, ...R.orchPrimerFacts(ORCH, orch) });
        assert.doesNotMatch(text, /СТАРЫЙ-ОТВЕТ/, "ответов прошлой сессии нет");
        assert.doesNotMatch(text, /уже отвеченное/, "отвеченное слово владельца не повторяется");
        assert.ok(text.includes(Q), "открытый вопрос владельцу — целиком");
        assert.ok(text.includes(LATE), "неотвеченное слово владельца — целиком");
        assert.match(text, /П1 wv9201-a[^\n]*влита в staging/);
        assert.match(text, /П2 wv9202-b[^\n]*впереди staging 2[^\n]*тесты волны — КРАСНЫЕ/);
        assert.match(text, /П3 wv9203-c[^\n]*папки слота нет/);
        assert.match(text, /ВЛИТЬ П2[^\n]*регресс/);
        const { orchWake } = await import("./loops.mjs");
        assert.equal(orchWake(text).kind, "rotate", "начало вводной узнаётся правилом orchWake");
    }
    finally {
        dropMergeWait(B, { word: true });
    }
});

// ── сторож: усечение посреди строки — только с пометкой «…» ──

// Исходный текст — строки «§NNNN … ¶». Обрезанная посреди строки без пометки видна по куску без одного из краёв.
const SRC = (n, w = 14) => Array.from({ length: n }, (_, i) => "§" + String(i).padStart(4, "0") + " " + "слово ".repeat(w) + "¶").join("\n");

/** Строки сообщения, где исходная строка обрезана посреди, а пометки «…» на месте обреза нет. */
function bareCuts(msg) {
    const ls = String(msg).split("\n"), bad = [];
    for (let i = 0; i < ls.length; i++) {
        const l = ls[i];
        if (!/[§¶]/.test(l))
            continue;
        const parts = l.split("§");
        // хвост чужой строки в начале (обрез с начала): ¶ до первого § без «…» перед ним
        if (parts[0].includes("¶") && !parts[0].includes("…"))
            bad.push(i + 1 + ": начало обрезано без «…»: " + l.slice(0, 50));
        for (let k = 1; k < parts.length; k++) {
            if (parts[k].includes("¶"))
                continue;
            const lastSeg = k === parts.length - 1, marked = lastSeg && (parts[k].includes("…") || /^\s*…/.test(ls[i + 1] || ""));
            if (!marked)
                bad.push(i + 1 + ": конец обрезан без «…»: §" + parts[k].slice(-50));
        }
    }
    return bad;
}

test("сторож обреза ловит обрез с начала и с конца без пометки и пропускает помеченный", () => {
    const s = SRC(60);
    assert.deepEqual(bareCuts(s), []);
    assert.ok(bareCuts(s.slice(0, 777)).length, "обрез конца без пометки");
    assert.ok(bareCuts(s.slice(-777)).length, "обрез начала без пометки");
    assert.deepEqual(bareCuts(short(s, 777)), [], "short() ставит пометку");
});

test("сборка сообщений агентам не режет строку посреди без «…»", async () => {
    const long = SRC(400);
    const from = treeByKey(A), to = treeByKey(ORCH);
    const cases = {
        "передача (все происхождения)": Object.keys(R.RELAY_VIA).map((via) => R.relayMessage({ via, from, to, body: long, facts: long })).join("\n"),
        "передача соседу": R.relayMessage({ via: "agent", from, to: treeByKey(B), body: long }),
        "доклад без блока": prompt("relay-no-block", { to: "ОРК" }),
        "выжимка лога": R.failureExcerpt("Error: упало\n" + long),
        "выжимка лога в справку": R.failureExcerpt("Error: упало\n" + long, 1800),
        "вводная новой сессии": P.orchPrimer({ ep: "e1", orchDir: "/o", prevId: "x", ctx: 1, slots: [long], questions: [{ who: "П1", text: long }], waits: [long], owner: [long] }),
        "красное для ожидания влива": Object.values(R.mergeRedOf(A, { fp: "f", verdict: { regress: "fail" }, stages: [{ id: "regress", hint: long }] })).join("\n"),
    };
    // копилка «Попутно»: длинное сведение и выдача следующим сообщением
    AG.holdForOrch(ORCH, "[Диспетчерская] Ворота не пустили прогон " + long, { kind: "gate", tree: A, what: "lint|" });
    cases["копилка «Попутно»"] = AG.withPrimer({ key: ORCH, primer: "" }, "Ответ слота П1 (x), передан диспетчерской автоматически:\n\nтекст");
    for (const [name, msg] of Object.entries(cases))
        assert.deepEqual(bareCuts(msg), [], name);
});

test("автопоезд не создаёт заново карточку штатного итога по строке адресации", async () => {
    const { settings } = await import("./config.mjs");
    const slot = fake(A), orch = fake(ORCH), prev = settings.autoTrain;
    settings.autoTrain = true;
    try {
        for (const body of [BLOCK, "Статус: ГОТОВО. Станции завершены, блокеров нет.", "Статус: ВОПРОС\nВопросы владельцу: оставляем старый тариф?"])
            await R.applyDecision(slot, answer(body));
        assert.equal(got(orch).length, 0);
        assert.equal(sends.length, 0);
        assert.equal(inboxCards().length, 0);
        await R.applyDecision(slot, answer("Статус: ВОПРОС\nКоординация: кто правит тип?"));
        assert.equal(got(orch).length, 1);
    } finally { settings.autoTrain = prev; }
});

test("вопросы владельцу и оркестратору в одном докладе сохраняют оба маршрута", () => {
    const owner = "Статус: ВОПРОС\nВопросы владельцу: оставить тариф?";
    assert.ok(R.onlyOwnerRequest(owner));
    assert.ok(!R.onlyOwnerRequest(owner + "\nКоординация: тип затрагивает Т2"));
    assert.ok(!R.onlyOwnerRequest("Разведка: СТОП\n" + owner));
    assert.equal(R.inboxStale({kind:"relay", tree:A, to:ORCH, text:"Статус: ЖДУ\nКто меняет тип?"}), "");
});

test("короткий вопрос в блоке text доходит без дополнительного запроса на оформление", async () => {
    const slot = fake(A), orch = fake(ORCH);
    await R.applyDecision(slot, answer("Статус: ВОПРОС. Кто правит тип?"));
    assert.equal(got(orch).length, 1);
    assert.equal(sends.length, 0);
});

test("ошибка открытия сессии сохраняет первый вопрос до готовности адресата", async () => {
    fake(A);
    const orch = fake(ORCH), body = "Статус: ВОПРОС. Кто меняет общий файл?";
    orch.rt.sessionReady = async () => { throw Error("не открылось"); };
    const r = await R.doRelay(A, ORCH, body, false, false, "agent");
    assert.equal(r.code, 202);
    const cards = inboxCards().slice();
    assert.equal(cards.length, 1);
    await R.deliverOrchBatch(ORCH, cards);
    assert.ok(cards[0].retryOpen);
    const slot = AG.agents.get(A);
    slot.items.push({id:"next",t:"assistant",text:answer(BLOCK,"")});
    R.inboxAfterTurn(slot);
    assert.ok(inboxCards().includes(cards[0]), "новый ход не стирает вопрос, ожидающий беседы");
    assert.equal(got(orch).length, 0);
    assert.equal(S.relaySent.length, 0);
    orch.rt.sessionReady = async () => "ok";
    await R.deliverOrchBatch(ORCH, cards);
    await R.deliverOrchBatch(ORCH, cards);
    assert.equal(got(orch).length, 1);
    assert.equal(inboxCards().length, 0);
});

test("массовая кнопка и таймер одновременно подбирают карточку, слот получает одно задание", async () => {
    const slot = fake(A);
    S.inbox.push({ id:"slot1", kind:"slotstart", tree:A, waitingStart:true });
    const [manual, timer] = await Promise.all([R.inboxSend("slot1",true,"owner"), R.inboxSend("slot1")]);
    assert.equal(manual.code,200);
    assert.deepEqual(timer,manual);
    assert.equal(got(slot).length,1);
    assert.equal(inboxCards().length,0);
    assert.equal((await R.inboxSend("slot1")).code,404);
});

test("старая очередь подтверждения сценария выдаёт ровно одно задание без отметки владельца", async t => {
    const old = process.env.DASH_FACTORY;
    process.env.DASH_FACTORY = "economy";
    t.after(() => { if (old === undefined) delete process.env.DASH_FACTORY; else process.env.DASH_FACTORY = old; });
    const slot = fake(A);
    S.inbox.push({ id:"pending", kind:"slotstart", tree:A, waitingStart:true, waitWhy:"Подтвердите сценарий WV-9201" });
    const sent = await R.inboxSend("pending");
    assert.equal(sent.code,200);
    assert.equal(got(slot).length,1);
    assert.doesNotMatch(got(slot)[0],/ждёт подтверждения|подтвердите сценарий/i);
    assert.equal((await R.inboxSend("pending")).code,404);
});

test("первый старт слота не исчезает при отказе открыть сессию", async () => {
    const slot = fake(A);
    const card = {id:"open", kind:"slotstart", tree:A};
    S.inbox.push(card);
    slot.rt.sessionReady = async () => { throw Error("временно недоступно"); };
    assert.equal((await R.inboxSend(card.id)).code,202);
    assert.ok(card.waitingStart && card.retryOpen);
    assert.equal(R.inboxStale(card),"");
    assert.equal(got(slot).length,0);
    slot.rt.sessionReady = async () => "ready";
    assert.equal((await R.inboxSend(card.id,true,"owner")).code,200);
    assert.equal(got(slot).length,1);
    assert.equal(inboxCards().length,0);
});

test("разведке не нужны права записи и системная инструкция разработчика", async () => {
    const { treeByKey } = await import("./trees.mjs");
    const slot = treeByKey(A);
    const prev = slot.readOnly;
    try {
        slot.readOnly = true;
        assert.deepEqual(AG.roleOpts(A), { readOnly:true, sandbox:"read-only", network:false, acceptEdits:false, userSettings:false, mcpServers:{} });
        assert.match(AG.agentSystemPrompt(A), /только для чтения/);
        assert.ok(AG.agentSystemPrompt(A).length < 600);
        assert.equal(AG.roleOpts(B).acceptEdits, true);
    } finally { slot.readOnly = prev; }
});

test("копия старого автоотчёта и передача агенту показывают замечания Flash, исходный журнал остаётся прежним",async()=>{
    const {logPath}=await import("./config.mjs")
    const {publicJob}=await import("./runner.mjs")
    const {copiedReport}=await import("./ui/job-report.js")
    const {FLASH,ASTRA}=await import("./flash.mjs")
    const stale="разовый агент (ревьюер "+ASTRA+", только чтение)"
    const original=["$ "+stale,"  (в /tmp/slot)","Повтор Flash после j3 — возврат в слот","── ревьюер F · "+FLASH+" ──",
        "ВЕРДИКТ: ВОПРОСЫ","- app.ts:2 — нет проверки","── fail (код 0) за 20 с ──"].join("\n")
    const j={id:"j4",tree:A,task:"review",auto:true,status:"fail",code:0,label:"Ревью: независимый ревьюер "+ASTRA,steps:[{show:stale}],
        startedAt:100,endedAt:20100,summary:"ВЕРДИКТ: ВОПРОСЫ",review:{verdict:"ВОПРОСЫ",text:"- app.ts:2 — нет проверки",votes:[{name:"F",model:FLASH,verdict:"ВОПРОСЫ"}]}}
    fs.mkdirSync(path.dirname(logPath(j.id)),{recursive:true})
    fs.writeFileSync(logPath(j.id),original)
    loadJobs([j])
    const copy=copiedReport(publicJob(j),null,original,"20 с")
    assert.match(copy.text,/Код выхода процесса: 0/)
    assert.match(copy.text,/Повтор Flash после j3 — возврат в слот/)
    assert.ok(copy.text.includes("── ревьюер F · "+FLASH))
    for (const text of [copy.text,R.buildReport(j,{to:A})]) {
        assert.match(text,/Автопрогон диспетчерской/)
        assert.match(text,/Команда: разовый агент \(Ревью · Flash, только чтение\)/)
        assert.match(text,/Итог: ЗАМЕЧАНИЯ · ВОПРОСЫ/)
        assert.doesNotMatch(text,/astra|от владельца|УПАЛ/i)
        assert.match(text,/нет проверки/)
    }
    const auto=R.resultsText([j.id],{to:A,record:false})
    assert.match(auto,/Ревью · Flash: ЗАМЕЧАНИЯ · ВОПРОСЫ/)
    assert.doesNotMatch(auto,/astra|УПАЛ/i)
    assert.equal(fs.readFileSync(logPath(j.id),"utf8"),original)
    assert.equal(j.steps[0].show,stale)
})

test("одиночное ревью передаёт автору ID, причины, сценарии и фильтры без дубля сводки",()=>{
    const findings=Array.from({length:5},(_,i)=>({id:"rc-j5-"+i,severity:"blocking",status:"open",file:"app.ts",line:i+1,
        defect:"ошибка "+i+"!".repeat(190),reproduce:"пример "+i,check:"задача=test=scope"+i}))
    const text=findings.map(f=>"- app.ts:"+f.line+" — "+f.defect+" ¦ "+f.reproduce+" ¦ "+f.check).join("\n")
    loadJobs([{id:"j5",tree:A,task:"review",auto:true,status:"fail",label:"Ревью",summary:"Дубликат",review:{verdict:"ВОПРОСЫ",text,findings}}])
    const msg=R.resultsText(["j5"],{to:A,record:false})
    const isolated=R.resultsText(["j5"],{to:A,record:false,flash:true})
    assert.ok(isolated.length<msg.length)
    assert.doesNotMatch(isolated,/ДАЛЬШЕ:|блоке .*text/)
    for(const f of findings) {
        assert.ok(isolated.includes(f.id) && isolated.includes(f.reproduce) && isolated.includes(f.check.slice(7)))
        assert.equal(isolated.split(f.defect).length,2)
        assert.ok(msg.includes(f.id) && msg.includes(f.reproduce) && msg.includes(f.check.slice(7)))
        assert.equal(msg.split(f.defect).length,2)
    }
    assert.doesNotMatch(msg,/Дубликат/)
    assert.ok(msg.length<=P.RESULTS_MAX)
})

test("повтор Flash отделяет новый дефект от 13 прежних, сохраняет все ID и не возвращает подтверждённое",()=>{
    const make=(id,n)=>({id,file:"app.ts",line:n,status:"open",severity:"blocking",defect:"причина "+n+"!".repeat(500),
        reproduce:"пример "+n,criterion:"условие "+n})
    const old=Array.from({length:13},(_,i)=>make("rc-j5-"+i,i+1))
    const latest=make("rc-j6-0",14)
    const closed={...make("rc-j4-0",15),confirmed:true}
    const findings=[...old,latest,{...make("rc-j6-1",16),severity:"note",defect:"уточнить пример"}]
    const job={id:"j6",tree:A,task:"review",auto:true,status:"fail",label:"Ревью",flashOnly:true,
        review:{text:"ВЕРДИКТ: ВОПРОСЫ",verdict:"ВОПРОСЫ",findings,rechecked:[...old,closed]}}
    loadJobs([job])
    const msg=R.resultsText([job.id],{to:A,record:false,flash:true})
    const [fresh,prior]=msg.split("Из прошлых ревью · без подтверждения · 13")
    assert.match(fresh,/Подтверждено исправлений 1 из 14/)
    assert.match(fresh,/Новые замечания · 1\nrc-j6-0 .*пример 14.*условие 14/)
    assert.doesNotMatch(fresh,/rc-j5-/)
    assert.ok(prior)
    for (const f of old) assert.equal(prior.split(f.id+" ").length,2)
    assert.doesNotMatch(msg,/rc-j4-0|блоке text|ДАЛЬШЕ:/)
    assert.match(msg,/\[ЗАМЕТКА\].*уточнить пример/)
})

test("Flash получает блокер и рекомендации Astra, обязательный ответ нужен только на блокер",async()=>{
    const {findingCards,openCards,unanswered}=await import("./review-findings.mjs")
    const job={id:"j15",tree:A,task:"review",auto:true,status:"fail",label:"Ревью",reviewWave:"WV-0001"}
    const text=["ВЕРДИКТ: ВОПРОСЫ",
        "- erase.ts:586 — Не проверен остаток ¦ полная страница ¦ jest=erase ¦ проверить остаток после удаления",
        "- [ЗАМЕТКА] accept.spec.ts:377 — Добавить пробелы в lateReason и failedReason",
        "- [ЗАМЕТКА] accept.spec.ts:391 — Сравнить соседнюю запись"].join("\n")
    const verdict="ВОПРОСЫ", findings=findingCards([{name:"A",model:"astra",text,verdict}],job)
    job.review={text,verdict,findings}
    loadJobs([job])
    const msg=R.resultsText([job.id],{to:A,record:false,flash:true})
    assert.match(msg,/rc-j15-0 erase.ts:586 .*проверить остаток после удаления/)
    assert.match(msg,/\[ЗАМЕТКА\] accept.spec.ts:377 .*lateReason и failedReason/)
    assert.match(msg,/\[ЗАМЕТКА\] accept.spec.ts:391 .*Сравнить соседнюю запись/)
    assert.equal(msg.split("lateReason").length,2)
    assert.deepEqual(openCards([job]).map(f=>f.id),["rc-j15-0"])
    const again=P.flashReviewFeedback("rc-j15-0 erase.ts:586 Не проверен остаток",[job])
    assert.match(again,/\[ЗАМЕТКА\] accept.spec.ts:377 .*lateReason и failedReason/)
    assert.equal(P.flashReviewFeedback(again,[job]),again)
    assert.deepEqual(unanswered({...job,reported:true,reviewReply:"rc-j15-0 ИСПРАВЛЕНО: проверен остаток"}),[])
    assert.ok(msg.length<=P.RESULTS_MAX)
})

test("в сводке Flash замечания к одобренному коду остаются рекомендациями",async()=>{
    const {findingCards,openCards}=await import("./review-findings.mjs")
    const job={id:"j17",tree:A,task:"review",auto:true,status:"ok",label:"Ревью"}
    const text="ВЕРДИКТ: ЗА\n- [ЗАМЕТКА] a.ts:1 — Уточнить пример для b.ts:2, token=hidden"
    const verdict="ЗА",findings=findingCards([{name:"A",model:"astra",text,verdict}],job)
    job.review={text,verdict,findings}
    loadJobs([job])
    const msg=R.resultsText([job.id],{to:A,record:false,flash:true})
    assert.match(msg,/\[ЗАМЕТКА\] a.ts:1, b.ts:2 — Уточнить пример/)
    assert.doesNotMatch(msg,/token=hidden|rc-j17-0/)
    assert.deepEqual(openCards([job]),[])
})

test("при повторной сборке длинного отчёта Flash видит все открытые заметки, включая последнюю",async()=>{
    const {findingCards}=await import("./review-findings.mjs")
    const job={id:"j19",tree:A,task:"review",auto:true,status:"fail",label:"Ревью"}
    const text=["ВЕРДИКТ: ВОПРОСЫ",
        ...[1,2,3,4].map(n=>"- a.ts:"+n+" — причина"+n+"!".repeat(2200)+" ¦ сценарий"+n+" ¦ test=x ¦ результат"+n),
        ...[5,6,7,8].map(n=>"- [ЗАМЕТКА] b.ts:"+n+" — рекомендация"+n+"!".repeat(1600))].join("\n")
    const verdict="ВОПРОСЫ", findings=findingCards([{name:"A",text,verdict}],job)
    findings[5].status="closed"
    job.review={text,verdict,findings}
    loadJobs([job])
    const msg=R.resultsText([job.id],{to:A,record:false,flash:true})
    for (const n of [1,2,3,4]) assert.ok(msg.includes("rc-j19-"+(n-1)+" a.ts:"+n+" причина"+n))
    for (const n of [5,7,8]) assert.equal(msg.split("рекомендация"+n).length,2)
    assert.doesNotMatch(msg,/рекомендация6/)
    assert.ok(msg.length<=P.RESULTS_MAX)
})

test("слот получает сравнение и путь до длинной сводки без команд чтения закрытых логов", async () => {
    const {logPath} = await import("./config.mjs")
    const jobs = ["j91","j92"].map((id,i)=>({id,tree:A,task:i?"security":"jest",auto:true,status:"fail",label:"Проверка",input:"x".repeat(9000)}))
    loadJobs(jobs)
    fs.mkdirSync(path.dirname(logPath("j91")),{recursive:true})
    fs.writeFileSync(logPath("j91"),'Error: expect(received).toEqual(expected)\n- Expected - 1\n+ Received + 1\n- "code": "old"\n+ "code": "blocked"\n+ "password": "do-not-share"')
    fs.writeFileSync(logPath("j92"),'[guard:mask] И2: узел вне реестра: pages/[id].vue\nКРАСНЫЙ шаг 3/7: guard:mask (код 1)')
    const msg=R.resultsText(["j91","j92"],{to:A,record:false})
    for(const text of [msg,R.buildReport(jobs[0],{to:A})]) {
        assert.match(text,/"old"/)
        assert.match(text,/"blocked"/)
        assert.doesNotMatch(text,/dash-log\.mjs|do-not-share|⤷ Полный лог/)
    }
    assert.match(msg,/pages\/\[id\]\.vue/)
    assert.match(msg,/ДАЛЬШЕ: ПЕРЕПРОГОН/)
    assert.doesNotMatch(msg,/Нужно от оркестратора/)
})

test("остановка внутри пяти секунд и повторный старт оставляют одну карточку с ошибкой теста", async () => {
    const {logPath} = await import("./config.mjs")
    const {settled} = await import("./store.mjs")
    const slot = fake(A)
    const job = {id:"j94",tree:A,task:"jest",auto:true,status:"fail",label:"Тесты",endedAt:Date.now(),
        factoryWave:"WV-9201",fpStart:"v",fpEnd:"v"}
    loadJobs([job])
    fs.mkdirSync(path.dirname(logPath(job.id)),{recursive:true})
    fs.writeFileSync(logPath(job.id),"TypeError: fixture.mockReturnValue is not a function")
    R.queueResult(job)
    R.queueResult(job)
    clearTimeout(R.resultQ.get(A)?.timer)
    assert.deepEqual(R.resultQ.get(A)?.ids,[job.id])
    assert.equal(job.resultPending,true)
    const journal = JSON.stringify([job])
    R.resultQ.clear()
    // Второй сбой между сохранением карточки и записью снятого маркера.
    for (let i=0;i<2;i++) {
        loadJobs(JSON.parse(journal))
        R.restorePendingResults()
        loadInbox()
        assert.deepEqual(inboxCards().filter(c=>c.kind==="result").map(c=>c.jobs),[[job.id]])
        assert.deepEqual(got(slot),[])
    }
    assert.equal((await R.sendBatch(A)).code,200)
    assert.match(got(slot)[0],/fixture.mockReturnValue/)
    await settled()
    loadInbox()
    R.restorePendingResults()
    assert.equal((await R.sendBatch(A)).code,404)
    assert.equal(got(slot).length,1)
})

test("просмотр карточек не теряет падение при незавершённом или отменённом повторе", () => {
    const j={id:"j96",tree:A,task:"jest",auto:true,status:"fail",queuedAt:1,fpStart:"v",fpEnd:"v",factoryWave:"WV-9201"}
    const card={kind:"result",tree:A,jobs:[j.id]}
    const newer={...j,id:"j97",queuedAt:2,status:"ok",code:0}
    for (const extra of [{status:"queued"},{status:"running"},{cancelled:true},{infra:true},{factoryWave:"WV-9202"},{fpEnd:"x"}]) {
        loadJobs([j,{...newer,...extra}])
        assert.equal(R.inboxStale(card),"")
        assert.deepEqual(card.jobs,[j.id])
    }
    loadJobs([j,newer])
    assert.ok(R.inboxStale(card))
})

test("перезапуск не поднимает старые падения, уже переданные итоги и отдельное ревью", () => {
    const changes=[{resultPending:undefined},{reported:true},{cancelled:true},{skipped:true},{quarantine:true},
        {retryAt:42},{task:"review",review:{verdict:"ПРОТИВ"}},{status:"ok"},{splitOf:"j20"}]
    loadJobs(changes.map((extra,i)=>({id:"j"+i,tree:A,task:"jest",auto:true,status:"fail",endedAt:1,resultPending:true,...extra})))
    R.restorePendingResults()
    assert.deepEqual(inboxCards(),[])
})

test("пакет с падением уходит один раз автору без вызова оркестратора", async () => {
    const {settings,logPath} = await import("./config.mjs")
    const prev = settings.autoResults
    try {
        settings.autoResults = true
        const slot = fake(A), orch = fake(ORCH)
        loadJobs([{id:"j93",tree:A,task:"jest",auto:true,status:"fail",label:"Тесты"}])
        fs.mkdirSync(path.dirname(logPath("j93")),{recursive:true})
        fs.writeFileSync(logPath("j93"),"Expected: 2\nReceived: 3")
        R.resultQ.set(A,{ids:["j93"]})
        R.flushResults(A,0)
        R.flushResults(A,0)
        assert.equal(got(slot).length,1)
        assert.match(got(slot)[0],/Expected: 2\nReceived: 3/)
        assert.deepEqual(got(orch),[])
        assert.deepEqual(sends,[])
    } finally {
        settings.autoResults = prev
        R.resultQ.delete(A)
    }
})

test("реальная сборка пакета с длинными подсказками и двумя ревью сохраняет все ID",()=>{
    const jobs=[91,92].map(j=>{
        const findings=Array.from({length:9},(_,i)=>({id:"rc-j"+j+"-"+i,severity:"blocking",status:"open",file:"app.ts",line:i+1,
            defect:"ошибка "+i+"!".repeat(490),reproduce:"пример "+i,check:"задача=test=scope"+i}))
        const text=findings.map(f=>"- app.ts:"+f.line+" — "+f.defect+" ¦ "+f.reproduce+" ¦ "+f.check).join("\n")
        return {id:"j"+j,tree:A,task:"review",auto:true,status:"fail",label:"Ревью",reviewCollection:true,
            reviewCycle:{rounds:3,replaced:1,pending:4},review:{verdict:"ВОПРОСЫ",text,findings}}
    })
    loadJobs(jobs)
    const msg=R.resultsText(jobs.map(j=>j.id),{to:A,record:false})
    for(const f of jobs.flatMap(j=>j.review.findings)){
        const line=msg.split("\n").find(l=>l.startsWith(f.id+" "))
        assert.ok(line?.includes(f.reproduce) && line.includes(f.check.slice(7)),f.id)
    }
    assert.ok(msg.length<=P.RESULTS_MAX)
})

test("отдельная доставка замечаний ревью переживает перезапуск без карточки тестов",async()=>{
    const {settings}=await import("./config.mjs")
    const {deferredReview}=await import("./automatic-results.mjs")
    const auto=settings.autoTrain
    settings.autoTrain=true
    try {
        const job={id:"j98",tree:A,task:"review",status:"fail",auto:true,review:{verdict:"ПРОТИВ"},
            reviewWave:"WV-9201",fpStart:"v",fpEnd:"v",endedAt:1}
        R.queueResult(job)
        assert.ok(job.reviewPending)
        const restored=JSON.parse(JSON.stringify(job))
        loadJobs([restored])
        R.restorePendingResults()
        assert.deepEqual(inboxCards(),[])
        const t={key:A,exists:true,fp:"v",wave:job.reviewWave,review:{...job.review,fresh:true,jobId:job.id}}
        assert.deepEqual(deferredReview(t,job.id,[restored]),[job.id])
        R.markReported([job.id],"auto")
        assert.ok(!restored.reviewPending)
        assert.deepEqual(deferredReview(t,job.id,[restored]),[])
    } finally { settings.autoTrain=auto }
})

test("отключение слота или пауза хода после постановки пакета не будит живого автора",async()=>{
    const {settings}=await import("./config.mjs")
    const prev={off:settings.autoTrainOff,auto:settings.autoTrain,results:settings.autoResults,sessions:S.agentSessions}
    try {
        settings.autoTrain=settings.autoResults=true
        const slot=fake(A)
        for(const bySlot of [true,false]){
            settings.autoTrainOff=bySlot ? {[A]:Date.now()} : {}
            S.agentSessions=bySlot ? {} : {[A]:{pausedTurn:{wave:"WV-9201"}}}
            const j={id:bySlot?"j901":"j902",tree:A,task:"jest",auto:true,status:"fail",label:"Тесты",fpStart:"v",fpEnd:"v",endedAt:Date.now()}
            loadJobs([j])
            R.queueResult(j)
            clearTimeout(R.resultQ.get(A)?.timer)
            R.flushResults(A,0)
            assert.ok(!j.reported)
            assert.ok(!R.resultQ.has(A))
            assert.deepEqual(got(slot),[])
            loadInbox()
            assert.ok(inboxCards().some(c=>c.kind==="result" && c.jobs.includes(j.id)))
        }
    } finally {
        settings.autoTrain=prev.auto
        settings.autoTrainOff=prev.off
        settings.autoResults=prev.results
        S.agentSessions=prev.sessions
        clearTimeout(R.resultQ.get(A)?.timer)
        R.resultQ.delete(A)
    }
})
