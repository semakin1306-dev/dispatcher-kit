import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {ensurePackages,packageCheck,packageReadiness} from "./build-packages.mjs";

function workspace(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"package-build-"));
    t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
    const project = {
        tasks:{build:{},guard:{},test:{},typecheck:{}},
        slotPrepare:[{when:"always",run:"install"},{when:"build",run:"compile"}]
    };
    const write = (file,body="export {}",age=1) => {
        const abs = path.join(dir,file);
        fs.mkdirSync(path.dirname(abs),{recursive:true});
        fs.writeFileSync(abs,typeof body==="string"?body:JSON.stringify(body));
        const when = new Date(Date.now()-age*10000);
        fs.utimesSync(abs,when,when);
    };
    const manifest = {scripts:{build:"tsc"},exports:{".":{require:"./dist/index.js",types:"./dist/index.d.ts"},"./src":"./src/index.ts"}};
    const pkg = "packages/sample/";
    write("package.json",{workspaces:["packages/*"]},10);
    write(pkg+"package.json",manifest,10);
    write(pkg+"src/index.ts","export const x = 1",5);
    const emit = () => {
        write(pkg+"dist/index.js");
        write(pkg+"dist/index.d.ts");
    };
    return {dir,write,emit,pkg,manifest,project,check:()=>packageReadiness({dir,project})};
}

test("проверяются только рабочие пакеты с декларированными выходами и доверенной командой",async t => {
    const {write,emit,manifest,project,check} = workspace(t);
    write("pnpm-workspace.yaml","packages:\n  - 'packages/*' # пакет\n  - '!packages/skip'\nsettings:\n  - 'foreign/*'\n");
    for (const where of ["packages/skip","packages/sample/template","foreign/other","node_modules/demo"])
        write(where+"/package.json",manifest);
    for (const task of ["guard","test","typecheck","build"]) assert.ok(packageCheck(task,project));
    assert.equal(packageCheck("merge",project),false);
    assert.equal((await check()).issues.length,2);
    emit();
    assert.deepEqual(await check(),{ready:true,packages:1,issues:[]});
    project.slotPrepare = [];
    assert.equal(packageCheck("typecheck",project),false);
});

test("инкрементальная сборка проверяет выход каждого изменившегося модуля и исключения tsconfig", async t => {
    const {write,emit,check,pkg} = workspace(t);
    write(pkg+"tsconfig.json",{compilerOptions:{outDir:"dist",rootDir:"src",declaration:true},include:["src/**/*"],exclude:["**/*.spec.ts"]},10);
    emit();
    write(pkg+"src/part.ts","export const value = 2",0.5);
    write(pkg+"src/part.spec.ts","",0);
    assert.equal((await check()).issues.length,2);
    write(pkg+"dist/part.js","export {}",0);
    write(pkg+"dist/part.d.ts","export {}",0);
    assert.equal((await check()).ready,true);
    write(pkg+"dist/part.d.ts","",0);
    assert.match((await check()).issues[0],/part\.d\.ts.*пуст/);
});

test("несколько одновременных проверок дожидаются одной сборки папки без установки зависимостей",async t => {
    const {dir,emit,project} = workspace(t);
    const calls = [];
    const run = async step => {
        calls.push(step);
        emit();
        return 0;
    };
    const check = () => ensurePackages({dir,project,run});
    const result = await Promise.all([check(),check(),check()]);
    assert.ok(result.every(x=>x.ready && x.built));
    assert.equal((await check()).built,undefined);
    assert.deepEqual(calls,[{cwd:dir,text:"compile",show:"compile"}]);
});

test("пустая досборка, отмена и ошибка команды останавливают проверку без цикла", async t => {
    const {dir,project} = workspace(t);
    let count = 0;
    const run = async () => ++count === 1 ? 0 : 17;
    await assert.rejects(ensurePackages({dir,project,run}),/После сборки/);
    await assert.rejects(ensurePackages({dir,project,run,cancelled:()=>true}),/отменена/);
    await assert.rejects(ensurePackages({dir,project,run}),/код 17/);
    assert.equal(count,2);
});

test("опасные пути из изменённого манифеста не читаются и не инициируют команды",async t => {
    const {dir,write,manifest,project,pkg} = workspace(t);
    write(pkg+"package.json",{...manifest,main:"dist/../../index.js"});
    await assert.rejects(ensurePackages({dir,project,run:()=>assert.fail()}),/неверный путь/);
});
