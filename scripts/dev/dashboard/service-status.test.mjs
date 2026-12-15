import test from "node:test";
import assert from "node:assert/strict";
import { machineServices, checkServices } from "./service-status.mjs";

test("машины показывают занятые места и недоступность, не повторяя локальную", () => {
    const rows = machineServices([{ id: "local" }, { id: "one", online: true, workers: 3, reserved: 2 }, { id: "two" }]);
    assert.deepEqual(rows.map(x => x.ok), [true, false]);
    assert.match(rows[0].note, /2 из 3/);
});
test("ошибка одной службы не теряет остальные, команды и вывод не попадают на страницу", async () => {
    const rows = await checkServices([{ name: "one", check: "private_command" }, { name: "two" }], s => {
        if (s.name === "two") throw Error("private_error");
        return { ok: true, out: "private_output" };
    });
    assert.deepEqual(rows.map(x => x.ok), [true, false]);
    assert.doesNotMatch(JSON.stringify(rows), /private_/);
});
