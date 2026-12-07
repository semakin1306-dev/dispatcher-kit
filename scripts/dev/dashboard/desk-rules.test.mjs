// desk-rules.test.mjs — чат «Пульт»: ключ агента и строка списка у страницы и сервера совпадают.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESK_KEY, DESK_TREE, isDesk } from "./desk-rules.mjs";
import { DESK_KEY as UI_KEY, DESK_TREE as UI_TREE, isDesk as uiIsDesk } from "./ui/desk.js";

test("ключ и строка «Пульта» у страницы и сервера одни и те же", () => {
    assert.equal(UI_KEY, DESK_KEY);
    assert.deepEqual(UI_TREE, DESK_TREE);
    assert.equal(isDesk(DESK_KEY), true);
    assert.equal(uiIsDesk(DESK_KEY), true);
    assert.equal(isDesk("orchestrator"), false);
});

test("«Пульт» — не слот и не оркестратор: своя папка, своя строка в чатах", () => {
    assert.equal(DESK_TREE.kind, "desk");
    assert.equal(DESK_TREE.tag, "Пульт");
    assert.ok(DESK_TREE.title.toLowerCase().includes("диспетчерск"));
});
