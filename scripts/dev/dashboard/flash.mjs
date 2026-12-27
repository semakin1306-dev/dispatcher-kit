// Отдельный профиль на каждый вызов. В пространстве имён нет ни рабочего дерева, ни домашней папки оператора.
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const FLASH = "opencode-go/deepseek-v4.1-flash"
export const ASTRA = "gpt-6.3-astra"

export const FLASH_TIMEOUT_MS = 600_000

// Только после закрытия изолированного процесса, до передачи ответа обработчику.
export class FlashTransportError extends Error {}

// При остановке дочернего процесса Node сначала присылает AbortError,
// затем close. Учитываем тот же резерв, что и при обрыве, без повтора.
export function flashProcessError(error,signal) {
    if (signal?.aborted && error?.code==="ABORT_ERR") return new FlashTransportError("Вызов Flash отменён")
    return Error("Вызов Flash прерван")
}

export async function flashRetry(call,signal,beforeRetry) {
    try { return await call() }
    catch (e) {
        if (!(e instanceof FlashTransportError) || signal?.aborted || !beforeRetry) throw e
        await beforeRetry(e)
        signal?.throwIfAborted()
        return call()
    }
}

export function box(network=false) {
    const args=["--die-with-parent","--new-session","--unshare-pid","--unshare-ipc","--unshare-uts","--cap-drop","ALL",
        "--proc","/proc","--dev","/dev","--tmpfs","/tmp","--dir","/empty","--dir","/profile","--chdir","/empty"]
    const system=["/usr","/lib","/lib64","/bin"]
    if (network) system.push("/etc/ssl","/etc/hosts","/etc/resolv.conf","/etc/nsswitch.conf")
    else args.push("--unshare-net")
    for (const f of system) if (fs.existsSync(f)) args.push("--ro-bind",f,f)
    return args
}

export function parseFlash(source) {
    let text="", usage, steps=0
    for (const line of source.trim().split("\n")) {
        const {type,part}=JSON.parse(line)
        if (type==="text") text+=part.text
        else if (type==="step_finish") {
            const t=part.tokens
            if (part.reason!=="stop" || ++steps!==1) throw Error("Flash попытался продолжить ход")
            usage={in:t.input,out:t.output+(t.reasoning || 0),cacheRead:t.cache.read,cacheWrite:t.cache.write}
        } else if (!["step_start","reasoning"].includes(type)) throw Error("OpenCode не завершил запрос без инструментов")
    }
    if (!text || !usage || Object.values(usage).some(n=>!Number.isSafeInteger(n) || n<0)) throw Error("Нет ответа или расхода OpenCode")
    return {text,usage}
}

export function flashCLI() {
    if (process.platform!=="linux" || !fs.existsSync("/usr/bin/bwrap")) throw Error("Для Flash нужны Linux и bubblewrap")
    const cli=path.join(os.homedir(),".opencode/bin/opencode")
    fs.accessSync(cli,fs.constants.X_OK)
    return cli
}

export async function flash(input,signal) {
    const cli=flashCLI()
    let accounts
    try {
        const raw=execFileSync(cli,["auth","export","opencode"],{cwd:"/tmp",stdio:["ignore","pipe","ignore"],timeout:10000})
        accounts=JSON.parse(raw).filter(r=>r.active && r.integrationID==="opencode" && r.value.type==="oauth")
    } catch { throw Error("Не удалось прочитать авторизацию OpenCode") }
    if (accounts.length!==1 || accounts[0].value.expires<=Date.now()) throw Error("Нужен активный вход OpenCode Go")
    const script='IFS= read -r account; printf "%s\\n" "$account" | /cli auth import --standalone >/dev/null 2>&1; '+
        'unset account; exec /cli run --standalone --format json -m '+FLASH
    const config={permissions:[{action:"*",resource:"*",effect:"deny"}]}
    const env={HOME:"/profile",PATH:"/usr/bin:/bin",LANG:"C.UTF-8",OPENCODE_CONFIG_CONTENT:JSON.stringify(config)}
    return new Promise((resolve,reject)=>{
        const child=spawn("/usr/bin/bwrap",[...box(true),"--ro-bind",cli,"/cli","--","/bin/sh","-ec",script],
            {cwd:"/tmp",env,signal,timeout:FLASH_TIMEOUT_MS,killSignal:"SIGKILL",stdio:["pipe","pipe","ignore"]})
        let data="",overflow=false
        child.stdin.on("error",()=>{})
        child.on("error",error=>reject(flashProcessError(error,signal)))
        child.stdout.setEncoding("utf8").on("data",s=>{data+=s; if (data.length>512000) { overflow=true; child.kill("SIGKILL") }})
        child.on("close",(code,sig)=>{
            if (overflow) return reject(Error("Слишком большой ответ OpenCode Go"))
            if (code!==0) return reject(new FlashTransportError(sig==="SIGKILL" ? "OpenCode Go прерван (SIGKILL, лимит 600 с)" : "Ошибка OpenCode Go, код "+code))
            try { resolve(parseFlash(data)) } catch { reject(Error("Проверьте доступ Go, лимит и формат ответа Flash")) }
        })
        child.stdin.end(JSON.stringify(accounts)+"\n"+input)
    })
}
