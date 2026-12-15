import test from "node:test";
import assert from "node:assert/strict";
import { compareFrames, routes, addUsage, visualCriteria } from "./accept-automation.mjs";
import { scenarioSource } from "./accept-scenario.mjs";
import { accApplyMerge } from "./accept-rules.mjs";

test("передаём только уникальные новые кадры, отказ и смена модели не наследуют успех", () => {
    const read = x => Buffer.from(x);
    const prev = { ...compareFrames(["a","a","b"], "m", {}, read), verdict: "ЗА" };
    assert.equal(prev.duplicates, 1);
    assert.deepEqual(compareFrames(["a","c"], "m", prev, read).changed, ["c"]);
    assert.deepEqual(compareFrames(["a"], "m", prev, read).changed, []);
    assert.deepEqual(compareFrames(["a"], "n", prev, read).changed, ["a"]);
    assert.deepEqual(compareFrames(["a"], "m", { ...prev, verdict: "ПРОТИВ" }, read).changed, ["a"]);
});
test("стоимость учитывает кеш отдельно и не считает неизвестный тариф бесплатным", () => {
    const m = {}, data = { model: "m", runtime: "codex", usage: { in: 100, cr: 80, out: 10 } };
    addUsage(m, data, { m: { in: 2, cr: 1, out: 3 } });
    assert.equal(m.tokens, 110);
    assert.equal(Math.round(m.usd * 1e6), 150);
    addUsage(m, data);
    assert.equal(m.unknown, true);
});
test("не отправляем неизвестное и сетевой сбой до повтора", () => {
    const rows = ["spec","product","env","data","unknown"].map((kind,i) => ({ id: "i"+i, kind }));
    assert.deepEqual(routes(rows,"s","o",true), [["s",["i0 (spec)","i1 (product)"]],["o",["i3 (data)"]]]);
    assert.equal(routes(rows,"s","o",false)[1][1].length, 2);
});
test("точечная приёмка учитывает изменения нескольких вливов, неизвестная зависимость расширяет прогон", () => {
    const e = { items: ["a","b","c"].map((file,i) => ({ id: "i"+i, how: "auto", todo: "[файлы "+file+"]", auto: { st: "ok" } })) };
    accApplyMerge(e, "1", ["b"]);
    assert.deepEqual(e.fixIds, ["i1"]);
    accApplyMerge(e, "2", ["a"]);
    assert.deepEqual(e.fixIds, ["i1","i0"]);
    accApplyMerge(e, "3", ["x"]);
    assert.equal(e.fixIds, undefined);
});
test("визуальный пункт требует двусторонней связи и успешного актуального теста", () => {
    const a = { id:"i1", how:"auto", auto:{ st:"ok", job:"j", title:"[i1] [кадр i2]" } };
    const b = { id:"i2", how:"manual", state:"todo", todo:"[визуал i1]" };
    assert.equal(visualCriteria([a,b],"j").length, 1);
    assert.equal(visualCriteria([a,b],"k").length, 0);
    assert.equal(visualCriteria([a,{ ...b, role:"owner" }],"j").length, 0);
    assert.equal(visualCriteria([a,{ ...b, id:"i3" }],"j").length, 0);
});
test("сценарии из плана содержат привязку, готовность и проверку текста, чужой домен отклоняется", () => {
    const plan = path => "```accept-playwright\n"+JSON.stringify([{ path, id:"i1", ready:"#ready", selector:"h1", text:"Пример", visual:"i2" }])+"\n```";
    const source = scenarioSource(plan("/"));
    for (const fragment of ["[i1] [кадр i2]", "#ready","toHaveText","DISPATCHER_STAND_URL"]) assert.ok(source.includes(fragment));
    assert.throws(() => scenarioSource(plan("//example.org")));
});

test("Визуальная приёмка требует доказательств каждого пункта текущего прогона", async () => {
    const { visualComplete } = await import("./accept-automation.mjs");
    const a = { how: "auto", auto: { st: "ok", job: "j" } };
    const b = { how: "manual", state: "ok", visualJob: "j" };
    const entry = { items: [a,b], lastRun: { job: "j" } };
    assert.ok(visualComplete(entry, "j"));
    for (const patch of [{incomplete:true}, {verdict:"rejected"}, {items:[a,b,{how:"manual"}]}, {items:[a,{...b,role:"owner"}]}])
        assert.ok(!visualComplete({...entry,...patch}, "j"));
    assert.ok(!visualComplete(entry, "old"));
});
