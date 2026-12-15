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
