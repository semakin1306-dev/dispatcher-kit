// review-findings.test.mjs — находки ревьюера из текста в структуру для UI-ревью.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findingCards, cardText, compactBlockers, findingsSummary, parseFindingLine, parseReviewFindings, verdictOf } from "./review-findings.mjs";

test("длинное первое замечание оставляет место последнему блокирующему пункту", () => {
    const cards = Array.from({ length: 14 }, (_, i) => ({
        id: "rc-j123-" + i, file: "server/access.ts", line: i + 1,
        defect: i === 13 ? "Отказ не отзывает доступ" : "Ошибка ".repeat(100),
        severity: "blocking", status: "open",
    }));
    const text = compactBlockers([...cards, { ...cards[0], status: "closed" }], 1760);
    assert.ok(text.length <= 1760);
    assert.equal(text.split("\n").length, 14);
    assert.match(text, /rc-j123-13 server\/access.ts:14 Отказ не отзывает доступ$/);
});

const j6029 = `── ревьюер A · opencode-go/deepseek-v4.1-flash ── — ВЕРДИКТ: ВОПРОСЫ ──
ВЕРДИКТ: ВОПРОСЫ

- \`apps/demo/tests/checks/README.md:347\` — новый раздел утверждает «прокси по умолчанию», хотя в accept-run.mjs строки нет.
- \`apps/demo/tests/checks/target.ts:119\` — отказ печатает СЫРОЕ значение переменной.
── ревьюер B · opencode/deepseek-v4.1-flash-free ── — ВЕРДИКТ: нет ответа (воздержался) ──`;

test("блоки A/B: автор, модель, вердикт; находки — на файл и строку", () => {
    const c = parseReviewFindings(j6029, { jobId: "j6029" });
    assert.equal(c.length, 2);
    assert.deepEqual(c.map((x) => [x.author.name, x.file, x.line, x.lineEnd, x.severity]), [
        ["A", "apps/demo/tests/checks/README.md", 347, 347, "blocking"],
        ["A", "apps/demo/tests/checks/target.ts", 119, 119, "blocking"],
    ]);
    assert.equal(c[0].author.model, "opencode-go/deepseek-v4.1-flash");
    assert.match(c[0].body, /прокси по умолчанию/);
});

test("ЗА — заметки не блокируют; без вердикта — note", () => {
    const text = "ВЕРДИКТ: ЗА\n- `a.ts:5` — заметка";
    const c = parseReviewFindings(text);
    assert.equal(c[0].severity, "note");
    assert.equal(c[0].verdict, "ЗА");
});

test("несколько файлов в одном пункте — несколько комментариев; диапазон строк", () => {
    const c = parseFindingLine("- `apps/a.ts:10-12` + `apps/b.ts:7` — одна причина", { verdict: "ПРОТИВ" });
    assert.deepEqual(c.map((x) => [x.file, x.line, x.lineEnd]), [["apps/a.ts", 10, 12], ["apps/b.ts", 7, 7]]);
});

test("вердикт берётся последний; сводка считает блокирующие и файлы", () => {
    assert.equal(verdictOf("ВЕРДИКТ: ВОПРОСЫ\n…\nВЕРДИКТ: ПРОТИВ"), "ПРОТИВ");
    const c = parseReviewFindings("ВЕРДИКТ: ВОПРОСЫ\n- `a.ts:1` — x\n- `a.ts:2` — y\n- `b.ts:3` — z");
    assert.equal(new Set(c.map(x => x.id)).size, 3);
    assert.deepEqual(findingsSummary(c), { total: 3, blocking: 3, byAuthor: { "—": 3 }, files: { "a.ts": 2, "b.ts": 1 } });
});

test("один дефект со ссылками на соседние файлы требует одного подтверждения", () => {
    const text = "- a.ts:1 и b.ts:2 — дефект ¦ вход ¦ test=x\n- b.ts:2 — другой дефект";
    const cards = findingCards([{name:"A",verdict:"ВОПРОСЫ",text}],{id:"j1"});
    assert.equal(cards.length,2);
    assert.deepEqual(cards[0].related,[{file:"b.ts",line:2,lineEnd:2}]);
    assert.match(cardText(cards[0]),/a.ts:1, b.ts:2/);
    assert.match(compactBlockers(cards,500),/b.ts:2 —|b.ts:2 дефект/);
});

test("карточка сохраняет сценарий и фильтр в обе стороны, чужая волна доказательством не служит",async()=>{
    const {evidenceFor,authorEvidence}=await import("./review-findings.mjs")
    const [f]=findingCards([{name:"A",verdict:"ВОПРОСЫ",text:"- a.ts:2 — нет поля ¦ открыть CSV ¦ задача=test=one"}],{id:"j9",endedAt:1})
    assert.match(compactBlockers([f],150),/нет поля ¦ открыть CSV ¦ test=one/)
    const j={id:"j10",tree:"a",task:"test",input:"one",endedAt:2,fpStart:"x",fpEnd:"x",factoryWave:"WV-0001",status:"ok"}
    const evidence=jobs=>evidenceFor(f,{tree:"a"},{fp:"x",wagon:"WV-0001"},jobs).evidence
    assert.equal(evidence([j]),"j10 ok")
    f.check="задача=test one"
    assert.equal(evidence([j]),"j10 ok")
    for (const change of [{factoryWave:"WV-0002"},{input:"two"},{dry:true},{cancelled:true},{fpEnd:"other"}])
        assert.notEqual(evidence([{...j,...change}]),"j10 ok")
    const reply="rc-j9-10 другой пункт\nrc-j9-1 первый\nrc-j9-2 второй\nпрочее"
    assert.equal(authorEvidence(reply,["rc-j9-1","rc-j9-2"]),"rc-j9-1 первый\nrc-j9-2 второй")
})

test("ответ закреплён за выданными ID и деревом, чужие и закрытые строки не попадают в журнал", async () => {
    const {recordReviewReply} = await import("./review-findings.mjs");
    const findings = [0,1,2].map(n => ({id:"rc-j5-"+n, severity:"blocking", status:n===2?"closed":"open"}));
    const j = {tree:"a",task:"review",reported:true,review:{findings}};
    const others = [{...j,tree:"b"},{...j,cancelled:true},{...j,reported:false}];
    const report = "вводная\nrc-j5-10 чужое\nrc-j5-0 исправлено\nrc-j5-2 закрыто\nсекретный хвост";
    assert.equal(recordReviewReply([...others,j],"a",findings.map(f=>f.id),report),1);
    assert.equal(JSON.parse(JSON.stringify(j)).reviewReply,"rc-j5-0 исправлено");
    assert.ok(others.every(x=>!x.reviewReply));
    assert.equal(findings[0].status,"open");
});

test("уточнение прежнего ID оставляет один открытый пункт и оба сценария",async()=>{
    const {reviewThreads}=await import("./review-findings.mjs");
    const a={id:"rc-j1-0",jobId:"j1",file:"a.ts",line:2,status:"open",severity:"blocking",defect:"пропуск",reproduce:"пусто"};
    const b={...a,id:"rc-j2-0",jobId:"j2",line:6,defect:"rc-j1-0 остаётся открытым. одинаковые названия",reproduce:"дубликат"};
    const c={...b,id:"rc-j2-1",defect:"отсутствие другого поля"};
    const rows=reviewThreads([a,b,c]);
    assert.deepEqual(rows.map(f=>f.id),[a.id,c.id]);
    assert.match(compactBlockers(rows,600),/одинаковые названия.*пропуск.*дубликат.*пусто/);
    assert.deepEqual(reviewThreads(rows),rows);
    const dotted = {...b,defect:"rc-j1-0. одинаковые названия"};
    assert.deepEqual(reviewThreads([a,dotted,c]),rows);
    for(const other of [{...dotted,file:"b.ts"},{...dotted,jobId:a.jobId},{...dotted,defect:"rc-j1-0."}])
        assert.equal(reviewThreads([a,other]).length,2);
    for(const other of [{...b,file:"b.ts"},{...b,defect:"см. rc-j1-0"},{...b,severity:"note"}])
        assert.equal(reviewThreads([a,other]).length,2);
});
