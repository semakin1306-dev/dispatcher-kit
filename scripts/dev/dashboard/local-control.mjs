// Управление локальным экземпляром: ответ API доказывает владение ключом из каталога данных.
import fs from "node:fs"
import path from "node:path"
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { writeJsonSync } from "./store.mjs"

const stateFile = (data, port) => path.join(data, "control-" + port + ".json")
const secretOf = /^[a-f0-9]{64}$/
const proof = (key, purpose) => createHmac("sha256", key).update(purpose).digest("hex")
export const identityOf = (key) => proof(key, "dispatcher:identity:v1")
export const stopProof = (key) => proof(key, "dispatcher:stop:v1")

export function sameProof(a, b) {
  return typeof a === "string" && typeof b === "string" && secretOf.test(a) && secretOf.test(b)
    && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"))
}

export function publishLocalControl(data, port) {
  const key = randomBytes(32).toString("hex"), file = stateFile(data, port)
  fs.mkdirSync(data, { recursive: true })
  writeJsonSync(file, { key, pid: process.pid }, { mode: 0o600 })
  return key
}

export async function verifiedLocalControl(data, port) {
  try {
    const file = stateFile(data, port), stat = fs.lstatSync(file)
    if (!stat.isFile() || (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()))) return null
    const { key, pid } = JSON.parse(fs.readFileSync(file, "utf8"))
    if (typeof key !== "string" || !secretOf.test(key) || !Number.isSafeInteger(pid) || pid <= 0) return null
    const base = "http://127.0.0.1:" + port
    const r = await fetch(base + "/api/local-control/identity", { redirect: "error", signal: AbortSignal.timeout(1200) })
    if (!r.ok) return null
    const body = await r.json()
    return sameProof(body.proof, identityOf(key)) && body.pid === pid ? { base, key, pid } : null
  } catch { return null }
}

export async function askLocalStop(instance) {
  const r = await fetch(instance.base + "/api/local-control/stop", {
    method: "POST", headers: { "x-dispatcher-stop": stopProof(instance.key) },
    redirect: "error", signal: AbortSignal.timeout(3000),
  })
  if (r.status === 409) return false
  if (!r.ok) throw new Error("проверенный экземпляр не подтвердил остановку")
  const body = await r.json()
  if (!sameProof(body.proof, identityOf(instance.key))) throw new Error("ответил другой экземпляр")
  return true
}
