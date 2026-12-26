import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { expandScope, readScope, saveScope } from "./plan-scope.mjs"
import { validateProject } from "../project.mjs"

const wave = "WV-0001"
const plan = "Заголовок\n```dispatcher-scope WV-0001\n[\"src/[id]/page.ts\"]\n```\nКонец"
const link = (when,add) => ({when:[when],add,reason:"Только запись реестра"})
const rules = [link("src/**/*.ts","registry.json"),link("registry.json","contract.json"),link("contract.json","registry.json")]
const project = {scopeDependencies:rules,deny:{edit:[],read:[]},areas:{},protected:[]}
test("связи до неподвижной точки, без дублей и изменения соседнего текста",()=>{
  const {text,added} = expandScope(plan,wave,project)
  assert.equal(added.length,2)
  assert.deepEqual(readScope(text,wave).allowed,["src/[id]/page.ts","registry.json","contract.json"])
  assert.equal(expandScope(text,wave,project).text,text)
  assert.ok(text.endsWith("\nКонец"))
  assert.equal(expandScope("без списка",wave,project).text,"без списка")
  assert.equal(expandScope(plan.replace(".ts",".css"),wave,project).text,plan.replace(".ts",".css"))
  assert.throws(()=>expandScope(plan,"WV-0002",project))
})
test("правила не снимают запреты и не выдают каталоги",()=>{
  assert.throws(()=>expandScope(plan,wave,{...project,protected:["contract.json"]}),/закрыт/)
  assert.throws(()=>expandScope(plan,wave,{...project,areas:{web:{denyEdit:["*.json"]}}},"web"),/закрыт/)
  for (const add of ["../out","/etc/file","**","a/../b",".git/config","C:\\test"]) {
    const {errors} = validateProject({scopeDependencies:[link("src/*",add)]})
    assert.match(JSON.stringify(errors),/scopeDependencies/)
  }
})
test("предпросмотр без записи, сохранение в CRLF и защита правок планировщика",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"scope-"))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file=path.join(dir,wave+"-plan.md"),src=plan.replaceAll("\n","\r\n")
  fs.writeFileSync(file,src)
  const expanded=expandScope(src,wave,project)
  assert.equal(fs.readFileSync(file,"utf8"),src)
  saveScope(file,src,expanded,wave)
  assert.equal(fs.readFileSync(file,"utf8"),expanded.text)
  assert.doesNotMatch(expanded.text,/(?<!\r)\n/)
  assert.throws(()=>saveScope(file,src,expanded,wave),/актуальность/)
})
