// agent-state.test.mjs — состояние агента: работает / ждёт / простаивает / остановлен.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_STATES, agentState, agentStateText } from "./agent-state.mjs";

test("состояния: stopped, blocked, working, idle", () => {
    assert.equal(agentState({}), "stopped");
    assert.equal(agentState({ running: true, dead: true }), "stopped");
    assert.equal(agentState({ running: true, busy: true, asks: 1 }), "blocked");
    assert.equal(agentState({ running: true, busy: true, pending: 3 }), "working");
    assert.equal(agentState({ running: true, busy: true }), "working");
    assert.equal(agentState({ running: true, busy: false }), "idle");
    assert.deepEqual(AGENT_STATES, ["working", "blocked", "idle", "stopped"]);
    assert.equal(agentStateText("blocked"), "ждёт разрешения");
});
