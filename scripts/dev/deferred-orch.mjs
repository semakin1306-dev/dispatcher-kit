// У будущего эпика есть только папка планов. До снятия паузы Git не трогаем.
import fs from "node:fs"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {MAIN,WT,fwd} from "./slots.mjs"
import {markOwnedWorktree} from "./ownership.mjs"

const drafts=id=>path.join(WT,"_epics","drafts",id)
const plans=path.join(".claude","plans","waves")
export function deferOrch(epic) {
    epic.orch.worktree=epic.orch.path
    epic.orch.path=fwd(drafts(epic.id))
    return ()=>{
        fs.mkdirSync(path.dirname(epic.orch.path),{recursive:true})
        fs.mkdirSync(epic.orch.path,{mode:0o700})
        fs.mkdirSync(path.join(epic.orch.path,plans),{recursive:true})
    }
}

// Подготовка выполняется под блокировкой реестра, до публикации снятой паузы.
// Черновики сохраняются и после переноса. При конфликте ничего не затираем.
export function prepareResume(epic) {
    const {worktree,branch,path:src}=epic.orch
    if (!worktree) return {}
    if (!path.isAbsolute(worktree) || path.resolve(src)!==drafts(epic.id) || !/^[a-z0-9][a-z0-9-]*$/.test(epic.id))
        throw Error("Проверьте папку черновиков эпика")
    if (fs.existsSync(worktree)) throw Error("Путь рабочей копии занят. Черновики сохранены")
    const git=(...args)=>execFileSync("git",args,{cwd:MAIN,encoding:"utf8",timeout:120000,windowsHide:true}).trim()
    git("check-ref-format","--branch",branch)
    if (git("branch","--list",branch)) throw Error("Ветка оркестратора уже существует. Проверьте её перед запуском")
    const files=[]
    function collect(rel) {
        for(const entry of fs.readdirSync(path.join(src,rel),{withFileTypes:true})) {
            const name=path.join(rel,entry.name)
            if (entry.isDirectory()) collect(name)
            else if(entry.isFile() && name.startsWith(plans+path.sep) && !name.split(path.sep).includes(".git")) files.push(name)
            else throw Error("Посторонний файл или ссылка в черновиках: "+name)
        }
    }
    collect("")
    epic.orch={branch,path:worktree}
    return {label:"подготовка эпика "+epic.id,beforeWrite:()=>{
        git("worktree","add","--quiet","-b",branch,worktree,"staging")
        markOwnedWorktree(worktree)
        for(const name of files) {
            const dest=path.join(worktree,name)
            let parent=worktree
            for(const segment of path.dirname(name).split(path.sep)) {
                parent=path.join(parent,segment)
                if(!fs.existsSync(parent)) fs.mkdirSync(parent)
                if(!fs.lstatSync(parent).isDirectory()) throw Error("Ссылка в пути плана: "+name)
            }
            fs.copyFileSync(path.join(src,name),dest,fs.constants.COPYFILE_EXCL)
        }
    }}
}
