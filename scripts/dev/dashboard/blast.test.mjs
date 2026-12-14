// blast.test.mjs — радиус правки волны: области, файлы, сквозной пакет и выбор полного набора сьютов.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLAST_CROSS, blastRadius, blastText, globHit } from "./blast.mjs";

const areas = {
    api: { id: "api", paths: ["services/api/**"], tasks: ["api-test", "api-int"] },
    web: { id: "web", paths: ["apps/web/**"], tasks: ["web-test"] },
    admin: { id: "admin", paths: ["apps/admin/**"], tasks: ["admin-test"] },
    pkg: { id: "pkg", paths: ["packages/**"], tasks: ["pkg-test"] },
    crm: { id: "crm", paths: ["services/crm/**"], tasks: ["crm-test"] },
};

test("glob: ** и * совпадают по путям, а не по подстроке", () => {
    assert.equal(globHit("packages/ui/src/button.ts", "packages/**"), true);
    assert.equal(globHit("apps/api/src/x.ts", "apps/*/src/*.ts"), true);
    assert.equal(globHit("apps/api/test/x.ts", "apps/*/src/*.ts"), false);
    assert.equal(globHit("packages-x/a.ts", "packages/**"), false);
});

test("узкая правка одной области — сьюты этой области", () => {
    const b = blastRadius(["services/api/src/pay.ts", "services/api/src/pay.test.ts"], { areas });
    assert.equal(b.wide, false);
    assert.deepEqual(b.areas, ["api"]);
    assert.deepEqual(b.suites, ["api-test", "api-int"]);
    assert.match(blastText(b), /узкий радиус/);
});

test("пять областей — уже широко, сьюты всех областей", () => {
    const files = ["services/api/a.ts", "apps/web/b.ts", "apps/admin/c.ts", "packages/ui/d.ts", "services/crm/e.ts"];
    const b = blastRadius(files, { areas });
    assert.equal(b.wide, true);
    assert.match(b.why, /областей 5/);
    assert.deepEqual(b.suites, ["api-test", "api-int", "web-test", "admin-test", "pkg-test", "crm-test"]);
});

test("правка в packages/** — сквозная и без большого диффа", () => {
    const b = blastRadius(["packages/ui/src/button.ts"], { areas });
    assert.equal(b.wide, true);
    assert.match(b.why, /сквозной путь/);
    assert.deepEqual(b.cross, BLAST_CROSS);
});

test("порог файлов настраивается ключом проекта", () => {
    const files = Array.from({ length: 5 }, (_, i) => "services/api/src/f" + i + ".ts");
    assert.equal(blastRadius(files, { areas, limits: { files: 4 } }).wide, true);
    assert.equal(blastRadius(files, { areas, limits: { files: 5 } }).wide, false);
});
