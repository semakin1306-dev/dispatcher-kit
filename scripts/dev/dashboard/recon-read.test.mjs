import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { literalRead } from "./recon-read.mjs"

test("разведка: только простое чтение локального исходника, без подстановок, ссылок и опций запуска", t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"recon-")))
  t.after(() => fs.rmSync(root,{recursive:true,force:true}))
  for (const name of ["a.ts","b.md","[slug].vue",".env.ts"]) fs.writeFileSync(path.join(root,name),"x")
  if (process.platform !== "win32") fs.symlinkSync(path.join(root,"a.ts"),path.join(root,"alias.ts"))
  for (const cmd of ["cat -n a.ts b.md","/bin/bash -lc 'cat b.md'", "rg -n foo a.ts", "head -n 40 a.ts", "cat '[slug].vue'"])
    assert.equal(literalRead(root,cmd),true,cmd)
  for (const cmd of ["cat alias.ts","cat a.ts\npwd","cat .env.ts","cat /a.ts","cat ../a.ts","cat a.ts; ls","cat a.ts > b.md",
    "cat [slug].vue","cat $(pwd)","rg -n --pre a.ts","cat a.ts | sh","cat a.ts && pwd","cat missing.ts","tail -f a.ts","cat .git/a.md"])
    assert.equal(literalRead(root,cmd),false,cmd)
})
