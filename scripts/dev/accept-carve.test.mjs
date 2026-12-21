// Приёмка: каталог спек приёмки (accept.specGlob) вырезается из запретов области слота — тест своей волны слот
// пишет и вне своей области, остальное в той папке ему по-прежнему закрыто.
import { test } from "node:test";
import assert from "node:assert/strict";
import { carveSpecDir, specDirOf, slotPolicy } from "./areas.mjs";

const tree = {
    "apps/web": [{ name: "pages", dir: true }, { name: "tests", dir: true }, { name: "nuxt.config.ts", dir: false }],
    "apps/web/tests": [{ name: "unit", dir: true }, { name: "acc", dir: true }],
};
const list = (rel) => tree[rel] || [];

test("статическая часть шаблона спек", () => {
    assert.equal(specDirOf("apps/web/tests/acc/*.accept*.spec.ts"), "apps/web/tests/acc");
    assert.equal(specDirOf("/e2e/acceptance/**/*.spec.ts"), "e2e/acceptance");
    assert.equal(specDirOf("tests/acc/one.spec.ts"), "tests/acc");
});

test("запрет папки, накрывающий каталог спек, раскрывается в запреты соседей", () => {
    const out = carveSpecDir(["/apps/web/**", "/apps/landing/**"], "apps/web/tests/acc", list);
    assert.deepEqual(out, ["/apps/web/pages/**", "/apps/web/nuxt.config.ts", "/apps/web/tests/unit/**", "/apps/landing/**"]);
    assert.ok(!out.some((g) => g.includes("/acc")), "каталог спек открыт");
});

test("запрет, не накрывающий каталог спек, не меняется; запрет ровно каталога спек снимается", () => {
    assert.deepEqual(carveSpecDir(["/apps/api/**"], "apps/web/tests/acc", list), ["/apps/api/**"]);
    assert.deepEqual(carveSpecDir(["/apps/web/tests/acc/**", "/x/**"], "apps/web/tests/acc", list), ["/x/**"]);
    assert.deepEqual(carveSpecDir(["/apps/web/**"], "", list), ["/apps/web/**"]);
});

test("точечное разрешение файла сохраняет соседей и запреты слота", () => {
    const project = { areas: { api: { denyEdit:["apps/web/**"] } }, deny: {edit: ["/private/**"]} };
    const ls = (_, dir) => dir === "" ? [{name:"apps",dir:true}] : dir === "apps" ? [{name:"web",dir:true}] : list(dir);
    const rec = { area:"api", allowEdit:["/apps/web/nuxt.config.ts"] };
    const policy = slotPolicy(rec,project,ls);
    assert.deepEqual(policy.editDeny, ["/apps/web/pages/**","/apps/web/tests/**"]);
    assert.deepEqual(policy.dropEdit, ["/apps/web/**"]);
    assert.deepEqual(policy.deny.edit, ["/private/**"]);
    assert.ok(slotPolicy({...rec,deny:["/apps/web/**"]},project,ls).editDeny.includes("/apps/web/**"));
    assert.deepEqual(slotPolicy({...rec,readOnly:true},project,ls).editDeny, ["/**"]);
    for (const file of ["missing.ts", "pages", "../web/nuxt.config.ts", "*.ts"])
        assert.deepEqual(slotPolicy({...rec,allowEdit:["/apps/web/"+file]},project,ls).editDeny, ["/apps/web/**"]);
});
