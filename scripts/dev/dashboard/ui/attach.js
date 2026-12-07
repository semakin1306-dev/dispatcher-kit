// attach.js — скриншот из буфера в поле сообщения агенту и диспетчеру. Картинка сразу уходит файлом на сервер
// (/api/attach), в поле показывается миниатюрой; при отправке к тексту добавляется путь к файлу — его читает любая
// модель с доступом к файлам (Claude Code, Codex, ACP/DSH), а не только умеющая блоки изображений.
import { TOKEN, VIEW_EPIC } from "./state.js";
import { toast } from "./core.js";

/** Вложения по ключу чата: key → [{ name, file, url, busy }]. */
const PENDING = new Map();
const listOf = (key) => PENDING.get(key) || [];
const chatOf = (key) => document.querySelector(`.chat[data-key="${CSS.escape(key)}"]`);
const boxOf = (key) => {
    const c = chatOf(key);
    return c && c.querySelector('[data-r="atts"]');
};

/** Перерисовать полоску вложений у чата; пусто — полоска скрыта. */
export function renderAtts(key) {
    const box = boxOf(key);
    if (!box)
        return;
    const list = listOf(key);
    box.hidden = !list.length;
    box.innerHTML = list
        .map((x, i) => `<span class="ch-att${x.busy ? " busy" : ""}"><span class="ch-att-i">${x.busy ? "…" : x.url ? `<img src="${x.url}" alt="">` : "!"}</span><span class="ch-att-n" title="${x.name || ""}">${x.name || "скриншот"}</span><button type="button" class="ch-att-x" data-att-x="${i}" title="Убрать вложение">✕</button></span>`)
        .join("");
    if (!box.__wired) {
        box.__wired = true;
        box.addEventListener("click", (e) => {
            const b = e.target.closest("[data-att-x]");
            if (!b)
                return;
            const k = box.closest(".chat").dataset.key, i = Number(b.dataset.attX);
            const l = listOf(k);
            l.splice(i, 1);
            PENDING.set(k, l);
            renderAtts(k);
        });
    }
}

/** Загрузить один скриншот; миниатюра появляется сразу, путь — после ответа сервера. */
async function upload(key, file) {
    const entry = { name: file.name || "скриншот", busy: true, file: "", url: "" };
    PENDING.set(key, [...listOf(key), entry]);
    renderAtts(key);
    try {
        const ep = VIEW_EPIC || "";
        const r = await fetch("/api/attach", {
            method: "POST",
            headers: { "content-type": file.type || "image/png", "x-dash-token": TOKEN, ...(ep ? { "x-dash-epic": ep } : {}) },
            body: file,
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok)
            throw new Error(j.error || "сервер ответил " + r.status);
        Object.assign(entry, { busy: false, file: j.file, url: j.url, name: j.name || entry.name });
    }
    catch (e) {
        entry.busy = false;
        entry.error = true;
        toast("Скриншот не прикрепился: " + e.message);
        PENDING.set(key, listOf(key).filter((x) => x !== entry));
    }
    renderAtts(key);
}

const imageFiles = (cd) => {
    const out = [];
    for (const it of (cd && cd.items) || [])
        if (it.kind === "file" && /^image\//.test(it.type || "")) {
            const f = it.getAsFile();
            if (f)
                out.push(f);
        }
    if (!out.length && cd && cd.files)
        for (const f of cd.files)
            if (/^image\//.test(f.type || ""))
                out.push(f);
    return out;
};

/** Вставка из буфера в textarea чата: картинки — вложениями, текст — как обычно. */
export function attachPaste(e) {
    const ta = e.target && e.target.closest && e.target.closest(".ch-in textarea");
    if (!ta)
        return;
    const files = imageFiles(e.clipboardData);
    if (!files.length)
        return;
    e.preventDefault();
    const chat = ta.closest(".chat"), key = chat && chat.dataset.key ? chat.dataset.key : "orchestrator";
    for (const f of files)
        upload(key, f);
}

let mounted = false;
/** Поставить один общий обработчик вставки на страницу (зовётся один раз из main.js). */
export function mountAttachPaste() {
    if (mounted)
        return;
    mounted = true;
    document.addEventListener("paste", attachPaste);
}

/** Готовые вложения чата без очистки списка. */
export const attachReady = (key) => listOf(key).filter((x) => x.file);

/** Сколько вложений уже загружено (по ним можно отправить сообщение без текста). */
export const attachCount = (key) => attachReady(key).length;

/** Хвост сообщения с путями вложений; забирает вложения из очереди. Пусто — хвоста нет. */
export function attachText(key) {
    const list = attachReady(key);
    if (!list.length)
        return "";
    PENDING.set(key, listOf(key).filter((x) => x.busy || !x.file));
    renderAtts(key);
    return "\n\n" + list.map((x) => "📎 скриншот: " + x.file).join("\n");
}
