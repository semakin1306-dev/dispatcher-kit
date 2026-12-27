// У каждого процесса свой PID namespace. При выходе его init ядро завершает оставшихся потомков.
import { PROJECT_HOOKS } from "./tasks.mjs"
import { execFileSync } from "node:child_process"
import { writeAtomicSync } from "./store.mjs"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import { factory } from "../factory.mjs"
import { guardedPath, privateFile } from "./audit-tree.mjs"
import { codexEnv } from "../runtime-guards.mjs"

export const bwrapPath = "/usr/bin/bwrap"
export function sandboxStatus() {
  const linux = process.platform === "linux"
  let installed = false
  try { fs.accessSync(bwrapPath,fs.constants.X_OK); installed = linux } catch {}
  return {enabled:factory("sandbox"),linux,installed}
}
const inside = (a,b) => b === a || b.startsWith(a+"/")
const active = new Map()
export const workers = () => [...active.values()].map(({key,pid,at,readOnly}) => ({key,pid,at,readOnly}))

export function sandboxHome(data,key,root,identity) {
  const scope = identity ? ["review",key,identity] : [key,root]
  return path.join(data,"sandbox",createHash("sha256").update(JSON.stringify(scope)).digest("hex"))
}

export function cage({cwd,data,key,readOnly=false,hidden=[],agent=false,task="",reviewIdentity="",readTrees=[],candidate=null},cmd,args,opts) {
  if (!sandboxStatus().installed) throw Error("Строгой песочнице нужны Linux и /usr/bin/bwrap")
  const root = fs.realpathSync(cwd)
  if (opts.cwd && !inside(root,fs.realpathSync(opts.cwd))) throw Error("Рабочий каталог вне слота")
  if (root === "/" || inside("/usr",root) || root !== path.resolve(cwd)) throw Error("Недопустимый корень песочницы")
  const flags = ["--die-with-parent","--new-session","--unshare-pid","--unshare-ipc","--unshare-uts","--cap-drop","ALL",
    "--proc","/proc","--dev","/dev","--tmpfs","/tmp","--dir","/run","--dir","/var/tmp","--dir","/work-profile"]
  if (!agent) flags.push("--unshare-net")
  const ro = file => { if (fs.existsSync(file)) flags.push("--ro-bind",file,file) }
  for (const f of ["/usr","/lib","/lib64","/bin","/sbin","/etc/ssl","/etc/ca-certificates","/etc/hosts","/etc/resolv.conf","/etc/nsswitch.conf","/etc/ld.so.cache"]) ro(f)
  // В Debian команды из /usr/bin могут ссылаться на системные альтернативы.
  for (const name of ["awk","which","nawk","lua","java","javac","cc","c++"]) {
    const link = "/etc/alternatives/"+name
    if (!fs.existsSync(link)) continue
    const target = fs.realpathSync(link)
    if (inside("/usr",target)) flags.push("--symlink",target,link)
  }
  const env = {PATH:"/usr/local/bin:/usr/bin:/bin",HOME:"/work-profile",TMPDIR:"/tmp",LANG:"C.UTF-8"}
  // Нестандартные бинарники видны по точному пути. Не открываем домашний каталог целиком.
  for (const exe of new Set([process.execPath,cmd])) if (path.isAbsolute(exe) && !inside("/usr",exe) && !inside("/bin",exe) && !inside(root,exe)) {
    ro(exe)
    env.PATH = path.dirname(exe)+":"+env.PATH
  }
  const npm = path.resolve(path.dirname(process.execPath),"../lib/node_modules/npm")
  if (!inside("/usr",npm) && fs.existsSync(npm)) {
    ro(npm)
    for (const tool of ["npm","npx"]) if (cmd !== path.join(path.dirname(process.execPath),tool))
      flags.push("--symlink",path.join(npm,"bin",tool+"-cli.js"),path.join(path.dirname(process.execPath),tool))
  }
  // Явно разрешённые зависимости задаёт доверенная надстройка установки, вне дерева слота.
  const profile = PROJECT_HOOKS.sandboxProfile?.({agent,task}) || {}
  for (const [source,target] of profile.mounts || []) {
    const real = fs.realpathSync(source)
    if (real !== source || !path.isAbsolute(target) || path.normalize(target) !== target ||
        inside(root,source) || inside(source,root) || inside(root,target) ||
        !(target === source || target === "/etc/passwd" || target.startsWith("/opt/tools/"))) throw Error("Недопустимый путь зависимости")
    flags.push("--ro-bind",source,target)
  }
  Object.assign(env,profile.env || {})
  if (profile.bin) env.PATH = profile.bin+":"+env.PATH
  // При смене снимка путь в контексте Codex остаётся постоянным. Исходная папка снаружи не монтируется.
  const snapshot = agent && readOnly && !hidden.length && key.startsWith("once:") && /^[a-f0-9]{64}$/.test(reviewIdentity)
  const engineer = agent && readOnly && !hidden.length && key.startsWith("exception:") && readTrees.length>0
  const mount = snapshot ? "/review" : root
  if (snapshot || engineer) {
    for (const f of ["factory.mjs","dashboard/review-reader.mjs"])
      flags.push("--ro-bind",fileURLToPath(new URL("../"+f,import.meta.url)),"/review-tools/"+f)
  }
  if (agent) {
    const shared = codexEnv(opts.env || {})
    for (const [k,v] of Object.entries(shared)) if (/^(OPENAI_API_KEY|OPENAI_BASE_URL|HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/i.test(k)) env[k] = v
    // Профиль ревьюера живёт дольше снимка. Монтируется только нынешняя копия.
    const state = sandboxHome(data,key,root,snapshot ? reviewIdentity : "")
    if (inside(root,path.resolve(state))) throw Error("Данные песочницы должны находиться вне слота")
    fs.mkdirSync(state,{recursive:true,mode:0o700})
    env.CODEX_HOME = "/work-profile/.codex"
    flags.push("--bind",state,env.CODEX_HOME)
    const home = shared.CODEX_HOME || path.join(shared.HOME || process.env.HOME,".codex")
    for (const f of ["auth.json","config.toml","skills"]) {
      const file = path.join(home,f)
      if (fs.existsSync(file)) flags.push("--ro-bind",file,env.CODEX_HOME+"/"+f)
    }
  }
  flags.push(readOnly ? "--ro-bind" : "--bind",root,mount)
  // Временный репозиторий получает только базу объектов Git и пакеты. Индекс, ссылки
  // и исходники слота остаются снаружи, у копии свои HEAD и рабочие файлы.
  if (candidate) {
    const objects=candidate.objects
    if (agent || fs.realpathSync(objects)!==objects || path.basename(objects)!=="objects" ||
        inside(root,objects) || inside(objects,root)) throw Error("Неверное хранилище объектов пробного слияния")
    ro(objects)
    for (const {source,target} of candidate.deps) {
      if (fs.realpathSync(source)!==source || !inside(root,target) || path.normalize(target)!==target ||
          path.basename(source)!=="node_modules" || path.basename(target)!=="node_modules" ||
          fs.realpathSync(path.dirname(target))!==path.dirname(target)) throw Error("Неверный путь зависимостей пробного слияния")
      flags.push("--ro-bind",source,target)
    }
  }
  // Читатель ревью работает только под /review. Здесь ему доступны справка
  // и те же проверенные снимки, что видны из рабочего каталога разбора.
  if (engineer) {
    const file=path.join(root,"case.json")
    if (!fs.lstatSync(file).isFile()) throw Error("Нет справки разбора")
    flags.push("--ro-bind",file,"/review/case.json")
  }
  // В изолированном разборе видны только очищенные копии из хранилища аудита.
  for (const [i,dir] of readTrees.entries()) {
    if (!engineer || fs.realpathSync(dir)!==dir ||
        path.dirname(dir)!==path.join(data,"audit","trees") || !/^[a-f0-9]{64}$/.test(path.basename(dir))) throw Error("Неверный снимок слота")
    flags.push("--ro-bind",dir,path.join(root,"slot-"+i))
    flags.push("--ro-bind",dir,"/review/slot-"+i)
  }
  const meta = path.join(root,".git")
  if (fs.existsSync(meta)) {
    ro(meta)
    if (fs.lstatSync(meta).isFile()) {
      const git = /^gitdir: (.+)$/m.exec(fs.readFileSync(meta,"utf8"))?.[1]
      if (git) {
        const dir = fs.realpathSync(path.resolve(root,git))
        if (path.basename(path.dirname(dir)) !== "worktrees" || path.basename(path.dirname(path.dirname(dir))) !== ".git")
          throw Error("Не распознаны метаданные рабочей копии")
        ro(path.dirname(path.dirname(dir)))
      }
    }
  }
  for (const rel of hidden) {
    const file = path.resolve(root,rel)
    if (!inside(root,file) || file === root || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw Error("Неверный защищённый путь")
    // Публичный тестовый сертификат разрешает только доверенная установка по точному пути и хешу.
    const certHash = !agent && rel.endsWith(".pem") && profile.testCertificates?.[rel]
    const template = profile.templates?.includes(rel) && /(^|\/)\.env(?:[.\w-]*)\.(example|sample|template)$/.test(rel)
    if (!agent && (template || certHash)) {
      const committed = execFileSync("git",["show","HEAD:"+rel],{cwd:root,maxBuffer:1048576})
      if (certHash && !publicTestCertificate(committed,certHash)) throw Error("Изменён тестовый сертификат: "+rel)
      if (!fs.readFileSync(file).equals(committed)) throw Error("Шаблон отличается от HEAD: "+rel)
      const temp = path.join(data,"public-templates")
      fs.mkdirSync(temp,{recursive:true,mode:0o700})
      // Используем только проверенные байты Git, даже если исходный файл подменят после сравнения.
      const copy = path.join(temp,createHash("sha256").update(committed).digest("hex"))
      if (!fs.existsSync(copy)) writeAtomicSync(copy,committed,{mode:0o400})
      if (!fs.lstatSync(copy).isFile() || !fs.readFileSync(copy).equals(committed))
        throw Error("Повреждён сохранённый шаблон")
      flags.push("--ro-bind",copy,file)
    } else flags.push("--ro-bind",guardedPath(rel) && !privateFile(rel) ? file : "/dev/null",file)
  }
  const argv = [bwrapPath,...flags,"--chdir",snapshot ? mount : opts.cwd || root,"--",...(profile.entry || []),cmd,...args]
  if (profile.scope?.length) {
    argv.unshift(...profile.scope)
    env.XDG_RUNTIME_DIR = "/run/user/"+process.getuid()
    // Сокет шины сеанса нужен обёртке на хосте, внутри /run пуст.
  }
  return {cmd:argv.shift(),args:argv,opts:{...opts,env,shell:false,cwd:root}}
}

export function fenced(spawn,policy,log=()=>{}) {
  if (!factory("sandbox")) return spawn
  return (cmd,args,opts) => {
    const c = cage(policy,cmd,args,opts)
    const p = spawn(c.cmd,c.args,c.opts)
    const row = {key:policy.key,at:Date.now(),readOnly:!!policy.readOnly}
    active.set(p,row)
    p.once("spawn",() => { row.pid = p.pid; log("factory.process.start",row) })
    const done = (code,signal) => {
      if (!active.delete(p)) return
      log("factory.process.end",{...row,ms:Date.now()-row.at,code:typeof code === "number" ? code : null,signal})
    }
    p.once("exit",done)
    p.once("error",done)
    p.once("close",done)
    return p
  }
}

export function publicTestCertificate(bytes,expected) {
  return createHash("sha256").update(bytes).digest("hex") === expected &&
    /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(bytes.toString("utf8"))
}
