import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SYNC_RETRY_MS, WAIT_STUCK_MS, mergedBranches, presetSig, stuckMark, stuckSteps, syncMemo, syncTargets, untriedSteps, waitStuckAct, waitStuckText } from "./idle.mjs";

const WB = "epic-a", RP = "epic-b", STG = "2cb6848a05", STG2 = "a2dfd7f787";
const tree = (key, o = {}) => ({ key, kind: "slot", epic: WB, exists: true, after:["api"], deps:[{key:"api",merged:true,present:false}],
    behind: 2, ahead: 0, dirtyTracked: 0, dirtyUntracked: 0, ...o });
const pick = (trees, o = {}) => syncTargets({ trees, epic: WB, staging: STG, done: new Map(), ...o }).map((t) => t.key);

describe("syncTargets — кого перематывать на staging", () => {
    test("нетронутый слот активного эпика с готовой зависимостью — перематывать", () => {
        assert.deepEqual(pick([tree("wv0970")]), ["wv0970"]);
    });
    test("простое отставание, уже полученная зависимость и невыданный вагон не требуют перемотки", () => {
        assert.deepEqual(pick([
            tree("a",{after:[]}), tree("b",{deps:[{key:"api",merged:true,present:true}]}),
            tree("c",{train:true}), tree("d",{train:true,missingWaves:["WV-0012"]}),
            tree("e",{deps:[{key:"api",merged:false,present:false}]}),
        ]), ["d"]);
    });
    test("список эпиков — перематываются слоты всех открытых эпиков, а не только открытого на странице", () => {
        assert.deepEqual(pick([tree("wv0942-other", { epic: RP }), tree("wv0970"), tree("wv0950-x", { epic: "epic-c" })], { epic: [WB, RP] }), ["wv0942-other", "wv0970"]);
        assert.deepEqual(pick([tree("wv0970")], { epic: [] }), []);
    });
    test("слоты другого эпика не трогаются, даже отставшие", () => {
        assert.deepEqual(pick([tree("wv0942-other", { epic: RP }), tree("wv0970"), tree("wv0950-other", { epic: RP })]), ["wv0970"]);
    });
    test("своё в ветке, правки отслеживаемых файлов, нет папки, не отстал, оркестратор — не перематывать", () => {
        assert.deepEqual(pick([
            tree("a", { ahead: 1 }), tree("b", { dirtyTracked: 3 }), tree("c", { exists: false }), tree("d", { behind: 0 }),
            tree("orchestrator@" + WB, { kind: "orch" }), tree("e", { dirtyUntracked: 5 }),
        ]), []);
    });
    test("агент пишет или у слота прогоны — не сейчас", () => {
        assert.deepEqual(pick([tree("a"), tree("b")], { busy: new Set(["a"]) }), ["b"]);
    });
    test("на этом staging уже перематывали — второй раз нет (снимок ещё не догнал перемотку)", () => {
        const done = new Map([["a", { sha: STG, result: "ok", at: Date.now() }], ["b", { sha: STG, result: "skip", at: Date.now() }], ["c", { sha: STG, result: "conflict", at: Date.now() }]]);
        assert.deepEqual(pick([tree("a"), tree("b"), tree("c"), tree("d")], { done }), ["d"]);
    });
    test("staging сдвинулся — снова перематывать", () => {
        const done = new Map([["a", { sha: STG, result: "ok", at: Date.now() }]]);
        assert.deepEqual(pick([tree("a")], { done, staging: STG2 }), ["a"]);
    });
    test("неудача на том же staging — повтор не раньше SYNC_RETRY_MS", () => {
        const now = 1793900000000, done = new Map([["a", { sha: STG, result: "fail", at: now - 60000 }], ["b", { sha: STG, result: "fail", at: now - SYNC_RETRY_MS - 1 }]]);
        assert.deepEqual(pick([tree("a"), tree("b")], { done, now }), ["b"]);
    });
    test("нет активного эпика или staging неизвестен — никого", () => {
        assert.deepEqual(pick([tree("a")], { epic: null }), []);
        assert.deepEqual(pick([tree("a")], { staging: "" }), []);
    });
    test("порядок — как в снимке", () => {
        assert.deepEqual(pick([tree("z"), tree("a"), tree("m")]), ["z", "a", "m"]);
    });
});

describe("syncMemo — какой итог перемотки запоминать до сдвига staging", () => {
    test("занятый агент и прогоны не запоминаются: повтор в следующий круг", () => {
        assert.equal(syncMemo({ skip: "агент слота сейчас работает — подтяну, когда закончит" }), null);
        assert.equal(syncMemo({ skip: "у слота идут прогоны" }), null);
    });
    test("перемотано, свои коммиты, конфликт, неудача — запоминаются", () => {
        assert.equal(syncMemo({ ok: true, text: "перемотано на staging (+2)" }), "ok");
        assert.equal(syncMemo({ skip: "у ветки свои коммиты — нужна команда оркестратора или кнопка владельца" }), "skip");
        assert.equal(syncMemo({ conflict: ["a.ts"] }), "conflict");
        assert.equal(syncMemo({ fail: "на сервере: нет ответа" }), "fail");
    });
});

describe("stuckSteps — о каком тупике уже сказали", () => {
    test("шаг на этом коде отмечен тупиком — пинка больше нет; чужой отпечаток не глушит", () => {
        const stuck = new Set([stuckMark("s", "fp1", "tests")]);
        assert.deepEqual(stuckSteps(["tests", "guards"], { key: "s", fp: "fp1", stuck }), ["tests"]);
        assert.deepEqual(stuckSteps(["tests"], { key: "s", fp: "fp2", stuck }), [], "новый код — новый шанс");
        assert.deepEqual(stuckSteps(["tests"], { key: "s", fp: "fp1", stuck: new Set() }), [], "мутация: снять отметку — вернуть пинки");
    });
});

describe("untriedSteps — толкать ли поезд", () => {
    const t = { key: "wv0970", fp: "6ba8276c1c0ee27e", regress: [{ task: "be-jest" }] };
    const ran = (...ids) => new Set(ids.map((id) => t.key + "|chain|" + t.fp + "|" + id));
    test("возврат к прежнему коду после замечаний даёт один проход проверки типов и не снимает другие запреты",()=>{
        const code={...t,review:{afterFix:"j7"}}
        const prior=ran("typecheck","lint"),need=["typecheck","lint"]
        const stuck=new Set(need.map(stage=>stuckMark(t.key,t.fp,stage)))
        assert.deepEqual(untriedSteps(t,need,prior),[])
        assert.deepEqual(untriedSteps(code,need,prior),["typecheck"])
        assert.deepEqual(stuckSteps(need,{...t,stuck,tree:code}),["lint"])
        prior.add(t.key+"|chain|"+t.fp+"|typecheck"+presetSig(code,"typecheck"))
        stuck.add(stuckMark(t.key,t.fp,"typecheck",code))
        assert.deepEqual(untriedSteps(code,need,prior),[])
        assert.deepEqual(stuckSteps(need,{...t,stuck,tree:code}),need)
    })
    test("сторож узнаёт уже назначенный регресс и не будит слот при обновлении статусов", () => {
        const prev = { ...t, presets: [{ task: "lint" }] };
        const marked = ran("regress" + presetSig(prev, "regress"), "tests" + presetSig(prev, "tests"));
        const next = { ...prev, regress: [{ ...prev.regress[0], status: "ok" }] };
        const check = tree => untriedSteps(tree, ["tests", "regress"], marked, { presets: 1 });
        assert.deepEqual(check(next), []);
        assert.deepEqual(check({ ...next, regress: [{ task: "api-test", input: "extra" }] }), ["regress"]);
        assert.deepEqual(check({ ...next, presets: [{ task: "web-test" }] }), ["tests"]);
    });
    test("ничего не ставилось — толкать", () => {
        assert.deepEqual(untriedSteps(t, ["guards", "tests"], ran(), { presets: 1 }), ["guards", "tests"]);
    });
    test("все непройденные станции на этом коде уже ставились — не толкать", () => {
        assert.deepEqual(untriedSteps(t, ["guards", "tests"], ran("guards", "tests"), { presets: 1 }), []);
    });
    test("на другом коде ставились — толкать", () => {
        assert.deepEqual(untriedSteps({ ...t, fp: "99299a2419d84b70" }, ["guards"], ran("guards")), ["guards"]);
    });
    test("ревью: ставилось, упёрлось в потолок или на этом коде уже с вопросами — не толкать", () => {
        assert.deepEqual(untriedSteps(t, ["review"], ran("review")), []);
        assert.deepEqual(untriedSteps(t, ["review"], ran("review-cap")), []);
        assert.deepEqual(untriedSteps({ ...t, review: { fresh: true, verdict: "ВОПРОСЫ" } }, ["review"], ran()), []);
        const failed = { ...t, review: { fresh: true, verdict: null, jobId: "j7" } };
        assert.deepEqual(untriedSteps(failed, ["review"], ran("review")), ["review"]);
        assert.deepEqual(untriedSteps(failed, ["review"], ran("review-retry-j7")), []);
        assert.deepEqual(untriedSteps(t, ["review"], ran()), ["review"]);
    });
    test("тестов волны нет или регресс пустой — станцию автопоезд не везёт", () => {
        assert.deepEqual(untriedSteps(t, ["tests"], ran(), { presets: 0 }), []);
        assert.deepEqual(untriedSteps({ ...t, regress: [] }, ["regress"], ran()), []);
    });
    test("коммит на этом коде уже пробовали — не толкать", () => {
        assert.deepEqual(untriedSteps(t, ["commit"], ran(), { commitTried: true }), []);
        assert.deepEqual(untriedSteps(t, ["commit"], ran()), ["commit"]);
    });
});

describe("mergedBranches — какие ветки влил прогон", () => {
    test("кнопка «Влить» и поезд", () => {
        assert.deepEqual(mergedBranches({ steps: [{ cmd: "git", args: ["merge", "--no-ff", "dev/wv-0970-x", "-m", "merge: dev/wv-0970-x"] }] }), ["dev/wv-0970-x"]);
        assert.deepEqual(
            mergedBranches({
                steps: [
                    { cmd: "git", args: ["merge", "--no-ff", "dev/a", "-m", "m"] },
                    { cmd: "git", args: ["merge", "--no-ff", "dev/b", "-m", "m"] },
                ],
            }),
            ["dev/a", "dev/b"],
        );
        const sha = "5e2a3e5f06dfeff7a94e0ea40de0165e90c5b784";
        assert.deepEqual(mergedBranches({ steps: [{ cmd: "git", args: ["merge", "--no-ff", sha, "-m", "m"], branch: "dev/tr-x" }] }), ["dev/tr-x"]);
        assert.deepEqual(mergedBranches({ steps: [{ cmd: "git", args: ["merge", "--no-ff", sha, "-m", "m"] }] }), []);
    });
    test("выкат (merge staging в main), перемотка, другие шаги — не ветки волн", () => {
        assert.deepEqual(
            mergedBranches({
                steps: [
                    { cmd: "git", args: ["fetch", "origin"] },
                    { show: "проверка", js: () => {} },
                    { cmd: "git", args: ["merge", "--no-ff", "staging", "-m", "release"] },
                    { cmd: "git", args: ["merge", "--ff-only", "origin/staging"] },
                ],
            }),
            [],
        );
        assert.deepEqual(mergedBranches({}), []);
        assert.deepEqual(mergedBranches(null), []);
    });
});

describe("тупик «агент ждёт, а ждать нечего» (Т3 01:05)", () => {
    const NOW = 1e12, T = (o = {}) => ({ key: "tr-3", kind: "slot", exists: true, hasCode: true, fp: "f1", verdict: {}, ...o });
    const dec = (o = {}) => ({ word: "ЖДУ", detail: "итог перепрогона.", fp: "f1", at: NOW - WAIT_STUCK_MS - 1000, ...o });
    const act = (o = {}) => waitStuckAct({ t: T(), dec: dec(), now: NOW, ...o }).act;
    test("свободный агент ждёт итога, задач по ветке нет дольше порога — сначала поставить станции, потом оркестратор, потом молчать", () => {
        assert.equal(act(), "chain");
        const stale = { tried: "f1|orch", notifiedAt: NOW - 21 * 60e3, dec: dec({ at: NOW - 30 * 60e3 }) };
        assert.equal(act(stale), "followup");
        for (const patch of [{ ownerQ: true }, { orchBusy: true }, { live: true }, { tried: "f1|followup" }, { notifiedAt: NOW - 60000 }])
            assert.equal(act({ ...stale, ...patch }), "");
        assert.equal(act({ tried: "f1|chain" }), "orch");
        assert.equal(act({ tried: "f1|orch" }), "");
        assert.equal(act({ tried: "f0|orch" }), "chain", "код сменился — снова");
        assert.equal(act({ dec: dec({ word: "ПЕРЕПРОГОН" }) }), "chain");
    });
    test("есть чего ждать — не тупик: задачи идут, агент занят, вопрос владельцу, ждёт приёмку/владельца, решение на старом коде, недавно", () => {
        assert.equal(act({ live: true }), "");
        assert.equal(act({ busy: true }), "");
        assert.equal(act({ ownerQ: true }), "");
        assert.equal(act({ dec: dec({ detail: "решения владельца по В-4" }) }), "");
        assert.equal(act({ dec: dec({ fp: "f0" }) }), "");
        assert.equal(act({ dec: dec({ word: "ГОТОВО" }) }), "");
        assert.equal(act({ lastJobEnd: NOW - 60000 }), "", "задача кончилась минуту назад — автопоезд ещё решает");
        assert.equal(act({ t: T({ verdict: { merged: true } }) }), "");
    });
    test("молчащий агент — тот же тупик, если по ветке ничего не идёт (Т6)", () => {
        assert.equal(act({ dec: null }), "", "без silentOk молчание не тупик — как раньше");
        assert.equal(act({ dec: null, silentOk: true }), "chain", "с silentOk автопоезд ставит недостающие станции");
        assert.equal(act({ dec: dec({ word: "ГОТОВО" }), silentOk: true }), "chain", "доклад был, но станции не закрыты — тоже");
        assert.equal(act({ dec: null, silentOk: true, live: true }), "", "идут прогоны — ждать есть чего");
        assert.equal(act({ dec: null, silentOk: true, ownerQ: true }), "", "открыт вопрос владельцу");
        assert.equal(act({ dec: null, silentOk: true, t: T({ hasCode: false }) }), "", "кода нет — не наш случай");
    });
    test("письмо оркестратору: что не пройдено, конфликт, что делать", () => {
        const m = waitStuckText({ tag: "Т3", key: "tr-3", why: "агент ждёт", open: [{ label: "Тесты", hint: "нет прогона" }], conflict: ["a.ts"] });
        assert.match(m, /Тупик ожидания: Т3/);
        assert.match(m, /«Тесты» \(нет прогона\)/);
        assert.match(m, /конфликтует со staging: a\.ts/);
        assert.match(m, /ПРОГНАТЬ Т3/);
    });
});

test("после толчка автопоезду даём полный интервал до обращения за решением", () => {
    const now = 1e12;
    const run = patch => waitStuckAct({now, silentOk:true, t:{kind:"slot",exists:true,hasCode:true,fp:"a"},
        tried:"a|chain", notifiedAt:now-WAIT_STUCK_MS, ...patch}).act;
    assert.equal(run({notifiedAt:now-60000}), "");
    assert.equal(run({orchBusy:true}), "");
    assert.equal(run({}), "orch");
});

test("сторож не будит модель для штатной станции, недостаточного бюджета или ожидания зависимости",async()=>{
    const {idleRoute}=await import("./idle.mjs");
    const t={key:"slot",kind:"slot",exists:true,hasCode:true,fp:"f",verdict:{}};
    const input={t,silentOk:true,now:1e12,lastJobEnd:1e12-26*60000};
    assert.equal(idleRoute(input).act,"chain");
    assert.equal(idleRoute(input,{blocked:true}).act,"");
    assert.equal(idleRoute(input,{dependency:true}).act,"");
    assert.equal(idleRoute({...input,tried:"f|chain"}).act,"");
    assert.equal(idleRoute({...input,tried:"f|chain",t:{...t,conflict:["api.ts"]}}).act,"orch");
    assert.equal(idleRoute({...input,tried:"f|orch",notifiedAt:1e12-25*60000}).act,"");
});

test("после очистки истории шагов сторож не повторяет красный гард на прежнем коде", () => {
    const t = {key:"x",fp:"v1",verdict:{guards:"fail",guardFailedAt:"v1"}};
    assert.deepEqual(untriedSteps(t,["guards"],new Set()),[]);
    assert.deepEqual(untriedSteps({...t,fp:"v2"},["guards"],new Set()),["guards"]);
    assert.deepEqual(untriedSteps({...t,verdict:{guards:"fail",guardFailedAt:""}},["guards"],new Set()),["guards"]);
});
