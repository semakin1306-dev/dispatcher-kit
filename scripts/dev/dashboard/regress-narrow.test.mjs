// Регресс по тронутым путям на демо-проекте, сужение красного прогона до упавших спек, «прошли позже на этом коде».
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DASH_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "dash-narrow-"));
process.env.DASH_DRY = "1";
const R = await import("./regress.mjs");
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), "dash-narrow-repo-"));
after(() => { fs.rmSync(REPO, { recursive: true, force: true }); fs.rmSync(process.env.DASH_DATA, { recursive: true, force: true }); });
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(REPO, rel)), { recursive: true }); fs.writeFileSync(path.join(REPO, rel), text); };
put("apps/api/__tests__/orders.spec.ts", "import { orderTotal } from '../src/orderTotal'\n");
put("apps/api/__tests__/users.spec.ts", "import { userName } from '../src/userName'\n");
put("apps/api/node_modules/x/orderTotal.spec.ts", "orderTotal");
put("apps/web/tests/cart.spec.ts", "cartTotal");
put("apps/api/__tests__/fixtures/sheets/sample-runner.ts", "export const row = orderTotal\n");

test("семьи спек — задачи, чей разбор знает имена спек", () => {
    assert.deepEqual(R.SUITE_FAM, { "api-test": "api-test", "web-test": "web-test" });
    assert.ok(R.TEST_LOG_TASKS.has("train") && !R.TEST_LOG_TASKS.has("lint"));
});

test("тронут исходник области api — задетые спеки задачей с вводом-регуляркой; vitest получает по одному фильтру", () => {
    const plan = R.regressPlan(["apps/api/src/orderTotal.ts", "apps/web/cartTotal.vue"], REPO);
    assert.equal(plan.length, 2);
    assert.equal(plan[1].input, "cart.spec.ts");
    assert.equal(plan[0].task, "api-test");
    assert.equal(plan[0].input, "orders\\.spec\\.ts");
    assert.match(plan[0].why, /ключи: orderTotal/);
    assert.deepEqual(R.regressPlan(["README.md"], REPO), []);
    assert.deepEqual(R.regressPlan(["apps/api/__tests__/users.spec.ts"], REPO).map((x) => x.input), ["users\\.spec\\.ts"], "правленная спека задета сама");
});

test("соседи регресса — только спеки: файл тестовых данных в __tests__/fixtures не берётся (случай Т5: sample-runner.ts)", () => {
    const plan = R.regressPlan(["apps/api/src/orderTotal.ts", "apps/api/__tests__/fixtures/sheets/sample-runner.ts"], REPO);
    assert.deepEqual(plan.map((x) => x.input), ["orders\\.spec\\.ts"]);
    assert.ok(!R.areaSpecs(REPO, { paths: ["apps/api/**"] }).some((f) => /sample-runner/.test(f)));
});

test("покрытие ввода: тот же набор другой записью, шире по составу, регулярка шире", () => {
    assert.ok(R.jobCovers({ task: "api-test", input: "b|a" }, { task: "api-test", input: "a" }));
    assert.ok(R.jobCovers({ task: "api-test", input: "orders" }, { task: "api-test", input: "orders\\.spec\\.ts" }));
    assert.ok(!R.jobCovers({ task: "api-test", input: "a" }, { task: "api-test", input: "a|b" }));
    assert.ok(!R.jobCovers({ task: "web-test", input: "a" }, { task: "api-test", input: "a" }));
});

test("сужение: последний прогон задачи красный по коду — только упавшие спеки; по связи, зелёный, без спек — нет", () => {
    const J = (id, status, o = {}) => ({ id, tree: "s1", task: "api-test", input: "x", status, endedAt: Number(id.slice(1)), ...o });
    const fails = { j1: ["__tests__/b.spec.ts", "__tests__/a.spec.ts"], j3: ["__tests__/c.spec.ts"] };
    const f = (id) => fails[id] || [];
    assert.deepEqual(R.narrowRedRun("s1", "api-test", { jobs: [J("j1", "fail")], fails: f }), {
        task: "api-test",
        input: "a\\.spec\\.ts|b\\.spec\\.ts",
        specs: ["__tests__/a.spec.ts", "__tests__/b.spec.ts"],
        from: "j1",
    });
    assert.equal(R.narrowRedRun("s1", "api-test", { jobs: [J("j1", "fail"), J("j2", "ok")], fails: f }), null, "последний — зелёный");
    assert.equal(R.narrowRedRun("s1", "api-test", { jobs: [J("j3", "fail", { summary: "Timeout, server build1 not responding" })], fails: f }), null, "красное по связи");
    assert.equal(R.narrowRedRun("s1", "api-test", { jobs: [J("j4", "fail")], fails: f }), null, "без упавших спек");
    assert.equal(R.narrowRedRun("s1", "web-test", { jobs: [{ ...J("j1", "fail"), task: "web-test" }], fails: f }), null, "vitest: ввод из спек не строится");
});

test("упавшие спеки прошли позже на нынешнем коде — да; на другом коде или раньше падения — нет", () => {
    const f = "__tests__/a.spec.ts",
        hist = {
            [f]: [
                { ok: false, at: 100, code: "s1:fpA" },
                { ok: true, at: 200, code: "s1:fpA" },
            ],
            g: [{ ok: true, at: 50, code: "s1:fpA" }],
            h: [{ ok: true, at: 300, code: "s1:fpB" }],
        };
    assert.equal(R.specsPassedSince([f], "s1", "fpA", 150, hist), true);
    assert.equal(R.specsPassedSince([f, "g"], "s1", "fpA", 150, hist), false, "g прошла до падения");
    assert.equal(R.specsPassedSince(["h"], "s1", "fpA", 150, hist), false, "h прошла на другом коде");
    assert.equal(R.specsPassedSince([], "s1", "fpA", 0, hist), false);
});

test("SIGTERM воркера и heap out of memory — сбой окружения, а не красный кода (BL-0021)", () => {
    for (const s of ["Worker SIGTERM", "JavaScript heap out of memory", "FATAL ERROR: Reached heap limit"])
        assert.equal(R.realFail({ status: "fail", task: "lint", summary: s }), false, s);
    assert.equal(R.realFail({ status: "fail", task: "lint", summary: "expect(received).toBe(1)" }), true, "обычное падение — код");
});

test("прогон спек задачи: с вводом-регуляркой — имена, без ввода из спек — null", () => {
    assert.deepEqual(R.suiteRunArgs("api-test", ["a.spec.ts", "b.spec.ts"]), { task: "api-test", input: "a\\.spec\\.ts|b\\.spec\\.ts" });
    assert.equal(R.suiteRunArgs("web-test", ["a.spec.ts"]), null);
    assert.deepEqual(R.suiteRunArgs("lint", []), { task: "lint", input: "" });
    assert.deepEqual(R.namesOfInput("api-test", "a\\.spec\\.ts|b\\.spec\\.ts"), ["a.spec.ts", "b.spec.ts"]);
    assert.equal(R.namesOfInput("api-test", "orders"), null);
});

test("скрытый сосед по цепочке импортов и циклу, выбор автопоезда совпадает с планом", async () => {
    put("apps/api/src/a.ts", "export {x} from './b.js'");
    put("apps/api/src/b.ts", "import './a'; export {x} from './deep/index'");
    put("apps/api/src/deep/index.ts", "export const x = 1");
    put("apps/api/__tests__/cycle.spec.ts", "const a = require('../src/a')");
    const files = ["apps/api/src/deep/index.ts"];
    const plan = R.regressPlan(files, REPO);
    assert.deepEqual(plan.map(x => x.input), ["cycle\\.spec\\.ts"]);
    assert.match(plan[0].why, /по импортам 1/);
    const bg = R.regressForTree(files, REPO, "first");
    assert.equal(bg, R.regressForTree(files, REPO, "first"));
    assert.deepEqual(await bg, plan);
    put("apps/api/__tests__/late.spec.ts", "import('../src/a')");
    const next = await R.regressForTree(files, REPO, "second");
    assert.match(next[0].input, /late/);
});

test("нет привязки — вся область частями, даже когда соседей больше 120", () => {
    for (let i=0; i<125; i++) put("apps/api/__tests__/many" + i + ".spec.ts", "it('ok')");
    const plan = R.regressPlan(["apps/api/src/unknown.ts"],REPO);
    assert.ok(plan.length > 4);
    assert.ok(plan.every(x => x.task === "api-test" && x.input && x.why.includes("расширено")));
    assert.equal(plan.flatMap(x => x.input.split("|")).filter(x=>x.startsWith("many")).length,125);
    const cross = R.regressPlan(["packages/core/base.ts"],REPO);
    assert.ok(cross.some(x => x.task === "web-test" && x.input === "cart.spec.ts"));
});

test("Vitest получает соседей с алиасом без сценариев браузерной приёмки", async () => {
    put("apps/web/src/menu.vue", "export default {}");
    put("apps/web/tests/panel.spec.ts", "import Menu from '@/menu.vue'");
    put("apps/web/tests/e2e/browser.spec.ts", "import Menu from '@/menu.vue'");
    const plan = await R.regressForTree(["apps/web/src/menu.vue"], REPO, "menu");
    assert.deepEqual(plan.map(x => x.input), ["panel.spec.ts"]);
    assert.match(plan[0].why, /по импортам 1/);
    const wide = R.regressPlan(["packages/core/another.ts"], REPO);
    assert.ok(!wide.some(x => x.input.includes("browser")));
});

test("Git учитывает удалённые пути, обе стороны переименования и новые файлы до коммита", async t => {
    const { execFileSync } = await import("node:child_process");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "impact-git-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    git("init", "-q", "-b", "staging");
    git("config", "user.email", "test@example.org");
    git("config", "user.name", "test");
    const file = f => path.join(dir, "apps/api", f);
    fs.mkdirSync(file("src"), { recursive: true });
    fs.writeFileSync(file("src/old.ts"), "export const x = 1");
    fs.writeFileSync(file("src/deleted.ts"), "export const y = 2");
    fs.writeFileSync(file("use.spec.ts"), "import './src/old'; import './src/deleted'; import './src/new'; import './src/ещё файл'");
    git("add", ".");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "work");
    git("mv", "apps/api/src/old.ts", "apps/api/src/new.ts");
    fs.unlinkSync(file("src/deleted.ts"));
    fs.writeFileSync(file("src/ещё файл.ts"), "export const z = 3");
    const files = await R.touchedFiles(dir);
    assert.deepEqual(files.sort(), ["deleted", "new", "old", "ещё файл"].map(f => "apps/api/src/" + f + ".ts"));
    const plan = await R.regressForTree(files, dir, "uncommitted");
    assert.deepEqual(plan.map(x => x.input), ["use\\.spec\\.ts"]);
    assert.ok(!plan[0].why.includes("расширено"));
    git("branch", "-D", "staging");
    await assert.rejects(R.touchedFiles(dir), /база регресса/);
});

test("регресс HTTP — точный выбор, расширение при неизвестном пути, полный набор для сквозной правки", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-http-plan-"));
    t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
    const route = "apps/api/src/api/orders/list/route.ts";
    for (const [file,text] of [[route,"export const GET = list"],["apps/api/a.spec.ts",'api.get("/orders/list")'],["apps/api/b.spec.ts",'api.get("/other")']]) {
        fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
        fs.writeFileSync(path.join(dir,file),text);
    }
    const plan = R.regressPlan([route],dir);
    assert.equal(plan[0].input,"a\\.spec\\.ts");
    assert.match(plan[0].why,/по HTTP 1/);
    for (const files of [[route,"apps/api/src/unknown.ts"],[route,"packages/shared/index.ts"]]) {
        const wide = R.regressPlan(files,dir);
        assert.equal(wide[0].input,"a\\.spec\\.ts|b\\.spec\\.ts");
        assert.match(wide[0].why,/расширено до области/);
    }
});

test("исключения регресса действуют при расширении и повторе, но исходные файлы доступны", async t => {
    const { PROJECT } = await import("../slots.mjs");
    const task = PROJECT.tasks["api-test"];
    const orig = task.regressExclude;
    t.after(() => { if (orig) task.regressExclude = orig; else delete task.regressExclude; });
    task.regressExclude = ["**/__tests__/e2e/**"];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-exclude-"));
    t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
    const route = "apps/api/src/api/orders/list/route.ts";
    for (const [file,text] of [[route,"export const GET = list"],["apps/api/a.spec.ts",'api.get("/orders/list")'],["apps/api/__tests__/e2e/b.spec.ts",'api.get("/orders/list")']]) {
        fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
        fs.writeFileSync(path.join(dir,file),text);
    }
    for (const files of [[route],[route,"packages/shared/index.ts"]]) {
        const plan = R.regressPlan(files,dir);
        assert.equal(plan[0].input,"a\\.spec\\.ts");
        assert.match(plan[0].why,/исключено по настройкам 1/);
    }
    assert.equal(R.areaSpecs(dir,{paths:["apps/api/**"]}).length,2);
    const jobs = [{id:"j1",task:"api-test",tree:"s1",status:"fail"}];
    const fails = () => ["__tests__/e2e/b.spec.ts","a.spec.ts"];
    assert.deepEqual(R.narrowRedRun("s1","api-test",{jobs,fails}).specs,["a.spec.ts"]);
});

test("поднятие версии в корне, приложении и общем пакете сохраняет узкий регресс", async t => {
    const {execFileSync} = await import("node:child_process");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"scope-manifest-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const git = (...args)=>execFileSync("git",args,{cwd:dir,stdio:"pipe"});
    const write = (f,s)=>{
        fs.mkdirSync(path.dirname(path.join(dir,f)),{recursive:true});
        fs.writeFileSync(path.join(dir,f),s);
    };
    git("init","-q","-b","staging");
    const files = ["package.json","apps/api/package.json","packages/core/package.json"];
    for (const f of files) write(f,'{"version":"1.0.0"}');
    write("apps/api/src/auth.ts","export const x = 1");
    write("apps/api/auth.spec.ts","import './src/auth'");
    write("apps/api/other.spec.ts","it('other')");
    write("apps/web/web.spec.ts","it('web')");
    git("add",".");
    git("-c","user.name=Test","-c","user.email=test@example.org","commit","-qm","init");
    for (const f of files) write(f,'{"version":"1.0.1"}');
    assert.deepEqual(R.regressPlan(files,dir),[]);
    // На macOS временная папка может открываться через /var → /private/var.
    const alias = path.join(REPO,"manifest-root");
    fs.symlinkSync(dir,alias,process.platform==="win32" ? "junction" : "dir");
    t.after(()=>fs.rmSync(alias,{force:true}));
    assert.deepEqual(R.regressPlan(files,alias),[]);
    const api = "apps/api/src/auth.ts";
    const p = await R.regressForTree([...files,api],dir,"new",{base:git("rev-parse","HEAD").toString().trim()});
    assert.deepEqual(p.map(x=>x.input),["auth\\.spec\\.ts"]);
    write(files[1],'{"version":"1.0.1","dependencies":{"db":"2"}}');
    assert.match(R.regressPlan(files,dir)[0].input,/other/);
    write(files[2],"{");
    assert.ok(R.regressPlan(files,dir).some(x=>x.task==="web-test"));
    assert.ok(R.regressPlan(["pnpm-lock.yaml"],dir).some(x=>x.task==="web-test"));
});

test("точечная связь общего модуля не скрывает неизвестный путь или обязательную спеку", async t => {
    const {PROJECT_HOOKS} = await import("./tasks.mjs");
    const old = PROJECT_HOOKS.regressionScope;
    t.after(()=>{PROJECT_HOOKS.regressionScope=old;});
    const shared = "packages/core/auth.ts";
    const rule = {task:"api-test",marker:/userName/,reason:"учётные записи"};
    PROJECT_HOOKS.regressionScope = ({file})=>file===shared ? rule : null;
    const plan = R.regressPlan([shared],REPO);
    assert.deepEqual(plan.map(x=>x.input),["users\\.spec\\.ts"]);
    assert.match(plan[0].why,/учётные записи/);
    assert.match(R.regressPlan([shared,"apps/api/__tests__/orders.spec.ts"],REPO)[0].input,/orders/);
    assert.ok(R.regressPlan([shared,"packages/unknown/helper.ts"],REPO).some(x=>x.task==="web-test"));
    rule.marker=/missingXYZ/;
    assert.ok(R.regressPlan([shared],REPO).some(x=>x.task==="web-test"));
});

test("Vitest с поддержкой списка группирует больше 25 соседей, оставляя посторонние файлы", async t => {
    const {setVitestFilters}=await import("./parsers.mjs");
    setVitestFilters(id=>id==="web-test");
    t.after(()=>setVitestFilters(null));
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"scope-vitest-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    fs.mkdirSync(path.join(dir,"apps/web"),{recursive:true});
    for(let i=0;i<32;i++) fs.writeFileSync(path.join(dir,"apps/web",i+".spec.ts"),i<31 ? "import './core'" : "it('other')");
    const plan=R.regressPlan(["apps/web/core.ts"],dir);
    assert.equal(plan.length,2);
    const names=plan.flatMap(x=>R.namesOfInput(x.task,x.input));
    assert.equal(new Set(names).size,31);
    assert.ok(!names.includes("31.spec.ts"));
});

test("зачёт полного прогона для фильтра требует тот же снимок, путь и отсутствие позднего провала",()=>{
    const t={key:"tree",fp:"fp"};
    const it={fullSource:{task:"all",root:"app",files:["app/a/x.spec.ts"]}};
    const file="x.spec.ts";
    const job={id:"j1",tree:"tree",fpStart:"fp",fpEnd:"fp",endedAt:5,code:0,status:"ok"};
    const L=new Map([[R.suiteKey("all",file),{spec:"a/x.spec.ts",job,ok:true}]]);
    assert.equal(R.fullResult(t,it,L,file).job,"j1");
    assert.equal(R.fullResult({...t,fp:"other"},it,L,file),null);
    assert.equal(R.fullResult(t,it,L,file,{job:{endedAt:6},ok:false}),null);
    job.fpStart="other";
    assert.equal(R.fullResult(t,it,L,file),null);
    job.fpStart="fp";
    it.fullSource.files.push("app/b/x.spec.ts");
    assert.equal(R.fullResult(t,it,L,file),null);
    it.fullSource.files.shift();
    assert.equal(R.fullResult(t,it,L,file),null);
});
