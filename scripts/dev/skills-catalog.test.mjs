import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { catalogLine, installedText, skillCatalog, skillMeta, versionOf } from "./skills-catalog.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "skills-cat-"));

test("версия меняется от правки, мета читает frontmatter", () => {
    const text = "---\nname: demo\ndescription: Тестовый навык\n---\n\n# Demo\n";
    assert.equal(skillMeta(text).name, "demo");
    assert.equal(skillMeta(text).description, "Тестовый навык");
    assert.equal(skillMeta(text).lines, 7);
    assert.notEqual(versionOf(text), versionOf(text + "x"));
});

test("каталог: same / outdated / missing / foreign", () => {
    const src = tmp(), claude = tmp(), codex = tmp();
    fs.mkdirSync(path.join(src, "alpha"));
    fs.writeFileSync(path.join(src, "alpha", "SKILL.md"), "---\nname: alpha\ndescription: A\n---\nтело\n");
    fs.mkdirSync(path.join(claude, "alpha"), { recursive: true });
    fs.writeFileSync(path.join(claude, "alpha", "SKILL.md"), installedText(fs.readFileSync(path.join(src, "alpha", "SKILL.md"), "utf8")));
    fs.mkdirSync(path.join(codex, "alpha"), { recursive: true });
    fs.writeFileSync(path.join(codex, "alpha", "SKILL.md"), "чужой файл\n");
    const [a] = skillCatalog({ src, homes: { claude, codex } });
    assert.equal(a.name, "alpha");
    assert.equal(a.status.claude, "same");
    assert.equal(a.status.codex, "foreign");
    const [b] = skillCatalog({ src, runtimes: ["claude"], homes: { claude: tmp() } });
    assert.equal(b.status.claude, "missing");
    fs.writeFileSync(path.join(claude, "alpha", "SKILL.md"), installedText("старое"));
    assert.equal(skillCatalog({ src, runtimes: ["claude"], homes: { claude } })[0].status.claude, "outdated");
    assert.match(catalogLine(a), /alpha/);
});
