import test from "node:test"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {publicTestCertificate} from "./sandbox.mjs"

test("Только один открытый тестовый сертификат с закреплённой контрольной суммой",()=>{
  const hash=b=>createHash("sha256").update(b).digest("hex")
  const cert=Buffer.from("-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----\n")
  assert.equal(publicTestCertificate(cert,hash(cert)),true)
  assert.equal(publicTestCertificate(cert,hash("другая версия")),false)
  for(const other of [Buffer.concat([cert,cert]),Buffer.from(cert.toString().replaceAll("CERTIFICATE","PRIVATE KEY")),Buffer.from("данные")])
    assert.equal(publicTestCertificate(other,hash(other)),false)
})
