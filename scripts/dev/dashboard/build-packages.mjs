// Проверка пакетов рабочей копии. Метка общей сборки не видит удаление игнорируемого dist.
// Декларации читаем из самой ветки, команды берём исключительно из конфигурации диспетчерской.
import fs from "node:fs/promises";
import path from "node:path";
import { PROJECT } from "../slots.mjs";
import { matchAny } from "./path-globs.mjs";

const builders = project => (project.slotPrepare || []).filter(s => s.when === "build" && s.run);
export function packageCheck(task, project = PROJECT) {
    return Object.hasOwn(project.tasks, task) && builders(project).length > 0;
}

async function stat(file) {
    try { return await fs.lstat(file); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
}
async function text(file) {
    const s = await stat(file);
    if (!s) return "";
    if (!s.isFile() || s.size > 4e6) throw Error("неверный файл " + path.basename(file));
    return fs.readFile(file, "utf8");
}

async function workspacePatterns(dir) {
    const yaml = await text(path.join(dir, "pnpm-workspace.yaml"));
    const section = yaml.match(/^packages:[ \t]*(.*(?:\r?\n(?:[ \t]+.*|#.*|- .*)?)*)/m);
    if (section) {
        const value = section[1].replace(/[ \t]*#.*$/gm, "").trim();
        const lines = value.startsWith("[") ? value.slice(1, -1).split(",") : value.split(/\r?\n/);
        return lines.map(s => s.trim().replace(/^-\s+/, "").replace(/^['"]|['"]$/g, "")).filter(Boolean);
    }
    const root = JSON.parse(await text(path.join(dir, "package.json")) || "{}");
    return root.workspaces?.packages || root.workspaces || [];
}

// Обходим только каталоги из списка workspaces, не переходим по ссылкам в другие копии.
async function workspaces(dir) {
    const patterns = (await workspacePatterns(dir)).map(p => p.replace(/^\.\//, "").replace(/\/$/, ""));
    const exclude = patterns.filter(p => p.startsWith("!")).map(p => p.slice(1));
    const roots = new Set();
    async function visit(name, parts) {
        if (!parts.length) {
            if (name && !matchAny(name, exclude)) roots.add(name);
            return;
        }
        const [part,...rest] = parts;
        if (part === "**") await visit(name, rest);
        for (const entry of await fs.readdir(path.join(dir, name), {withFileTypes:true})) {
            const n = entry.name;
            if (!entry.isDirectory() || n.startsWith(".") || ["node_modules","dist"].includes(n) || !matchAny(n,[part])) continue;
            await visit(name ? name+"/"+n : n, part === "**" ? parts : rest);
        }
    }
    for (const pat of patterns) if (!pat.startsWith("!")) await visit("", pat.split("/"));
    return [...roots].sort();
}

function outputs(pkg) {
    const result = new Set();
    const add = value => {
        if (value && typeof value === "object") return Object.values(value).forEach(add);
        if (typeof value !== "string") return;
        const rel = value.replace(/^\.\//, "");
        if (!rel.startsWith("dist/") || rel.includes("*")) return;
        if (rel.includes("\\") || rel.split("/").some(n => !n || n === "." || n === "..")) throw Error("неверный путь результата сборки");
        result.add(rel);
    };
    [pkg.main,pkg.module,pkg.types,pkg.typings,pkg.exports,pkg.bin].forEach(add);
    return [...result];
}

async function inputs(dir) {
    const files = new Map();
    async function visit(folder, root) {
        const entries = await fs.readdir(folder, {withFileTypes:true});
        await Promise.all(entries.map(async e => {
            if (e.isDirectory() && (root ? e.name === "src" : !["node_modules","dist",".git"].includes(e.name)))
                return visit(path.join(folder,e.name),false);
            if (!e.isFile() || !(root ? /^(?:package\.json|tsconfig.*\.json|tsup\.config\..+)$/ : /\.(?:[cm]?[jt]sx?|json|vue|svelte)$/).test(e.name)) return;
            const file = path.join(folder,e.name);
            files.set(path.relative(dir,file).split(path.sep).join("/"),(await fs.lstat(file)).mtimeMs);
        }));
    }
    await visit(dir,true);
    return files;
}

// В типовом tsc каждый модуль компилируется отдельно. Пересборка другого модуля
// не должна требовать перезаписи всех точек входа при инкрементальном запуске.
async function expectedOutputs(dir,pkg,refs) {
    const files = await inputs(dir);
    const newest = Math.max(0,...files.values());
    const result = new Map(refs.map(rel => [rel,newest]));
    if (pkg.scripts.build.trim() !== "tsc" || !files.has("tsconfig.json")) return result;
    let cfg;
    try { cfg = JSON.parse(await text(path.join(dir,"tsconfig.json"))); }
    catch { return result; } // TSConfig допускает комментарии. Без точной схемы остаются явные точки входа.
    const c = cfg.compilerOptions;
    if (cfg.extends || cfg.files || !c || c.noEmit || c.emitDeclarationOnly || c.outFile || c.declarationDir ||
        !/^(?:\.\/)?src\/?$/.test(c.rootDir) || !/^(?:\.\/)?dist\/?$/.test(c.outDir)) return result;
    const masks = a => a.flatMap(m => [m,m+"/**"]).map(m => m.replace(/^\.\//,""));
    const include = masks(cfg.include || ["src"]), exclude = masks(cfg.exclude || []);
    const common = Math.max(0,...[...files].filter(([name]) => !name.startsWith("src/") || /\.d\.[cm]?ts$/.test(name)).map(([,mtime]) => mtime));
    for (const [file,time] of files) {
        if (!file.startsWith("src/") || !/\.[cm]?ts$/.test(file) || /\.d\.[cm]?ts$/.test(file) || !matchAny(file,include) || matchAny(file,exclude)) continue;
        const out = "dist/" + file.slice(4);
        result.set(out.replace(/ts$/,"js"),Math.max(time,common));
        if (c.declaration) result.set(out.replace(/\.([cm]?ts)$/,".d.$1"),Math.max(time,common));
    }
    return result;
}

function outputReader(dir) {
    const checked = new Map();
    return async rel => {
        let file = dir;
        for (const part of rel.split("/")) {
            file = path.join(file,part);
            if (!checked.has(file)) checked.set(file,stat(file));
            const info = await checked.get(file);
            if (!info) return null;
            if (info.isSymbolicLink()) throw Error("ссылка в пути сборки " + rel);
        }
        return checked.get(file);
    };
}

/** Без команд и записи, в том числе для временной копии кандидата. */
export async function packageReadiness({dir,project=PROJECT}) {
    let packages = 0;
    const issues = [];
    try {
        if (builders(project).length) await Promise.all((await workspaces(dir)).map(async name => {
            const folder = path.join(dir,name);
            const pkg = JSON.parse(await text(path.join(folder,"package.json")) || "{}");
            if (!pkg.scripts?.build) return;
            const refs = outputs(pkg);
            if (!refs.length) return;
            packages++;
            const expected = await expectedOutputs(folder,pkg,refs);
            const read = outputReader(folder);
            await Promise.all([...expected].map(async ([rel,newest]) => {
                const info = await read(rel);
                const why = !info?.isFile() || !info.size ? "нет файла или пуст" : info.mtimeMs < newest ? "устарел" : "";
                if (why) issues.push(name+"/"+rel+" — "+why);
            }));
        }));
    } catch (e) {
        return {ready:false,packages,issues:["Не удалось проверить пакеты — " + e.message],invalid:true};
    }
    return {ready:!issues.length,packages,issues:issues.sort()};
}

const active = new Map();
/** Одна досборка на папку, без повторного запуска после ошибки или пустого результата. */
export async function ensurePackages({dir,project=PROJECT,run,cancelled=()=>false,report=()=>{}}) {
    const check = () => { if (cancelled()) throw Error("Подготовка пакетов отменена"); };
    async function prepare() {
        check();
        const before = await packageReadiness({dir,project});
        if (before.ready) return before;
        if (before.invalid) throw Error(before.issues[0]);
        report(before.issues.slice(0,3).join(", "));
        for (const {run:text} of builders(project)) {
            check();
            const code = await run({text,show:text,cwd:dir});
            if (code) throw Error("Не удалось собрать пакеты (код " + code + ")");
        }
        check();
        const after = await packageReadiness({dir,project});
        if (!after.ready) throw Error("После сборки " + after.issues.slice(0,3).join(", "));
        return {...after,built:true};
    }
    check();
    const key = path.resolve(dir);
    if (!active.has(key)) active.set(key,prepare().finally(() => active.delete(key)));
    const result = await active.get(key);
    check();
    return result;
}
