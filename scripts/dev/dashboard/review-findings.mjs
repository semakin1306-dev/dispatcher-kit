// review-findings.mjs — находки ревьюера из текста ответа в структуру для UI-ревью.
// Ответ ревьюера — markdown-пункты вида «- `path:line` — что не так»; здесь они становятся комментариями с автором,
// файлом, строкой, серьёзностью и вердиктом. Чистые правила, без файлов и сети.
//
// Зачем: сейчас находки живут в чате и в summary; чтобы рисовать их на строках диффа и вести треды, нужна структура.

/** Пути, которые считаем файлами: расширение и :строка. */
const FILE_RE = /([^\s`«»"'():]+\.(?:ts|tsx|js|jsx|mjs|cjs|vue|astro|go|py|sql|md|json|yaml|yml|sh)):(\d+)(?:-(\d+))?/g;
const VERDICT_RE = /ВЕРДИКТ:\s*\**\s*(ЗА|ВОПРОСЫ|ПРОТИВ)/;
const BLOCK_RE = /^── ревьюер ([A-Za-zА-Яа-я0-9_-]+)(?:\s*·\s*(.+?))?\s*──/gm;

/** Вердикт блока/текста (последний). */
export function verdictOf(text = "") {
    const ms = [...String(text || "").matchAll(new RegExp(VERDICT_RE.source, "g"))];
    return ms.length ? ms[ms.length - 1][1] : "";
}

/** Тело пункта: до первого «—» (em dash) или « - »; код и путь отрезаем позже. */
function bodyOf(line) {
    const s = String(line || "").replace(/^\s*[-*]\s+/, "").trim();
    const i = s.indexOf("—");
    if (i >= 0)
        return s.slice(i + 1).trim();
    const m = /\s-\s/.exec(s);
    return m ? s.slice(m.index + 3).trim() : s.trim();
}

/** Один пункт → комментарии по каждому найденному файлу:строке. */
export function parseFindingLine(line, { verdict = "", author = {}, jobId = "" } = {}) {
    const s = String(line || "").replace(/`/g, "");
    const body = bodyOf(s), out = [];
    FILE_RE.lastIndex = 0;
    for (const m of s.matchAll(FILE_RE)) {
        const file = m[1], lineNo = Number(m[2]), end = m[3] ? Number(m[3]) : lineNo;
        if (!file || !lineNo)
            continue;
        out.push({
            id: "rc-" + String(jobId || "review") + "-" + out.length,
            author: { kind: "reviewer", name: author.name || "", model: author.model || "" },
            file, line: lineNo, lineEnd: end, side: "new",
            body, severity: verdict && verdict !== "ЗА" ? "blocking" : "note",
            verdict, status: "open", parentId: null, jobId: String(jobId || ""), at: 0,
        });
    }
    return out;
}

/**
 * Разобрать весь ответ ревьюера. Если есть блоки «── ревьюер A · модель ──» — по каждому блоку свой автор и вердикт;
 * иначе один автор (author) и общий вердикт. Возвращает [{ ...comment }].
 */
export function parseReviewFindings(text = "", { jobId = "", author = {}, verdict = "", group = false } = {}) {
    // В интерфейсе видны все ссылки, а ревьюер закрывает один дефект одним подтверждением.
    const parse = (line, opts) => {
        const rows = parseFindingLine(line,opts);
        if (!group || rows.length < 2) return rows;
        const [first,...rest] = rows;
        return [{...first,related:rest.map(({file,line,lineEnd}) => ({file,line,lineEnd}))}];
    };
    const src = String(text || "");
    const blocks = [...src.matchAll(BLOCK_RE)].map((m) => ({ name: m[1], model: (m[2] || "").trim(), at: m.index, end: m.index + m[0].length }));
    if (!blocks.length) {
        const v = verdict || verdictOf(src), out = [];
        for (const line of src.split(/\r?\n/))
            if (/^\s*[-*]\s+/.test(line))
                out.push(...parse(line, { verdict: v, author, jobId }));
        return numbered(out);
    }
    const out = [];
    blocks.forEach((b, i) => {
        const chunk = src.slice(b.end, i + 1 < blocks.length ? blocks[i + 1].at : src.length);
        const v = verdictOf(chunk) || verdict;
        for (const line of chunk.split(/\r?\n/))
            if (/^\s*[-*]\s+/.test(line))
                out.push(...parse(line, { verdict: v, author: { name: b.name, model: b.model }, jobId }));
    });
    return numbered(out);
}

// Нумерация сквозная для всех строк и обоих голосов одного ревью.
const numbered = rows => rows.map((r, i) => ({ ...r, id: r.id.replace(/-\d+$/, "-" + i) }));

/** Сводка по находкам: сколько, у кого, какие файлы, сколько блокирующих. */
export function findingsSummary(comments = []) {
    const byAuthor = {}, files = {};
    let blocking = 0;
    for (const c of comments) {
        const a = (c.author && c.author.name) || "";
        byAuthor[a || "—"] = (byAuthor[a || "—"] || 0) + 1;
        files[c.file] = (files[c.file] || 0) + 1;
        if (c.severity === "blocking")
            blocking++;
    }
    return { total: comments.length, blocking, byAuthor, files };
}

// Связываем только подтверждённые запуски на этом коде. Заявка ревьюера сама по себе ничего не закрывает.
export function findingCards(votes, job) {
    const cards = [];
    for (const vote of votes.filter(v => v.verdict)) {
        const author = { name: vote.name, model: vote.model };
        for (const f of parseReviewFindings(vote.text, {jobId: job.id, verdict: vote.verdict, author, group:true})) {
            const [defect, reproduce = "", check = ""] = f.body.split(/\s+¦\s+/, 3);
            cards.push({ ...f, defect, reproduce, check, at: job.endedAt || job.startedAt, before: job.snap?.[f.file] || "", wave: job.reviewWave || "" });
        }
    }
    return numbered(cards);
}

// В изолированном слоте полный лог недоступен. Сначала помещаем все адреса
// и причины, деля оставшееся место между длинными замечаниями.
const locations = f => [f,...(f.related || [])].map(x => x.file+":"+x.line).join(", ");
export function compactBlockers(cards, budget) {
    const items = cards.filter(f => f.severity === "blocking" && f.status === "open" && f.defect);
    if (!items.length) return "";
    const prefixes = items.map(f => f.id + " " + locations(f) + " ");
    let free = budget - prefixes.join("\n").length;
    const rows = [...prefixes];
    let left = items.length;
    for (const i of items.map((_, i) => i).sort((a,b) => items[a].defect.length - items[b].defect.length)) {
        const n = Math.max(0, Math.floor(free / left--));
        if (n < 1) return "";
        const s = items[i].defect;
        const detail = s.length <= n ? s : s.slice(0, n - 1) + "…";
        rows[i] += detail;
        free -= detail.length;
    }
    return rows.join("\n");
}

export function evidenceFor(f, prev, current, jobs) {
    const before = f.before || prev.snap?.[f.file], now = current.snap?.[f.file];
    const change = !before || !now ? "нет сопоставимого снимка" : before === now ? "без изменений" : now === "deleted" ? "удалён" : "изменён";
    const proof = jobs.findLast(j => j.tree === prev.tree && j.task !== "review" && j.endedAt > (f.at || prev.endedAt) &&
        !!current.fp && j.fpStart === current.fp && j.fpEnd === current.fp &&
        ["ok","fail"].includes(j.status) && (!current.wagon || j.wagons?.waves?.includes(current.wagon)) &&
        j.task + (j.input ? "=" + j.input : "") === f.check);
    return { ...f, change, evidence: proof ? proof.id + " " + proof.status : "нет подтверждённого запуска" };
}

export const cardText = f => [
    f.id + " " + locations(f) + " " + (f.defect || f.body || "").slice(0, 450),
    "Воспроизведение — " + (f.reproduce || "не указано").slice(0, 250),
    "Проверка — " + (f.check || "не указана").slice(0, 250),
    f.change && "Файл — " + f.change + ". Результат — " + f.evidence,
].filter(Boolean).join("\n");
