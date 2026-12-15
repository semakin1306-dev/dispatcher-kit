import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptanceCounts, ownerQuestions } from "./status-scope.mjs";

test("волна без чек-листа ждёт вердикта", () => {
    assert.deepEqual(acceptanceCounts([{ verdict: "accepted" }, {}, { items: [{}] }, { verdict: "rejected" }]),
        { accepted: 1, rejected: 1, waiting: 2, noChecklist: 1 });
});
test("вопросы оркестратора и слотов относятся к точному эпику", () => {
    const cards = ["orchestrator@a", "orchestrator@ab", "slot"].map(tree => ({ kind: "ownerq", tree }));
    cards.push({ ...cards[2], epic: "b" });
    assert.deepEqual(ownerQuestions(cards, "a", [{ key: "slot", epic: "a" }]), [cards[0], cards[2]]);
    assert.equal(ownerQuestions(cards, "").length, 4);
});
