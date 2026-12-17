import { childEnv } from "../runtimes/child-env.mjs";
import { onceUsage } from "../runtimes/once-usage.mjs";
// visual.mjs — визуальный приёмщик: снимает собранные страницы правки и отдаёт их vision-модели,
// чтобы вердикт «как это выглядит» шёл слоту вместе с текстовым ревью. Снимки кладутся в DATA/shots;
// у Codex разовый запуск только для чтения, у OpenCode нет такой гарантии для вызовов инструментов.
import { runtime, runOnce } from "../runtimes/index.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import os from "node:os";
import { DATA, short } from "./config.mjs";
import { PROJECT } from "../slots.mjs";
import { findAgentBin } from "../runtimes/bin.mjs";

/** Сколько страниц снимать за один заход: больше — модель тонет в картинках, дольше и дороже. */
export const SHOTS_MAX = 6;
/** Размер окна снимка: страница портала свёрстана под ноутбук; этого хватает на первый экран и таблицы. */
export const SHOT_WINDOW = "1280,900";
export const VISUAL_TIMEOUT_MS = 6 * 60e3;

/** Бинарник Chrome: сначала переменная окна, потом системный. */
export const chromeBin = (env = process.env) => env.DASH_CHROME || "google-chrome";

/** Бинарник opencode — тот же поиск, что у рантайма (PATH, ~/.opencode/bin), иначе жёсткий путь установки. */
export const opencodeBin = (project = PROJECT) => {
    if (process.env.OPENCODE_BIN) return process.env.OPENCODE_BIN;
    try {
        const found = findAgentBin("opencode", project);
        if (found) return found;
    }
    catch {
        /* конфиг может быть ещё не загружен */
    }
    const home = path.join(os.homedir(), ".opencode", "bin", "opencode");
    return fs.existsSync(home) ? home : "opencode";
};

/**
 * Страницы, которые правка задела: маршруты из имён изменённых файлов. Это не «все страницы» —
 * снимаем то, что реально поменялось, иначе приёмщик смотрит не на правку.
 * Знает раскладку приложения портала (`apps/support`), чужие файлы пропускает.
 * @param {string} patch — `git diff` правки
 * @returns {string[]} маршруты вида `/storefront/moderirovat-otzyvy`
 */
export function changedRoutes(patch) {
    const files = [...String(patch || "").matchAll(/^diff --git a\/(.+?) b\//gm)].map((m) => m[1]);
    const out = [];
    for (const f of files) {
        let route = "";
        const page = f.match(/(?:^|\/)apps\/support\/src\/pages\/(.+)\.astro$/);
        const art = f.match(/(?:^|\/)apps\/support\/src\/content\/articles\/([^/]+)\/([^/]+)\.md$/);
        if (art) route = "/" + art[1] + "/" + art[2];
        else if (page) {
            const p = page[1];
            if (/[[\]]/.test(p)) continue; // динамическая страница: конкретного адреса из имени файла не вывести
            route = p === "index" ? "/" : "/" + p;
        }
        if (route && !out.includes(route)) out.push(route);
    }
    return out.slice(0, SHOTS_MAX);
}

/** Файл собранной страницы маршрута: Astro кладёт одностраничники как `<route>.html`, а `/x/` — как `<x>/index.html`. */
export function routeFile(distDir, route) {
    const r = String(route || "/").replace(/^\/+|\/+$/g, "");
    const direct = r ? path.join(distDir, r + ".html") : path.join(distDir, "index.html");
    if (fs.existsSync(direct)) return direct;
    const nested = r ? path.join(distDir, r, "index.html") : "";
    return nested && fs.existsSync(nested) ? nested : "";
}

/**
 * Снимки страниц через headless Chrome. Нет сборки или Chrome — пустой список, приёмка это переживёт
 * (воздержание видно в голосах), а падать из-за отсутствия картинок не должна.
 */
export async function takeShots(cwd, routes, outDir, { chrome = chromeBin(), window = SHOT_WINDOW, timeoutMs = 60e3, spawnFn = spawn } = {}) {
    const dist = path.join(cwd, "apps/support/dist");
    fs.mkdirSync(outDir, { recursive: true });
    const shots = [];
    for (const route of routes) {
        const file = routeFile(dist, route);
        if (!file) continue;
        const png = path.join(outDir, (route === "/" ? "index" : route.replace(/^\/+/, "").replace(/\//g, "_")) + ".png");
        const ok = await new Promise((resolve) => {
            let done = false;
            const finish = (v) => {
                if (!done) {
                    done = true;
                    resolve(v);
                }
            };
            let child;
            try {
                child = spawnFn(
                    chrome,
                    ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--window-size=" + window, "--screenshot=" + png, "file://" + file],
                    { stdio: "ignore", env: childEnv("job") },
                );
            }
            catch {
                finish(false);
                return;
            }
            const lim = setTimeout(() => {
                try {
                    child.kill("SIGKILL");
                }
                catch {
                    /* уже закрылся */
                }
                finish(false);
            }, timeoutMs);
            child.on("error", () => {
                clearTimeout(lim);
                finish(false);
            });
            child.on("close", (code) => {
                clearTimeout(lim);
                finish(code === 0 && fs.existsSync(png));
            });
        });
        if (ok) shots.push({ route, file: png });
    }
    return shots;
}

/** Текст задания визуальному приёмщику: что смотреть и как отвечать (вердикт — тот же формат, что у текстового). */
export function visualPrompt({ plan = "", routes = [] } = {}) {
    const pages = routes.length ? routes.map((r) => "- " + r).join("\n") : "- (страницы не названы)";
    return [
        "Ты визуальный приёмщик правки портала поддержки. Тебе даны скриншоты собранных страниц этой правки.",
        "План волны и критерии приёмки:",
        plan || "(план не передан — суди по здравому смыслу и скриншотам)",
        "",
        "Страницы на скриншотах:",
        pages,
        "",
        "Проверь по картинке: заголовок и текст читаемы, вёрстка не разъехалась (нет наложений, обрезанных блоков, пустых экранов),",
        "доступность первого экрана: контраст текста, alt у картинок, размер кликабельных кнопок, нет текста под обрезкой;",
        "оглавление и крошки на месте, нет битых картинок и плейсхолдеров, текст совпадает с темой статьи.",
        "Скриншоты — только первый экран: то, чего на них нет, дефектом не считай.",
        "",
        "Ответь коротко: одна строка «ВЕРДИКТ: ЗА», «ВЕРДИКТ: ВОПРОСЫ» или «ВЕРДИКТ: ПРОТИВ», ниже — пункты с тем, что видно.",
        "«ЗА» — только если на скриншотах всё в порядке; сомнение — «ВОПРОСЫ»; явный визуальный дефект — «ПРОТИВ».",
    ].join("\n");
}

/** Вердикт из ответа приёмщика: последний «ВЕРДИКТ: …» (рассуждения модели выше не в счёт). */
export function parseVisual(text) {
    const ms = [...String(text || "").matchAll(/ВЕРДИКТ:\s*\**\s*(ЗА|ВОПРОСЫ|ПРОТИВ)/g)];
    return ms.length ? ms[ms.length - 1][1] : "";
}

/**
 * Разовый запуск vision-модели через Codex или OpenCode с картинками.
 * @returns {Promise<{ok:boolean, text:string, code:number|null, err:string}>}
 */
export function runVisual({ onUsage, model, cwd, prompt, shots = [], runtimeName = "opencode", bin, timeoutMs = VISUAL_TIMEOUT_MS, spawnFn = spawn }) {
    if (runtimeName === "codex") {
        return runOnce({ onUsage, rt: runtime("codex"), cwd, model, prompt, images: shots.map(s => path.resolve(s.file)), readOnly: true, timeoutMs, spawnFn });
    }
    bin ??= opencodeBin();
    const args = ["run", "--format", "json", "-m", model, "--auto"];
    for (const s of shots) args.push("--file", s.file);
    args.push(prompt);
    return new Promise((resolve) => {
        let child;
        try {
            child = spawnFn(bin, args, { cwd, windowsHide: true, env: childEnv("agent", { runtime: "opencode", directNetwork: true }) });
        }
        catch (e) {
            resolve({ ok: false, text: "", code: null, err: e.message });
            return;
        }
        const out = [], err = [];
        let timedOut = false;
        const lim = setTimeout(() => {
            timedOut = true;
            try {
                child.kill("SIGKILL");
            }
            catch {
                /* уже закрылся */
            }
        }, timeoutMs);
        child.stdout.on("data", (b) => out.push(Buffer.from(b)));
        child.stderr.on("data", (b) => err.push(Buffer.from(b)));
        child.on("error", (e) => {
            clearTimeout(lim);
            resolve({ ok: false, text: "", code: null, err: e.message });
        });
        child.on("close", (code) => {
            clearTimeout(lim);
            const raw = Buffer.concat(out).toString("utf8");
            onUsage?.({ runtime: runtimeName, model, usage: onceUsage(runtimeName, raw) });
            let text = "", note = "";
            for (const line of raw.split("\n")) {
                try {
                    const j = JSON.parse(line);
                    if (j.type === "text" && j.part && j.part.text) text = j.part.text;
                    // Отказ модели (лимит, недоступная модель) приходит событием error, а не ненулевым кодом:
                    // без этой ветки прогон выглядел бы «пустым ответом» без причины.
                    if (j.type === "error" && j.error) note = String(j.error.type || "") + (j.error.message ? ": " + j.error.message : "");
                }
                catch {
                    /* не JSONL — пропускаем */
                }
            }
            const e = [Buffer.concat(err).toString("utf8").trim(), note].filter(Boolean).join("\n") + (timedOut ? "\nснят по времени: " + Math.round(timeoutMs / 60e3) + " мин" : "");
            resolve({ ok: code === 0 && !!text.trim(), text, code, err: e });
        });
    });
}

/** Папка снимков конкретного прогона ревью: складываем рядом с логами, чтобы было что показать владельцу. */
export const shotsDir = (jobId) => path.join(DATA, "shots", String(jobId));

/** Короткая подпись для лога: сколько страниц снято и какие. */
export const shotsSummary = (shots) => (shots.length ? shots.map((s) => s.route).join(", ") : "нет страниц для снимка");

/** Ошибка приёмщика — в одну строку для summary. */
export const shortVisualError = (err) => short(String(err || "").replace(/\s+/g, " "), 200);
