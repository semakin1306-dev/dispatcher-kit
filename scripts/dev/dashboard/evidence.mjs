import { gatePassed } from "./flash-review.mjs"
import { acceptanceGaps } from "./accept-proof.mjs"
import { syncedReview } from "./synced-review.mjs";
import fs from "node:fs"
import path from "node:path"
import { protect, liveId, changedFiles, scopeCheck, guardedPath, proofSnapshot } from "./audit-tree.mjs"
import { digest } from "./review-session.mjs"
import { slotPolicy } from "../areas.mjs"
import { git } from "./git.mjs"
import { PROJECT_HOOKS, TASKS } from "./tasks.mjs"
import { PROJECT } from "../slots.mjs"
import { waveChecks } from "./wave-manifest.mjs"
import { criteriaBody, parseChecklist } from "./accept-rules.mjs"
import { writeAtomicSync } from "./store.mjs"
import { xray, summary, scanPatch } from "./xray.mjs"

function proofLinks(plan) {
  const rows = [...plan.matchAll(/^```dispatcher-proof[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)]
  if (rows.length !== (plan.match(/^```dispatcher-proof/gm) || []).length || rows.length > 1) throw Error("Проверьте блок dispatcher-proof")
  const links = rows.length ? JSON.parse(rows[0][1]) : []
  if (!Array.isArray(links)) throw Error("В dispatcher-proof нужен список")
  return links
}

// Разовые запросы остаются в оценке станции. Для строгого отчёта берём реестр и текущий план.
export function proofNeeds(plan,t) {
  let tests = t.presets || []
  if (/^```dispatcher-(wave|checks)/m.test(plan)) {
    const after = t.train ? t.wagons?.find(w => w.wave === t.wagon)?.after : t.after
    tests = waveChecks(plan,t.wagon || t.wave,PROJECT.tasks,tests.filter(p => !p.extra),t.train ? t.trainArea : t.area,after,true)
  }
  if (!tests.length) tests = PROJECT.stations.tests.filter(id => TASKS[id] && !TASKS[id].input).map(task => ({task}))
  const required = [...PROJECT.stations.beforeBuild,...PROJECT.stations.guards,...(t.buildNeeded ? ["build"] : [])]
  return [...tests.map(({task,input}) => ({task,input})),...required.map(task => ({task}))]
}

// Правило включает команду и версию внешней обвязки. Без явного правила требуется полный снимок.
export function proofRule(task,input = "") {
  const policy = PROJECT_HOOKS.proofInputs?.({task,input})
  if (!policy?.version || !Array.isArray(policy.exclude) || !policy.exclude.length ||
      policy.exclude.some(x => typeof x !== "string" || !x.trim()) || !TASKS[task]) return null
  return {exclude:policy.exclude,rule:digest(JSON.stringify([task,input,policy,TASKS[task]]))}
}

export async function proofState(dir,needs) {
  const entries = needs.map(({task,input}) => proofRule(task,input)).filter(Boolean)
  return proofSnapshot(dir,entries)
}

function scopedReceipt(j, task, input, inputs) {
  if (!inputs || (j?.runOn && j.runOn !== "local") || j?.splitParent || !j?.factoryStart || j.factoryStart !== j.factoryEnd || !j.fpStart || j.fpStart !== j.fpEnd) return false
  const p = proofRule(task,input)
  const before = p && j.proofInputsStart?.[p.rule]
  return !!before && before === j.proofInputsEnd?.[p.rule] && before === inputs[p.rule]
}

// Общий прогон не заменяет точную запись, которую потом потребует receipts.
export function proofChecks(plan,t,jobs,needs = [],audited = null) {
  // Отпечаток кода пропускает документы. Для доказательств учитываем и последний
  // известный полный снимок слота. Перед вливом attest сверяет его с диском заново.
  const wave = (t.wagon || t.wave).toUpperCase()
  const latest = jobs.findLast(j => j.tree === t.key && j.fpEnd === t.fp &&
    ((j.factoryWave === wave && j.factoryEnd) || (j.task === "review" && j.audit?.complete && j.audit.content)))
  const content = audited?.content || latest?.factoryEnd || latest?.audit?.content
  const checks = []
  for (const link of [...proofLinks(plan),...needs]) {
    const task = link?.task, input = link?.input ?? ""
    const matches = p => p.task === task && (p.input || "") === input
    if (!(t.presets.some(matches) || needs.some(matches)) || checks.some(matches)) continue
    const j = jobs.findLast(j => j.tree === t.key && matches(j))
    const current = !!t.fp && j?.fpStart === t.fp && j.fpEnd === t.fp
    const inputs = audited?.proofInputs || (latest?.factoryEnd === content && latest?.proofInputsEnd)
    const scoped = scopedReceipt(j,task,input,inputs)
    const valid = j?.factoryWave === wave && (current || scoped) &&
        !j.cancelled && !j.envFail && !j.infra && !j.dry && !j.skipped && !j.force && !j.quarantine
    const exact = j?.factoryStart && j.factoryEnd === j.factoryStart && j.factoryEnd === content
    const ok = valid && j.status === "ok" && j.code === 0 && (exact || scoped) && j.factoryLog?.chars && j.factoryLog.hash
    checks.push({task,input,state:ok ? "ok" : valid && j.status === "fail" ? "fail" : "none",...(ok && scoped && !exact ? {reused:j.id} : {})})
  }
  return checks
}

// Точный вход теста связываем с его файлом. Метка [i2] в соседней волне ничего не доказывает.
function testPath(input) {
  return typeof input === "string" && /^[\w./@-]+\.(?:spec|test)\.[a-z]+$/i.test(input) ? input : ""
}
const suffix = (file,input) => file === input || file.endsWith("/"+input)

export async function planGaps(root,plan,wave) {
  const links = proofLinks(plan)
  const acceptance = acceptanceGaps(root,plan,wave,PROJECT.accept?.proofMap)
  if (!links.length) return acceptance
  const sources = new Set(links.map(x=>x?.file))
  const inputs = links.filter(x=>x?.id).map(x=>testPath(x.input))
  const select = file => sources.has(file) || inputs.some(input=> input ? suffix(file,input) : /(?:tests?|specs?|__tests__)\/|[._-](?:test|spec)\./i.test(file))
  const scan = await xray(root,[],"",select)
  const gaps = new Set()
  criteria(plan,wave,scan,gaps)
  return [...gaps,...acceptance]
}

export function criteria(plan,wave,scan,gaps=null) {
  const block = criteriaBody(plan,wave.toUpperCase())
  const {items,errors} = block ? parseChecklist("```checklist\n"+block+"\n```") : {items:[],errors:[]}
  if (errors.length || (block && !items.length) || (!block && /^```checklist/m.test(plan))) throw Error("Не удалось разобрать критерии волны")
  const links = proofLinks(plan)
  const seen = new Set()
  for (const x of links) {
    if (!x || typeof x.file !== "string" || !x.file || typeof x.task !== "string" || !x.task || typeof (x.input ?? "") !== "string")
      throw Error("В доказательстве нужны file и task")
    const row = scan.files.find(f => f.file === x.file)
    if (!row || (x.symbol && !row.symbols.some(([s]) => s === x.symbol))) {
      if (scan.skippedFiles?.some(f=>f.file===x.file)) throw Error("Не удалось проверить файл "+x.file)
      const reason = "Не найдено в коде — "+x.file+(x.symbol ? " · "+x.symbol : "")
      if (!gaps) throw Error(reason)
      gaps.add(reason)
    }
    if (x.id) {
      if (seen.has(x.id) || !items.some(y => y.id === x.id && y.how === "auto")) throw Error("Неверная связь критерия "+x.id)
      seen.add(x.id)
    }
  }
  for (const i of items.filter(i => i.how === "auto")) {
    if (!seen.has(i.id)) throw Error("Нужна связь dispatcher-proof для ["+i.id+"]")
    const input = testPath(links.find(x=>x.id===i.id)?.input)
    const tagged = input && scan.tagsByFile ? [...scan.tagsByFile].some(([file,ids])=>suffix(file,input) && ids.has(i.id)) : scan.tags[i.id]
    if (!tagged) {
      const reason = "Нужен тест с меткой ["+i.id+"]"+(input ? " в "+input : "")+" — "+i.todo+" → "+i.expect
      if (!gaps) throw Error(reason)
      gaps.add(reason)
    }
  }
  return {links,manual:items.filter(i => i.how === "manual").map(i => i.id)}
}

// Будущих файлов пока может не быть. Проверяем структуру связей и возможность
// назначить проверку. Содержимое и настоящие результаты проверит inspectWave.
export function checkProofPlan(plan,wave,presets,tasks=TASKS) {
  const {links}=criteria(plan,wave,{files:[],tags:{}},new Set())
  for (const x of links) {
    if (!Object.hasOwn(tasks,x.task) && x.task!=="build") throw Error("Неизвестная задача в dispatcher-proof — "+x.task)
    if (x.input && !presets.some(p=>p.task===x.task && p.input===x.input))
      throw Error("В проверках волны нет "+x.task+"="+x.input)
  }
}

export function receipts(key,jobs,needs,content,read,wave,inputs) {
  const result = []
  if (!needs.length) throw Error("Нет обязательного прогона для подтверждения результата")
  for (const {task,input="",id} of needs) {
    const j = jobs.findLast(j => j.tree === key && j.task === task && (j.input || "") === input)
    if (wave && j?.factoryWave !== wave.toUpperCase()) throw Error("Нет прогона для этой волны — "+task)
    const exact = j?.factoryStart === content && j?.factoryEnd === content
    const scoped = !exact && scopedReceipt(j,task,input,inputs)
    if (!j || j.status !== "ok" || j.code !== 0 || j.cancelled || j.envFail || j.infra || (!exact && !scoped) ||
        !j.fpStart || j.fpStart !== j.fpEnd || j.dry || j.skipped || j.force || j.quarantine)
      throw Error("Нет успешного прогона на текущем снимке — "+task+" "+input)
    const log = read(j.id)?.slice(0,j.factoryLog?.chars)
    if (!log?.trim() || log.length !== j.factoryLog?.chars || digest(log) !== j.factoryLog?.hash) throw Error("Нет проверенного журнала прогона "+j.id)
    if (id && !log.split("\n").some(s => s.includes("["+id+"]") && /^\s*(?:✓|✔|PASS\b|ok\s+\d+\b)/i.test(s) && !/\b(skip|todo|fail|skipped)\b/i.test(s)))
      throw Error("В журнале "+j.id+" нет успешной проверки ["+id+"]")
    result.push({task,input,id,job:j.id,log:digest(log),...(scoped ? {inputScope:proofRule(task,input).rule} : {})})
  }
  return result
}

// Для запроса ревьюеру передаём только проверенные записи. Итоговый влив по-прежнему требует полного комплекта.
export function reviewReceipts(t,plan,links,jobs,content,read,inputs) {
  const groups = new Map()
  for (const need of [...proofNeeds(plan,t),...links]) {
    const { task, input = "" } = need
    const key = JSON.stringify([task,input])
    if (groups.has(key) && !need.id) continue
    try {
      const [record] = receipts(t.key,jobs,[need],content,read,t.wagon || t.wave,inputs)
      if (!groups.has(key)) groups.set(key,{job:record.job,task,input,criteria:[],...(record.inputScope ? {sameInputs:true} : {})})
      const row = groups.get(key)
      if (record.id && !row.criteria.includes(record.id)) row.criteria.push(record.id)
    } catch { /* Отсутствующий или неподтверждённый результат не включаем. */ }
  }
  return [...groups.values()]
}

// Сверяем строку в базе и в проверенном снимке. Новые совпадения остаются блокирующими.
export async function confirmedFixture(root,base,scan,pin) {
  if (!pin || !Number.isSafeInteger(pin.line) || pin.line<1 || !/^[a-f0-9]{64}$/.test(pin.sha256)) return null
  const issue=scan.issues.find(x=>x.kind==="возможный секрет" && x.file===pin.file && x.line===pin.line)
  if (!issue) return null
  const file=scan.files.find(f=>f.file===issue.file)
  if (!file) return null
  const current=await fs.promises.readFile(path.join(root,file.file),"utf8")
  const line=current.split("\n")[issue.line-1]
  if (!line || digest(current)!==file.hash || digest(line)!==pin.sha256) return null
  const before=await git(root,["show","--no-textconv",base+":"+file.file],20000,true)
  return before.ok && before.out.split("\n")[issue.line-1]===line ? issue : null
}

export async function inspectWave(data,t,plan,base) {
  await protect(data,t.path)
  const files = await changedFiles(t.path,base)
  if (files.some(guardedPath)) throw Error("Изменён защищённый файл")
  const policy = slotPolicy(t)
  scopeCheck(plan,t.wagon || t.wave,files,[...policy.deny.edit,...policy.editDeny])
  const scan = await xray(t.path,files,await scanPatch(t.path,base))
  const pin=PROJECT_HOOKS.reviewFixture?.({key:t.key,wave:(t.wagon || t.wave || "").toUpperCase()})
  const fixture=await confirmedFixture(t.path,base,scan,pin)
  if (fixture) fixture.kind="подтверждённая демо-фикстура"
  const suspected = scan.issues.filter(x => x.kind === "возможный секрет")
  if (scan.stubs || suspected.length) {
    const locations = suspected.slice(0,5).map(x => x.file+":"+x.line)
    throw Error("В правках найдены заглушки или возможные секреты" + (locations.length ? " — " + locations.join(", ") : ""))
  }
  return {scan:summary(scan),...criteria(plan,t.wagon || t.wave,scan)}
}

export function reviewProof(review,scope) {
  const a = review?.audit
  if (review?.requiresFlash && (!gatePassed(review) || review.flashOnly)) return "Не пройдено первое ревью Flash"
  if (!a?.complete || !a.strict || review.status !== "ok" || review.review?.verdict !== "ЗА" || review.reviewScope !== scope)
    return ("Нужно полное ревью 12/12 по текущему плану")
  if (!a.votes?.length || a.votes.some(x => x.done !== x.total || !x.total || !x.allPassed || x.marks !== "+".repeat(12)))
    return ("Нет подтверждения всех фрагментов")
  // У старых рискованных заданий без списка назначений сохраняем прежний кворум.
  const required = review.reviewPlan?.required ?? (review.reviewPlan?.risky ? ["A","B"] : [])
  if (required.some(role => !a.votes.some(x => x.role === role)) ||
      new Set(a.votes.map(x => x.runtime+"/"+x.model)).size < required.length)
    return ("Нет всех назначенных независимых голосов")
  return ""
}

export async function attest({data,t,file,review,jobs,read,scope,expected}) {
  if (!file || t.planError || !t.wave && !t.wagon) throw Error("Нужен корректный план волны")
  const sync = review?.reviewScope!==scope && t.syncedReview?.review===review?.id
    ? await syncedReview({data,t,file,review,jobs}) : null
  const reason = reviewProof(review,sync ? sync.originalScope : scope)
  if (reason) throw Error(reason)
  const a = sync || review.audit
  const plan = fs.readFileSync(file,"utf8")
  const {scan,links,manual} = await inspectWave(data,t,plan,a.base)
  if (links.some(x => !Object.hasOwn(TASKS,x.task) && x.task !== "build")) throw Error("Неизвестная задача в dispatcher-proof")
  const needs = [...proofNeeds(plan,t),...links]
  const current = await proofState(t.path,needs)
  if (current.content !== a.content) throw Error("Изменился снимок после ревью")
  const records = receipts(t.key,jobs,needs,a.content,read,t.wagon || t.wave,current.inputs)
  const head = await git(t.path,["rev-parse","HEAD"])
  if (expected) {
    const state = await git(t.path,["status","--porcelain","-z","--untracked-files=all"])
    if (head.out !== expected || !state.ok || state.out) throw Error("Для влива нужен чистый проверенный коммит")
  }
  if (!head.ok || await liveId(t.path) !== a.content || plan !== fs.readFileSync(file,"utf8")) throw Error("Изменился код или план")
  await protect(data,t.path)
  if (expected && (await git(t.path,["rev-parse","HEAD"])).out !== expected) throw Error("Сменился коммит")
  const report = {key:t.key,wave:t.wagon || t.wave,head:head.out,scope,content:a.content,...(sync ? {sync} : {}),review:review.id,votes:a.votes,records,manual,scan}
  const dir = path.join(data,"proofs"), id = digest(JSON.stringify(report))
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  writeAtomicSync(path.join(dir,id+".json"),JSON.stringify(report),{mode:0o600})
  return id
}
