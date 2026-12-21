import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {digest} from "./review-session.mjs"
import {confirmedFixture} from "./evidence.mjs"
import {xray} from "./xray.mjs"

test("демо-фикстура действительна только на той же строке в базе и проверенном файле",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"fixture-"))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const git=(...args)=>execFileSync("git",args,{cwd:root})
  git("init","-q")
  const file="demo.ts",line="const secret = 'synthetic'",pin={file,line:1,sha256:digest(line)}
  const write=s=>fs.writeFileSync(path.join(root,file),s+"\n")
  write(line)
  git("add",file)
  git("-c","user.name=test","-c","user.email=test@example.org","commit","-qm","base")
  write(line+"\n"+line)
  const scan=await xray(root,[file])
  const match=await confirmedFixture(root,"HEAD",scan,pin)
  assert.equal(match?.line,1)
  assert.deepEqual(scan.issues.filter(x=>x!==match).map(x=>x.line),[2])
  for(const p of [null,{...pin,line:2},{...pin,file:"other.ts"},{...pin,sha256:digest("other")}])
    assert.equal(await confirmedFixture(root,"HEAD",scan,p),null)
  write(line.replace("synthetic","different"))
  assert.equal(await confirmedFixture(root,"HEAD",scan,pin),null)
  assert.equal(await confirmedFixture(root,"HEAD",await xray(root,[file]),pin),null)
})
