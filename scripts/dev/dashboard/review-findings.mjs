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
    const sep = /—|\s-\s/.exec(s);
    if (!sep) return s;
    const body = s.slice(sep.index + sep[0].length).trim();
    // Ревьюер может указать прежний ID перед адресом, а не после него.
    const head = s.slice(0,sep.index);
    const ref = /^(?:\*\*)?\[?(rc-[\w-]+-\d+)\]?[.:]?(?:\*\*)?\s+/i.exec(head);
    if (!ref || !body || openReference(body) || !head.match(FILE_RE)) return body;
    return ref[1] + ". " + body;
}

/** Один пункт → комментарии по каждому найденному файлу:строке. */
export function parseFindingLine(line, { verdict = "", author = {}, jobId = "" } = {}) {
    const s = String(line || "").replace(/`/g, "");
    const note = /^\s*[-*]\s+\[ЗАМЕТКА\]\s+/i.test(s);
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
            body, severity: !note && verdict && verdict !== "ЗА" ? "blocking" : "note",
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
            const [defect, reproduce = "", check = "", criterion = ""] = f.body.split(/\s+¦\s+/, 4);
            cards.push({ ...f, defect, reproduce, check, criterion, at: job.endedAt || job.startedAt, before: job.snap?.[f.file] || "", wave: job.reviewWave || "" });
        }
    }
    return numbered(cards);
}

// В изолированном слоте полный лог недоступен. Сначала помещаем все адреса
// и причины, деля оставшееся место между длинными замечаниями.
const locations = f => [f,...(f.related || [])].map(x => x.file+":"+x.line).join(", ");
// При старых вердиктах префикс «задача=» мог попасть в имя задачи.
export function checkOf(text) {
    if (/^не указан/i.test(String(text || ""))) return "";
    return String(text || "").replace(/^задача\s*=\s*/i,"").trim().replace(/^([a-zA-Z0-9_-]+)\s+([^\s=]+)$/, "$1=$2");
}

function briefFinding(f,n) {
    const check=checkOf(f.check);
    const target = f.criterion ? " ¦ Закрыть: "+f.criterion : "";
    const suffix=target+(check && !/^не указан/i.test(check) ? " ¦ "+check : "");
    const scenario=f.reproduce || "";
    const clip=(s,k)=>s.length<=k ? s : s.slice(0,Math.max(0,k-1))+"…";
    // Не режем команду посередине и не отдаём всё место описанию причины.
    const tail=n>=suffix.length+40 ? suffix : target && n>52 ? clip(target,n-40) : "";
    const room=n-tail.length;
    if (!scenario || room<12) return clip(f.defect,room)+tail;
    const free=room-3;
    const reason=Math.min(f.defect.length,Math.max(Math.ceil(free*0.55),free-scenario.length));
    return clip(f.defect,reason)+" ¦ "+clip(scenario,free-reason)+tail;
}

// Рекомендации по циклу вторичны. Обрезка общей строки после их добавления
// раньше удаляла последние замечания, хотя в журнал попадали все ID.
export function authorReviewBlock(report, hints, limit) {
    const head = "── Ревью: замечания независимого ревьюера (сессия без твоего контекста, только чтение) ──"
    let body = head + "\n" + report
    for (const hint of hints)
        if (hint && body.length + 1 + hint.length <= limit) body += "\n" + hint
    return body
}

export function compactBlockers(cards, budget, minChars = 0) {
    const items = cards.filter(f => f.severity === "blocking" && f.status === "open" && f.defect);
    const prefixes = items.map(f => f.id + " " + locations(f) + " ");
    const minimum = minChars ? prefixes.join("\n").length + items.length*minChars : 0;
    return compactRows(items,prefixes,Math.max(budget,minimum));
}

function compactRows(items, prefixes, budget) {
    if (!items.length) return "";
    let free = budget - prefixes.join("\n").length;
    const rows = [...prefixes];
    let left = items.length;
    for (const i of items.map((_, i) => i).sort((a,b) => briefFinding(items[a],budget).length - briefFinding(items[b],budget).length)) {
        const n = Math.max(0, Math.floor(free / left--));
        if (n < 1) return "";
        const detail = briefFinding(items[i],n);
        rows[i] += detail;
        free -= detail.length;
    }
    return rows.join("\n");
}

// Сначала доставляем обязательные ID, затем добавляем рекомендации без требования ответа.
// Повторная сборка отчёта при нехватке места не должна выбросить последние заметки.
export function reviewNotesForAuthor(jobs, message, limit) {
    const notes = new Map();
    const original = message.split("\n").filter(line=>/\[ЗАМЕТКА\]/i.test(line)).map(line=>parseFindingLine(line)[0]).filter(Boolean);
    for (const j of jobs) {
        if (j.task!=="review" || j.cancelled || !j.review?.verdict) continue;
        for (const f of j.review.findings || []) {
            if (f.severity!=="note" || f.status!=="open") continue;
            const body = (f.body || f.defect || "").trim();
            if (!body || original.some(row=>row.file===f.file && row.line===f.line && row.body===body)) continue;
            const prefix = "[ЗАМЕТКА] "+locations(f)+" — ";
            notes.set(prefix+body,{prefix,defect:body});
        }
    }
    const items = [...notes.values()];
    if (!items.length) return "";
    const prefixes = items.map(f=>f.prefix);
    // Как и у блокеров, для длинного списка оставляем хотя бы адрес и суть каждого пункта.
    const minimum = prefixes.join("\n").length + items.reduce((n,f)=>n+Math.min(140,f.defect.length),0);
    return compactRows(items,prefixes,Math.max(minimum,limit-message.length-1));
}

export function evidenceFor(f, prev, current, jobs) {
    const before = f.before || prev.snap?.[f.file], now = current.snap?.[f.file];
    const change = !before || !now ? "нет сопоставимого снимка" : before === now ? "без изменений" : now === "deleted" ? "удалён" : "изменён";
    const proof = jobs.findLast(j => j.tree === prev.tree && j.task !== "review" && j.endedAt > (f.at || prev.endedAt) &&
        !!current.fp && j.fpStart === current.fp && j.fpEnd === current.fp &&
        !j.cancelled && !j.skipped && !j.dry && !j.infra && !j.envFail && !j.quarantine &&
        ["ok","fail"].includes(j.status) && (!current.wagon || (j.factoryWave ? j.factoryWave===current.wagon : j.wagons?.waves?.includes(current.wagon))) &&
        j.task + (j.input ? "=" + j.input : "") === checkOf(f.check));
    return { ...f, change, evidence: proof ? proof.id + " " + proof.status : "нет подтверждённого запуска" };
}

export const cardText = f => [
    f.id + " " + locations(f) + " " + (f.defect || f.body || "").slice(0, 1000),
    f.criterion && "Критерий закрытия — " + f.criterion,
    (!f.criterion || f.criterion !== f.reproduce) && "Воспроизведение — " + (f.reproduce || "не указано").slice(0, 1000),
    "Проверка — " + (checkOf(f.check) || "не указана").slice(0, 250),
    f.change && "Файл — " + f.change + ". Результат — " + f.evidence,
].filter(Boolean).join("\n");

// Один ID на строку. Ссылка на прежнее замечание внутри чужого описания не считается доставкой.
export function openCards(jobs) {
    const cards = new Map()
    for (const j of jobs) {
        if (j.cancelled || !j.review?.verdict || j.review.verdict==="ЗА") continue
        for (const f of reviewThreads(j.review.findings || []))
            if (f.id && f.severity==="blocking" && f.status==="open") cards.set(f.id,f)
    }
    return [...cards.values()]
}

// Сначала оставляем штатный отчёт. Если потерялась хотя бы одна строка, собираем
// карточки заново в начале отчёта. Резервируем место на причину и пример каждого ID.
export function completeDelivery(message, cards, marker, limit) {
    if (!cards.length) return message
    const lines = new Set(message.split("\n").filter(l=>!l.endsWith("…")).map(l=>l.split(/\s/,1)[0]))
    if (!message.includes("… (сокращено)") && !message.includes("… (отчёт сокращён)") &&
        cards.every(f=>lines.has(f.id))) return message
    const at = message.indexOf(marker)
    const head = at<0 ? "" : message.slice(0,at+marker.length)+"\n"
    const intro = "В блоке text по строке на ID.\n"
    const room = limit-head.length-intro.length-1001
    const rows = cards.map(f=>({...f,defect:f.defect || f.body || "Проверь указанное место"}))
    const primary = rows.map(f=>({...f,related:[]}))
    const need = list => list.reduce((n,f)=>n+f.id.length+locations(f).length+3+Math.min(140,briefFinding(f,500).length),0)
    const list = need(rows)<=room ? rows : primary
    const block = compactBlockers(list,Math.max(room,need(list)))
    if (!block || block.split("\n").length<cards.length) throw Error("Не удалось собрать все замечания ревью")
    // Сохраняем причины других падений, в том числе в смешанном пакете.
    const extra = message.slice(at<0 ? 0 : at+marker.length).split("\n")
        .filter(l=>!/^rc-[\w-]+-\d+\s/.test(l)).join("\n").trim()
    const result = head+intro+block
    return result + (extra ? "\n"+extra.slice(0,Math.max(1000,limit-result.length-1)) : "")
}

// Ссылка на соседнюю карточку в обосновании или перечень ID без ответа
// не должны давать допуск к повторному платному ревью.
function answerId(line) {
    return line.trim().match(/^(?:(?:[-*•]|\d+[.)])\s+)?[`*_]*(rc-[\w-]+-\d+)\b/)?.[1] || ""
}

// Не выбираем удобный ответ из нескольких противоречивых строк одного доклада.
function readyIds(lines,strict) {
    const seen=new Set(), ready=new Set();
    for (const line of lines) {
        const id=answerId(line);
        if (!id) continue;
        if (seen.has(id)) ready.delete(id);
        else if (readyAnswer(line,strict)) ready.add(id);
        seen.add(id);
    }
    return ready;
}

// В плане могут быть десятки прежних ответов. Проверяем строки текущего доклада
// до записи замен, пока ещё можно исправить формат в рамках хода Flash.
export function missingAnswerIds(ids, report) {
    const answered=readyIds(report.split(/\r?\n/),true);
    return ids.filter(id=>!answered.has(id));
}

// Ограничение самого автора не опровергает дефект. Не путаем его с проверкой
// отказа в доступе у пользователя приложения.
const answerText=line=>line.replace(/^.*?rc-[\w-]+-\d+[`*_]*[\s:—–-]*/, "");
const label=/^(?:ИСПРАВЛЕНО|ВОЗРАЖЕНИЕ)\s*[:—-]\s*/u;
const explanation=text=>text.replace(label,"").replace(/\[[\w.-]+\]|\brc-[\w-]+-\d+\b/g,"").trim();

export function scopeRefusal(line) {
    const id=answerId(line);
    if (!id) return "";
    const detail=explanation(answerText(line));
    const outside=/вне (?:разреш[её]нн(?:ой|ых) )?(?:области|границ) (?:этой )?(?:задачи|правки)|(?:мне|автору) не (?:выдан|предоставлен)/i;
    const unavailable=/^(?:нужный |серверный )?(?:файл|фрагмент|исходник|содержимое)\S*\s+(?:мне )?не (?:выдан|предоставлен)|менять (?:серверный )?код запрещено/i;
    const denied=/^(?:у меня |у автора )?(?:нет (?:доступа|файла|исходника|фрагмента)|доступа нет)(?:\s|[.,!]|$)/i;
    return outside.test(detail) || unavailable.test(detail) || denied.test(detail) ? id : "";
}

// В старом журнале нет меток. Явно отложенную работу не считаем исправлением.
function readyAnswer(line, strict) {
    if (scopeRefusal(line)) return false;
    const text=answerText(line), detail=explanation(text);
    if (strict && !label.test(text)) return false;
    if (!/[\p{L}\p{N}]/u.test(detail) || /^(?:см|смотри|как в)[.\s]*$/i.test(detail)) return false;
    if (/(?:^|\s)не (?:исправил[аи]?|устранил[аи]?|(?:могу|удалось|смог(?:ла|ли)?) исправить)(?:[\s.,!]|$)/i.test(detail)) return false;
    return !/^(?:ОТКРЫТО|НЕ ГОТОВО|БЛОКЕР)|(?:не исправлено|не устранено|осталось исправить|(?:закрыт|отключён|отложен|заблокирован)[.,]\s*(?:нуж|требуется))/i.test(detail);
}

export function unanswered(job) {
    if (!job?.reported || job.cancelled || !job.review?.verdict || job.review.verdict==="ЗА") return []
    const lines=String(job.reviewReply || "").split(/\r?\n/), strict=job.review.replyProtocol===2;
    const ready=readyIds(lines,strict), addressed=new Set(lines.map(answerId));
    const answered=new Set(job.reviewAnswered || ready);
    return openCards([job]).filter(f=>!answered.has(f.id) || (!ready.has(f.id) && (strict || addressed.has(f.id))));
}

// В обратную сторону идут только строки доклада с открытыми ID.
// Неструктурированный доклад прежних версий остаётся доступен целиком до лимита.
export function authorEvidence(reply,ids,budget=1200) {
    const lines=String(reply || "").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const wanted=new Set(ids);
    const matched=lines.filter(line=>wanted.has(answerId(line)));
    if (!matched.length) return lines.some(answerId) ? "" : String(reply || "").slice(0,budget);
    const per=Math.max(1,Math.floor((budget+1)/matched.length)-1);
    return matched.map(line=>line.length<=per ? line : line.slice(0,per-1)+"…").join("\n").slice(0,budget);
}

// Привязка ответа к выданным карточкам переживает перезапуск, новый ход и смену чата.
// Сохраняем только адресные строки. Ни отчёт, ни отметка автора не закрывают замечание.
export function recordReviewReply(jobs, tree, ids, report) {
    const sent = new Set(ids);
    if (!sent.size || !report) return 0;
    let count = 0;
    for (const j of jobs) {
        if (j.tree !== tree || j.task !== "review" || j.cancelled || !j.reported) continue;
        if (j.review?.verdict==="ЗА") continue;
        const open=new Set(reviewThreads(j.review?.findings || []).filter(f=>f.status==="open" && f.severity==="blocking").map(f=>f.id));
        const answers=report.split(/\r?\n/).map(x=>x.trim()).filter(line=>sent.has(answerId(line)) && open.has(answerId(line)));
        if (!answers.length) continue;
        const prior = (j.reviewReply || "").split("\n").filter(Boolean);
        const updated = new Set(answers.map(answerId));
        const all = [...answers,...prior.filter(line=>!updated.has(answerId(line)))];
        // Сохраняем и незаконченные строки для разбора. Считаем только готовые
        // ответы до сокращения текста, иначе можно отрезать причину отказа.
        const strict=j.review.replyProtocol===2, ready=readyIds(answers,strict);
        const previous=new Set(j.reviewAnswered || readyIds(prior,strict));
        j.reviewAnswered=[...open].filter(id=>updated.has(id) ? ready.has(id) : previous.has(id));
        // В журнале оставляем место для метки и пояснения каждого ответа.
        // Для следующего запроса ревьюеру действует отдельный бюджет выдержки.
        j.reviewReply=authorEvidence(all.join("\n"),open,Math.max(1200,all.length*160));
        count+=ready.size;
    }
    return count;
}

// Объединяем только явное уточнение прежнего открытого ID. При смене файла требуем одну волну.
// Сходство адресов или текста само по себе ничего не доказывает.
export function openReference(defect) {
    return /^(?:\*\*)?(rc-[\w-]+-\d+(?:\s*\/\s*rc-[\w-]+-\d+)*)(?:[.:]|\s+(?:сохраняется|оста[её]тся открыт(?:ым)?|не устран[её]н|уточнение)[.:,]?)(?:\*\*)?\s+(?=\S)/i.exec(defect || "");
}

export const referencedIds = defect => openReference(defect)?.[1].split(/\s*\/\s*/) || [];

// После уточнения автором карточки становится последний ревьюер. Если среди
// них была Astra, одного Flash недостаточно. В старых объединённых карточках
// происхождение могло потеряться, их также сохраняем для финального ревью.
export const flashOrigin = f => f.author?.name==="F" && (f.flashOrigin ?? (!!f.jobId && f.id?.startsWith("rc-"+f.jobId+"-")));

export function reviewThreads(cards = []) {
    const out = [];
    for (const f of cards) {
        const match = openReference(f.defect);
        const i = match ? out.findIndex(p => referencedIds(f.defect).includes(p.id) &&
            (p.wave && f.wave ? p.wave === f.wave : p.file === f.file) &&
            p.status === "open" && p.severity === "blocking" && p.jobId && p.jobId !== f.jobId) : -1;
        if (i < 0 || f.severity !== "blocking" || f.status !== "open" || !f.defect.slice(match[0].length).trim()) {
            out.push(f);
            continue;
        }
        const old = out[i];
        const join = (...values) => [...new Set(values.filter(Boolean))].join(" / ");
        out[i] = {...f,id:old.id,flashOrigin:flashOrigin(old) && flashOrigin(f),defect:join(f.defect.slice(match[0].length),old.defect),
            // Первое условие остаётся неизменным. Для старого формата берём исходный сценарий.
            criterion:old.criterion || old.reproduce || old.defect,
            reproduce:join(f.reproduce,old.reproduce),check:f.check || old.check,
            related:[...(f.related || []),{file:old.file,line:old.line,lineEnd:old.lineEnd},...(old.related || [])]};
    }
    return out;
}

// Ответ получает только агент, которому передали вопрос об открытом замечании.
export function exceptionReply(card,jobs) {
    if (!card.exceptionFp || !card.wave) return {}
    const j=jobs.findLast(x=>x.tree===card.tree && x.epic===card.epic && x.task==="review" && x.reviewWave===card.wave && !x.cancelled)
    if (!j || (card.reviewJob && card.reviewJob!==j.id)) return {}
    const ids=unanswered(j).map(f=>f.id).filter(id=>card.reviewJob || String(card.text).split(/[^\w-]/).includes(id))
    return ids.length ? {findingIds:ids,resultJobs:[j.id]} : {}
}

// Ручная правка после хода слота. Дополнение из плана относится только к
// указанному вердикту и не меняет журнал, список открытых ID и кворум.
export function withPlanReply(job, plan) {
    if (!job?.reported || !job.review?.verdict || job.cancelled || !plan) return job;
    const blocks = [...plan.matchAll(/^```dispatcher-reply[ \t]+(j\d+)[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)]
        .filter(m => m[1] === job.id);
    if (blocks.length !== 1) return job;
    const missing = unanswered(job);
    if (!missing.length) return job;
    const copy = {...job};
    const lines = blocks[0][2].split(/\r?\n/), ready=readyIds(lines,true);
    const unique = lines.filter(line=>ready.has(answerId(line)));
    recordReviewReply([copy],job.tree,missing.map(f=>f.id),unique.join("\n"));
    return copy;
}

// Старые ответы сохраняли ID перед путём только в исходном тексте.
// Восстанавливаем связь на чтении по точному совпадению адреса и причины.
// Исходные голоса, текст и результаты проверок не переписываем.
export function restoredReview(job) {
    const r = job?.review;
    if (job?.status !== "fail" || !Array.isArray(r?.findings) || !r.rechecked?.length ||
        !["ПРОТИВ","ВОПРОСЫ"].includes(r.verdict) || typeof r.text !== "string") return job;
    const votes = (r.votes || []).filter(v=>v.verdict);
    const verdict = votes.length && votes.every(v=>v.verdict==="ПРОТИВ") ? "ПРОТИВ" : r.verdict;
    const refs = r.text.split("\n").filter(l=>/^\s*[-*]\s+(?:\*\*)?\[?rc-/.test(l))
        .flatMap(l=>parseFindingLine(l)).filter(x=>openReference(x.body));
    const cards = r.findings.map(f=>{
        if (f.jobId !== job.id || openReference(f.defect) || !f.body) return f;
        const matches = refs.filter(x=>x.file===f.file && x.line===f.line &&
            x.body.slice(openReference(x.body)[0].length)===f.body);
        if (matches.length!==1) return f;
        return {...f,defect:openReference(matches[0].body)[0]+f.defect};
    });
    const findings = reviewThreads(cards);
    if (findings.length===cards.length && verdict===r.verdict) return job;
    return {...job,review:{...r,verdict,findings}};
}
