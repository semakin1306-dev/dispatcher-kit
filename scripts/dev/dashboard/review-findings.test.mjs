// review-findings.test.mjs — находки ревьюера из текста в структуру для UI-ревью.
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorReviewBlock, findingCards, cardText, compactBlockers, findingsSummary, parseFindingLine, parseReviewFindings, verdictOf } from "./review-findings.mjs";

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

test("уже доставленная заметка на строке 10 не вытесняет такую же на строке 1",async()=>{
    const {reviewNotesForAuthor}=await import("./review-findings.mjs")
    const notes=[1,10].map(n=>"- [ЗАМЕТКА] `a.ts:"+n+"` — пример")
    const verdict="ЗА", findings=findingCards([{verdict,text:notes.join("\n")}],{id:"j9"})
    const job={task:"review",review:{verdict,findings}}
    assert.equal(reviewNotesForAuthor([job],notes[1],100),"[ЗАМЕТКА] a.ts:1 — пример")
})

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

test("подсказки повторного ревью не вытесняют четвёртое замечание из сообщения автору", () => {
    const cards = Array.from({length:4}, (_,i) => ({
        id:"rc-j5-"+i, file:"checks.ts", line:i+1, severity:"blocking", status:"open",
        defect:i===3 ? "Исчезает второе требование" : "Причина ".repeat(200), reproduce:"Два одинаковых типа"
    }))
    const report = "Ревью j5\n" + compactBlockers(cards,3200)
    const text = authorReviewBlock(report, ["Совет ".repeat(130),"Сверь примеры"],3500)
    assert.ok(text.length<=3500)
    assert.ok(text.includes(report))
    assert.match(text,/rc-j5-3 checks.ts:4 Исчезает второе требование ¦ Два одинаковых типа/)
    assert.ok(text.includes("Сверь примеры"))
})

test("после общего обрезания в смешанном пакете каждый пункт сохраняет собственную строку",async()=>{
    const {openCards,completeDelivery}=await import("./review-findings.mjs")
    const {resultsMessage,RESULTS_MARK,RESULTS_MAX}=await import("./prompt.mjs")
    for (const n of [1,4,6,14,30,80]) {
        const jobs=[1,2].map(j=>({review:{verdict:"ВОПРОСЫ",findings:Array.from({length:n},(_,i)=>({
            id:"rc-j"+j+"-"+i,file:"src/a.ts",line:i+1,severity:"blocking",status:"open",
            defect:"Сбой "+i+" "+"я".repeat(900),reproduce:"Сценарий "+i+" "+"б".repeat(400)
        }))}}))
        const cards=openCards([...jobs,...jobs])
        assert.equal(cards.length,2*n)
        const msg=resultsMessage({hasReview:true,bad:["Ошибка линта","x".repeat(10000),"rc-j2-0 нет данных"]})
        const text=completeDelivery(msg,cards,RESULTS_MARK,RESULTS_MAX)
        if(n<=14) {
            assert.ok(text.length<=RESULTS_MAX)
            assert.ok(text.includes("Ошибка линта"))
        }
        for(const c of cards) {
            const row=text.split("\n").find(l=>l.startsWith(c.id+" "))
            assert.ok(row?.includes("Сбой") && row.includes("Сценарий"), c.id)
        }
    }
})

test("при повторной доставке учитываются ответы из двух ходов, без автозакрытия и подмены соседним ID",async()=>{
    const {recordReviewReply,unanswered}=await import("./review-findings.mjs")
    const findings=[1,10].map(i=>({id:"rc-j8-"+i,severity:"blocking",status:"open"}))
    const j={tree:"t",task:"review",reported:true,review:{verdict:"ВОПРОСЫ",findings}}
    recordReviewReply([j],"t",findings.map(f=>f.id),"rc-j8-10 добавлена проверка")
    assert.deepEqual(unanswered(j).map(f=>f.id),["rc-j8-1"])
    const recovered=JSON.parse(JSON.stringify(j))
    recordReviewReply([recovered],"t",["rc-j8-1"],"rc-j8-1 уточнён контракт")
    assert.deepEqual(unanswered(recovered),[])
    assert.match(recovered.reviewReply,/добавлена проверка/)
    assert.equal(recovered.review.findings[0].status,"open")
})

test("нехватка доступа у автора не служит доказательством для повтора ревью по старому докладу",async()=>{
    const {unanswered}=await import("./review-findings.mjs")
    const id="rc-j15-0",findings=[{id,severity:"blocking",status:"open"}]
    const job={task:"review",reported:true,review:{verdict:"ВОПРОСЫ",replyProtocol:2,findings},reviewAnswered:[id]}
    const check=reply=>unanswered({...job,reviewReply:id+" ВОЗРАЖЕНИЕ: "+reply}).map(f=>f.id)
    assert.deepEqual(check("erase.ts вне разрешённой области этой задачи, его содержимое не предоставлено"),[id])
    assert.deepEqual(check("серверный файл мне не выдан"),[id])
    assert.deepEqual(check("по тесту пользователь без прав получает 403, документ не выдан"),[])
    assert.deepEqual(check("тест подтверждает 403, файл не выдан пользователю соседнего проекта"),[])
})

test("до записи правки, в журнале и перед ревью действует один протокол ответов на текущие блокеры",async()=>{
    const {missingAnswerIds,recordReviewReply,unanswered}=await import("./review-findings.mjs")
    const ids=["rc-j15-0","rc-j15-1"], note="rc-j15-2"
    const findings=[...ids,note].map(id=>({id,status:"open",severity:id===note?"note":"blocking"}))
    const review={verdict:"ВОПРОСЫ",replyProtocol:2,findings}
    for (const bad of [
        "rc-j14-0 ИСПРАВЛЕНО: другой пункт, см. rc-j15-0", "rc-j15-0 ВОЗРАЖЕНИЕ: rc-j14-0",
        "rc-j15-0 ИСПРАВЛЕНО: см. rc-j15-1", "rc-j15-0 ВОЗРАЖЕНИЕ: [source]", "rc-j15-0 без метки",
        "rc-j15-0 ОТКРЫТО: нет файла", "rc-j15-0 ВОЗРАЖЕНИЕ: нет доступа к исходнику",
        "rc-j15-0 ВОЗРАЖЕНИЕ: [source] нет файла в текущем задании", "rc-j15-0 ИСПРАВЛЕНО: не исправил, нет доступа",
        "rc-j15-0 ИСПРАВЛЕНО: проверил тест\nrc-j15-0 ОТКРЫТО: дефект остался",
    ]) {
        const job={tree:"t",task:"review",reported:true,review}
        const report=[bad,"- **rc-j15-1** ИСПРАВЛЕНО: добавлена проверка в test.ts, см. rc-j15-0",note+" совет"].join("\n")
        assert.deepEqual(missingAnswerIds(ids,report),[ids[0]],bad)
        assert.equal(recordReviewReply([job],"t",ids,report),1,bad)
        assert.deepEqual(job.reviewAnswered,[ids[1]],bad)
        assert.doesNotMatch(job.reviewReply,/rc-j15-2|другой пункт/)
        assert.deepEqual(unanswered(JSON.parse(JSON.stringify(job))).map(f=>f.id),[ids[0]],bad)
        const fixed=ids[0]+" ВОЗРАЖЕНИЕ: [source] тест авторизации проверяет отказ 403 для пользователя без доступа"
        assert.equal(recordReviewReply([job],"t",[ids[0]],fixed),1)
        assert.deepEqual(unanswered(job),[])
        assert.deepEqual(missingAnswerIds(ids,job.reviewReply),[])
    }
})

test("повторный отказ автора отменяет зачёт прежнего ответа, отметка остаётся для оркестратора",async()=>{
    const {recordReviewReply,unanswered}=await import("./review-findings.mjs")
    const id="rc-j15-0", findings=[{id,status:"open",severity:"blocking"}]
    const job={tree:"t",task:"review",reported:true,review:{verdict:"ВОПРОСЫ",replyProtocol:2,findings}}
    assert.equal(recordReviewReply([job],"t",[id],id+" ИСПРАВЛЕНО: добавлено поле в ответ"),1)
    assert.equal(recordReviewReply([job],"t",[id],id+" ОТКРЫТО: доступа нет"),0)
    assert.deepEqual(job.reviewAnswered,[])
    assert.match(job.reviewReply,/ОТКРЫТО/)
    assert.deepEqual(unanswered(job),findings)
})

test("упоминание другого ID внутри ответа и пустой отчёт по нему не закрывают пропуск",async()=>{
    const {recordReviewReply,unanswered}=await import("./review-findings.mjs")
    const findings=[1,2].map(n=>({id:"rc-j5-"+n,severity:"blocking",status:"open"}))
    const job={tree:"t",task:"review",reported:true,review:{verdict:"ВОПРОСЫ",findings}}
    const reply="- **rc-j5-1** — исправил поиск, см. rc-j5-2\nrc-j5-2 —"
    assert.equal(recordReviewReply([job],"t",findings.map(f=>f.id),reply),1)
    assert.deepEqual(unanswered(job).map(f=>f.id),["rc-j5-2"])
})

test("критерий передаётся обеим сторонам и не расширяется при уточнении", async () => {
    const {reviewThreads} = await import("./review-findings.mjs");
    const make = (id,text) => findingCards([{verdict:"ВОПРОСЫ",text}],{id});
    const rows = make("j1","- a.ts:2 — потеря строки ¦ две записи ¦ test=x ¦ вернуть обе строки\n- [ЗАМЕТКА] b.ts:3 — добавить пример");
    assert.deepEqual(rows.map(f=>f.severity),["blocking","note"]);
    const next = make("j2","- a.ts:5 — rc-j1-0. пропуск ¦ два элемента ¦ test=y ¦ другое условие");
    const merged = reviewThreads([...rows,...next]);
    assert.equal(merged[0].criterion,"вернуть обе строки");
    assert.match(cardText(merged[0]),/Критерий закрытия — вернуть обе строки/);
    assert.match(compactBlockers(merged,500),/Закрыть: вернуть обе строки/);
    assert.doesNotMatch(compactBlockers(merged,500),/добавить пример|другое условие/);
});

test("явная незавершённость останавливает повтор, новый ответ заменяет старый",async()=>{
    const {recordReviewReply,unanswered}=await import("./review-findings.mjs")
    const findings=[{id:"rc-j5-2",severity:"blocking",status:"open"}]
    const job={tree:"t",task:"review",reported:true,review:{verdict:"ВОПРОСЫ",findings}}
    const answer=text=>recordReviewReply([job],"t",["rc-j5-2"],"rc-j5-2 — "+text)
    answer("a.ts: экспорт закрыт. Нужен общий обход")
    assert.equal(unanswered(job).length,1)
    job.review.replyProtocol=2
    for(const text of ["есть план","ОТКРЫТО: нет файла","ИСПРАВЛЕНО:"]) {
        answer(text)
        assert.equal(unanswered(job).length,1)
    }
    answer("ИСПРАВЛЕНО: a.ts возвращает обе записи, тест прошёл")
    assert.deepEqual(unanswered(job),[])
    assert.doesNotMatch(job.reviewReply,/ОТКРЫТО/)
})

test("жирные и парные номера не создают дополнительную карточку поверх открытых", async()=>{
    const {reviewThreads,referencedIds}=await import("./review-findings.mjs")
    const f={id:"rc-j1-1",file:"a.ts",jobId:"j1",defect:"сбой",severity:"blocking",status:"open"}
    for(const label of ["**rc-j1-1.**","**rc-j1-1 / rc-j1-2.**"]) {
        const defect=label+" остался сбой"
        assert.deepEqual(referencedIds(defect),label.includes("/") ? ["rc-j1-1","rc-j1-2"] : ["rc-j1-1"])
        assert.equal(reviewThreads([f,{...f,id:"rc-j2-0",jobId:"j2",defect}]).length,1)
    }
})

test("ручное дополнение в плане закрывает только пробел доклада, не само замечание",async()=>{
    const {withPlanReply,unanswered}=await import("./review-findings.mjs");
    const findings=[{id:"rc-j5-2",severity:"blocking",status:"open"}];
    const job={id:"j6",tree:"t",task:"review",reported:true,review:{verdict:"ВОПРОСЫ",findings},reviewReply:"rc-j5-2 ОТКРЫТО: нет файла"};
    const plan="```dispatcher-reply j6\nrc-j5-2 ИСПРАВЛЕНО: a.ts, добавлена проверка прав\n```";
    const view=withPlanReply(job,plan);
    assert.deepEqual(unanswered(view),[]);
    assert.match(view.reviewReply,/проверка прав/);
    assert.equal(view.review.findings[0].status,"open");
    assert.equal(unanswered(job).length,1);
    const conflict=plan.replace("a.ts, добавлена проверка прав","a.ts, добавлена проверка прав\nrc-j5-2 ОТКРЫТО: нет файла");
    assert.equal(unanswered(withPlanReply(job,conflict)).length,1);
    for(const text of [plan.replace("j6","j7"),plan.replace("ИСПРАВЛЕНО","ОТКРЫТО"),plan+"\n"+plan,plan.replace("rc-j5-2","rc-j5-3")])
        assert.equal(unanswered(withPlanReply(job,text)).length,1);
});

test("ID перед адресом и после адреса сохраняет один критерий при переносе замечания",async()=>{
    const {findingCards,reviewThreads}=await import("./review-findings.mjs")
    const make=(id,line)=>findingCards([{text:line,verdict:"ПРОТИВ"}],{id,reviewWave:"WV-0001"})
    const [old]=make("j1","- a.ts:3 — ошибка ¦ пример ¦ unit ¦ без потери данных")
    for (const prefix of ["rc-j1-0","**rc-j1-0**","[rc-j1-0]"]) {
        const next=make("j2","- "+prefix+" b.ts:5, c.ts:7 — уточнение ¦ данные ¦ unit")
        const rows=reviewThreads([old,...next])
        assert.equal(rows.length,1)
        assert.equal(rows[0].criterion,old.criterion)
        assert.deepEqual(rows[0].related.map(x=>x.file),["c.ts","a.ts"])
        assert.equal(reviewThreads([old,{...next[0],wave:"WV-0002"}]).length,2)
    }
})

test("при чтении журнала уточнение из заголовка восстанавливается без изменения оригинала",async()=>{
    const {restoredReview,findingCards}=await import("./review-findings.mjs")
    const make=(id,text)=>findingCards([{text,verdict:"ПРОТИВ"}],{id,reviewWave:"WV-0012"})[0]
    const a=make("j1","- old.ts:7 — дефект ¦ пример ¦ unit")
    const b=make("j2","- new.ts:3 — уточнение ¦ пример ¦ unit")
    const job={id:"j2",status:"fail",review:{verdict:"ВОПРОСЫ",rechecked:[a],findings:[a,b],
        votes:[{verdict:"ПРОТИВ"}],text:"- rc-j1-0 new.ts:3 — уточнение ¦ пример ¦ unit"}}
    const restored=restoredReview(job)
    assert.equal(restored.review.verdict,"ПРОТИВ")
    assert.equal(restored.review.findings.length,1)
    assert.equal(restored.review.findings[0].id,a.id)
    assert.equal(job.review.findings.length,2)
    assert.deepEqual(restoredReview(restored),restored)
    job.review.text+="/другое"
    assert.equal(restoredReview(job).review.findings.length,2)
})

test("варианты формулировки открытого пункта не размножают карточки",async()=>{
    const {referencedIds}=await import("./review-findings.mjs")
    for (const tail of ["остаётся открыт. Разрыв","остается открыт для выплат","остаётся открытым. Разрыв",": уточнение"])
        assert.deepEqual(referencedIds("rc-j12-0"+(tail.startsWith(":")?"":" ")+tail),["rc-j12-0"])
})
