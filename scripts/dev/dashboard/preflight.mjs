import { childEnv } from "../runtimes/child-env.mjs";
// preflight.mjs — проверка окружения до дорогих станций. Ложные красные из истории: `spawn ENOENT` (41 раз),
// «подготовка не прошла: dk_prepare», «УПЁРЛОСЬ В ПОТОЛОК памяти» (22). Это не код, и тратить 100+ секунд
// на прогон в сломанном окружении незачем: проверяем инструменты и помечаем такие провалы как инфраструктуру.
import { spawnSync } from "node:child_process";
import { diskGate } from "./resources-rules.mjs";

/** Станции, где проверка окружения окупается: длинные прогоны и сборка. */
export const PREFLIGHT_TASKS = new Set(["build", "sf-vitest", "sf-typecheck", "parts", "be-jest", "security"]);

/** Признаки инфраструктурного провала в выводе прогона (не код). */
export const INFRA_RE = /spawn ENOENT|spawn UNKNOWN|ENOENT|подготовка не прошла|dk_prepare|УПЁРЛОСЬ В ПОТОЛОК|pnpm: not found|command not found|ECONNRESET|Connection timed out/i;

/** Провал по инфраструктуре, а не по коду: короткая причина для станции и статистики. */
export function classifyInfra(text) {
    const t = String(text || "");
    if (/УПЁРЛОСЬ В ПОТОЛОК/i.test(t)) return "memory";
    if (/spawn (ENOENT|UNKNOWN)|ENOENT/i.test(t)) return "spawn";
    if (/подготовка не прошла|dk_prepare/i.test(t)) return "prepare";
    if (/pnpm: not found|command not found/i.test(t)) return "path";
    if (/ECONNRESET|Connection timed out/i.test(t)) return "network";
    return "";
}

/** Совет к инфраструктурному провалу: что делать человеку и агенту. */
export function infraAdvice(kind) {
    switch (kind) {
        case "memory": return "потолок памяти — гоняйте набор частями, а не целиком";
        case "spawn": return "не найдена программа: проверьте PATH и установку инструментов";
        case "prepare": return "подготовка окружения не прошла: один повтор, дальше к владельцу";
        case "path": return "pnpm/node не в PATH: добавьте ~/.nvm/versions/node/*/bin";
        case "network": return "сеть до машины/сервера: повтор позже";
        default: return "";
    }
}

/**
 * Свежесть сборки перед прогоном, который берёт собранный код (`dist`): прогон на старой или отсутствующей сборке
 * даёт 8 красных «не от кода», хотя лечится кнопкой «Сборка». carriedFp — отметка сборки, перенесённая на этот код
 * (менялись только тесты/документы), она годится. → { ok, why }.
 */
export function distGate({ task = "", distTask = false, buildNeeded = false, buildFp = "", fp = "", carriedFp = "" } = {}) {
    if (!distTask || task === "build" || !buildNeeded || !fp)
        return { ok: true, why: "" };
    if (buildFp === fp || carriedFp === fp)
        return { ok: true, why: "" };
    return { ok: false, why: buildFp ? "сборка (dist) на другом коде — сначала «Сборка», потом прогон" : "нет сборки (dist) на этом коде — сначала «Сборка», потом прогон" };
}

/** Свободное место на диске корня: гигабайты из `df -B1`. Нет замера — null (проверка не блокирует). */
export function diskNow({ run = null, timeoutMs = 5000 } = {}) {
    const cmd = "df -B1 --output=avail / | tail -1";
    const r = run ? run(cmd, timeoutMs) : spawnSync("bash", ["-lc", cmd], { encoding: "utf8", timeout: timeoutMs, env: childEnv("job") });
    const out = String((r && r.stdout) || "").trim();
    // У BSD df нет --output. Пустая строка от tail при этом не означает ноль свободных байтов.
    const n = out ? Number(out) : NaN;
    return r && r.status === 0 && Number.isFinite(n) ? { freeGB: n / 1e9 } : null;
}

/** Команда проверки: тот же вход, что у прогонов проекта (`$HOME/dk/env.sh`), затем наличие инструментов. */
export const PROBE = 'set -e; [ -f "$HOME/dk/env.sh" ] && . "$HOME/dk/env.sh"; for c in node pnpm git; do command -v "$c" >/dev/null || { echo "нет $c"; exit 3; }; done; echo ok';

/**
 * Проверить окружение перед дорогой станцией. `run` подменяется в тестах.
 * @returns {{ok:boolean, problems:string[], probeOut:string}}
 */
export function preflight({ task, steps, runOn = "", run = null, timeoutMs = 15000, disk = null } = {}) {
    if (!PREFLIGHT_TASKS.has(String(task))) return { ok: true, problems: [], probeOut: "не требуется" };
    if (runOn && runOn !== "local") return { ok: true, problems: [], probeOut: "на удалённой машине" };
    // Проекты с обычным node или npm могут собираться без pnpm. Текст шага в зонд не подставляем.
    const pnpm = !steps?.length || steps.some(s => /(?:^|[\s;&|()])pnpm(?:\.cmd|\.exe)?(?=$|[\s;&|()])/i.test(s.cmd || s.text || ""));
    const probe = pnpm ? PROBE : PROBE.replace("node pnpm git", "node git");
    const r = run
        ? run(probe, timeoutMs)
        : spawnSync("bash", ["-lc", probe], { encoding: "utf8", timeout: timeoutMs, env: childEnv("job") });
    const out = String((r && (r.stdout || r.stderr)) || "").trim();
    if (r && r.status === 0) {
        // Место на диске: забитый диск — такой же отказ окружения, как отсутствие pnpm (BL-0007/BL-0020).
        // disk — подмена замера в тестах: `df` на macOS BSD-другой и в тесте не должен решать исход.
        const d = diskGate(disk ? disk() : diskNow() || {});
        if (!d.ok && d.why !== "нет свежих замеров диска") return { ok: false, problems: [d.why], probeOut: d.why, kind: "disk" };
        return { ok: true, problems: [], probeOut: out.slice(0, 200) };
    }
    const kind = classifyInfra(out) || (out.includes("нет ") ? "path" : "prepare");
    return { ok: false, problems: [out.split("\n").pop().slice(0, 160) || "окружение не готово"], probeOut: out.slice(0, 300), kind };
}
