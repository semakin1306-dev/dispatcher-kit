// Явный изолированный опыт. Только синтетическая задача, две новые сессии, без доступа к сессиям слотов.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROJECT } from "../scripts/dev/slots.mjs";
import { runOnce, runtimeFor } from "../scripts/dev/runtimes/index.mjs";
import { tokenParts } from "../scripts/dev/dashboard/token-stats.mjs";

if (!process.argv.includes("--run")) throw Error("Для трёх модельных вызовов укажите --run");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dispatcher-pair-"));
const rt = runtimeFor("review"), model = PROJECT.agent.models.review;
const state = "Правило V3. Допускаются целые числа от 1 до 8 включительно, кроме 5. Проверки должны отвергать строковые числа.";
const ask = "Текущая проверка Number.isInteger(x) && x >= 1 && x < 8 && x !== 5. Для набора [0,1,5,7,8,9,'2'] верни JSON-массив значений, для которых проверка нарушает правило V3. Только JSON.";
const history = Array.from({length: 550}, (_, i) => "Прошлый тест " + i + " по старой версии V1. Ввод " + (i % 7) + ", отметка архивная.").join("\n");
async function sample(prompt, resume = null) {
    let parts;
    const start = Date.now();
    const r = await runOnce({ rt, model, cwd, resume, captureSession: true, readOnly: true, maxTurns: 1, timeoutMs: 90000,
        prompt: "Изолированный замер, только данные из сообщения, без команд, инструментов и файлов. " + prompt,
        onUsage: ({runtime,usage}) => { if (usage) parts = tokenParts({runtime,...usage}); } });
    if (!r.ok || !r.sessionId || !parts?.tokens) throw Error("Нет ответа, новой сессии или замера, код " + r.code);
    return { id: r.sessionId, stats: { ms: Date.now()-start, fresh: parts.in + parts.out, total: parts.tokens, cached: parts.cr, correct: /^\[\s*8\s*\]$/.test(r.text.trim()) } };
}
try {
    const seed = await sample(history + "\n" + state + " Запомни правило и ответь ОК.");
    const continued = await sample(ask, seed.id);
    const compact = await sample(state + "\n" + ask);
    if (continued.id !== seed.id || compact.id === seed.id) throw Error("Не подтверждена независимость сессий");
    console.log(JSON.stringify({model, preparation:seed.stats.total, continued:continued.stats, compact:compact.stats}));
} finally { fs.rmdirSync(cwd); }
