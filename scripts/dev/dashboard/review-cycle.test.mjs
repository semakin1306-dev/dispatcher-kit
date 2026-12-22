import test from "node:test";
import assert from "node:assert/strict";
import { reviewCycle, cycleHint, collectionHint } from "./review-cycle.mjs";

test("различает смену замечаний и незакрытые пункты, после одобрения начинает заново",()=>{
    const first = {verdict:"ПРОТИВ"};
    const review = confirmed => ({verdict:"ВОПРОСЫ",rechecked:[{confirmed}]});
    assert.equal(cycleHint(reviewCycle([first])),"");
    const rows = [first,review(true),null,review(false)];
    assert.deepEqual(reviewCycle(rows),{rounds:3,replaced:1,pending:1});
    assert.match(cycleHint(reviewCycle(rows)),/Сменился весь набор замечаний — 1/);
    assert.equal(cycleHint(reviewCycle([...rows,{verdict:"ЗА"},first])),"");
});

test("проверка состава по изменённым строкам не копирует содержимое патча",()=>{
    const example=collectionHint("+const visible = list.filter(f)\n+expect(visible).toMatchObject(скрытаяКоманда)");
    assert.match(example,/исчезновение одной записи/);
    assert.doesNotMatch(example,/скрытаяКоманда/);
    assert.equal(collectionHint(" for (const x of a)\n+expect(x)"),"");
    assert.equal(collectionHint("+++ a/expect.ts\n+xs.map(f)"),"");
});

test("находит сравнение в новом файле без заголовков diff",async()=>{
    const {changedExamples}=await import("./review-cycle.mjs");
    const file={block:"test.ts\nfor (const x of xs) {\nexpect(x).toBe(true)\n}"};
    assert.ok(collectionHint(changedExamples([], [file])));
    assert.equal(collectionHint(changedExamples([file], [])),"");
});

test("разбор возвратов разделяет волны и исключает отмену и успешный вердикт",async()=>{
    const {reviewReturns}=await import("./review-cycle.mjs");
    const row={tree:"t",reviewWave:"A",review:{verdict:"ВОПРОСЫ",rechecked:[{confirmed:true}]}};
    const b={...row,reviewWave:"B",review:{...row.review,rechecked:[{confirmed:false}]}};
    assert.deepEqual(reviewReturns([row,b,{...b,cancelled:true},{...row,review:{...row.review,verdict:"ЗА"}}]),[
        {tree:"t",wave:"A",rounds:2,replaced:1,pending:0},{tree:"t",wave:"B",rounds:1,replaced:0,pending:1}
    ]);
});
