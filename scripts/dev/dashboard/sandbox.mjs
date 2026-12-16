// У каждого процесса свой PID namespace. При выходе его init ядро завершает оставшихся потомков.
import fs from "node:fs"
import path from "node:path"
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

export function cage({cwd,data,key,readOnly=false,hidden=[],agent=false},cmd,args,opts) {
  if (!sandboxStatus().installed) throw Error("Строгой песочнице нужны Linux и /usr/bin/bwrap")
  const root = fs.realpathSync(cwd)
  if (opts.cwd && !inside(root,fs.realpathSync(opts.cwd))) throw Error("Рабочий каталог вне слота")
  if (root === "/" || inside("/usr",root) || root !== path.resolve(cwd)) throw Error("Недопустимый корень песочницы")
  const flags = ["--die-with-parent","--new-session","--unshare-pid","--unshare-ipc","--unshare-uts","--cap-drop","ALL",
    "--proc","/proc","--dev","/dev","--tmpfs","/tmp","--dir","/run","--dir","/var/tmp","--dir","/work-profile"]
  if (!agent) flags.push("--unshare-net")
  const ro = file => { if (fs.existsSync(file)) flags.push("--ro-bind",file,file) }
  for (const f of ["/usr","/lib","/lib64","/bin","/sbin","/etc/ssl","/etc/ca-certificates","/etc/hosts","/etc/resolv.conf","/etc/nsswitch.conf","/etc/ld.so.cache"]) ro(f)
  const env = {PATH:"/usr/local/bin:/usr/bin:/bin",HOME:"/work-profile",TMPDIR:"/tmp",LANG:"C.UTF-8"}
  // Нестандартные бинарники видны по точному пути. Не открываем домашний каталог целиком.
  for (const exe of new Set([process.execPath,cmd])) if (path.isAbsolute(exe) && !inside("/usr",exe) && !inside(root,exe)) {
    ro(exe)
    env.PATH = path.dirname(exe)+":"+env.PATH
  }
  const npm = path.resolve(path.dirname(process.execPath),"../lib/node_modules/npm")
  if (!inside("/usr",npm) && fs.existsSync(npm)) {
    ro(npm)
    for (const tool of ["npm","npx"]) if (cmd !== path.join(path.dirname(process.execPath),tool))
      flags.push("--symlink",path.join(npm,"bin",tool+"-cli.js"),path.join(path.dirname(process.execPath),tool))
  }
  if (agent) {
    const shared = codexEnv(opts.env || {})
    for (const [k,v] of Object.entries(shared)) if (/^(OPENAI_API_KEY|OPENAI_BASE_URL|HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/i.test(k)) env[k] = v
    const id = createHash("sha256").update(JSON.stringify([key,root])).digest("hex")
    const state = path.join(data,"sandbox",id)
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
  flags.push(readOnly ? "--ro-bind" : "--bind",root,root)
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
    flags.push("--ro-bind",guardedPath(rel) && !privateFile(rel) ? file : "/dev/null",file)
  }
  return {cmd:bwrapPath,args:[...flags,"--chdir",opts.cwd || root,"--",cmd,...args],opts:{...opts,env,shell:false,cwd:root}}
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
