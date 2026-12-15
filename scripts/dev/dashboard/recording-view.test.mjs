import { test } from "node:test";
import assert from "node:assert/strict";
import { videoCaption, recordingKey, recordingBusy } from "./recording-view.mjs";
test("Подсказка к записи не повторяет номера и подробные условия", () => {
    const item = {auto:{title:"[i2] [кадр i3] Видны все строки"},todo:"Подробности"};
    assert.equal(videoCaption(item), "Видны все строки");
    assert.equal(videoCaption(item,"Сравнить суммы"),"Сравнить суммы");
    assert.ok(videoCaption({todo:"длинное описание ".repeat(20)}).length <= 78);
});
test("Одинаковые имена видео в разных сценариях различаются", () => {
    assert.equal(recordingKey("/tmp/WV-0012/a/video.webm","WV-0012"),"a/video.webm");
    assert.equal(recordingKey("WV-0012/b/video.webm","WV-0012"),"b/video.webm");
});
test("До завершения обрезки скрывается только текущая запись", () => {
    const jobs=[{status:"running",accRecord:"/tmp/A"}];
    assert.ok(recordingBusy(jobs,"/tmp/A"));
    assert.ok(!recordingBusy(jobs,"/tmp/B"));
    jobs[0].status="ok";
    assert.ok(!recordingBusy(jobs,"/tmp/A"));
});

test("Итоговый экран входа исключён, переход через него к задаче допустим", async () => {
    const { loginScreen } = await import("./recording-view.mjs");
    const line = route => JSON.stringify({snapshot:{isMainFrame:true, frameUrl:"https://example.org/" + route}});
    assert.ok(loginScreen(line("auth")));
    assert.ok(!loginScreen(line("auth") + "\n" + line("report")));
});

test("Именованные снимки в JSON относятся к визуальному пункту и только к успешной попытке", async t => {
    const { visualAttachments } = await import("./recording-view.mjs");
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dir = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "frames-"));
    t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
    const png = { name:"../chart-390", contentType:"image/png", body:"iVBORw0KGgo=" };
    const result = {status:"passed", attachments:[png, png, {...png,body:"bad"}]};
    const report = {specs:[{title:"[i1] [кадр i2b]", tests:[{results:[result]}]}]};
    const files = visualAttachments(report, dir);
    assert.deepEqual(files.map(f=>[f.id, f.source, path.dirname(f.file)]), [["i2b","i1",dir]]);
    result.status = "failed";
    assert.deepEqual(visualAttachments(report,dir), []);
});
