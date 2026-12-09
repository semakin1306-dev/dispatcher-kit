// lineage.js — раздел рейла «Дерево»: эпик → слот → агент → задание, включая повторы и деления.
// Подключается одной строкой из main.js; данные — GET /api/lineage (только чтение).
import { $, call, esc, setHTML, toast } from "./core.js";
import { S } from "./state.js";
import { RAIL, RAIL_PANELS, RAILM } from "./side.js";

const MODE = "lineage";
const LN = { data: null, err: "", busy: false, at: 0, closed: false };
const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M4 5h6v4H4zM14 15h6v4h-6zM7 9v6a2 2 0 0 0 2 2h5M17 15v-2a2 2 0 0 0-2-2H9"/></svg>';
const KIND = { epic: "эпик", slot: "слот", agent: "агент", job: "задание" };
const ST_CLS = { ok: "ok", running: "running", queued: "queued", waiting: "queued", fail: "fail", failed: "fail", interrupted: "interrupted" };

async function load(quiet) {
    if (LN.busy)
        return;
    LN.busy = true;
    try {
        LN.data = await call("/api/lineage");
        LN.err = "";
        LN.at = Date.now();
    }
    catch (e) {
        LN.err = e.message;
        if (!quiet)
            toast(e.message);
    }
    finally {
        LN.busy = false;
    }
    repaint();
}

function repaint() {
    if (RAILM !== MODE)
        return;
    const p = $("sidepanel");
    if (p)
        renderPanel(p);
}

function nodes() {
    const all = (LN.data && LN.data.nodes) || [];
    return LN.closed ? all : all.filter((n) => n.kind !== "job" || !/^(ok|fail|failed|interrupted)$/.test(n.status || ""));
}

function renderPanel(panel) {
    if (!LN.data && !LN.busy && !LN.err)
        load(true);
    const all = nodes(), byId = new Map(all.map((n) => [n.id, n])), kids = new Map();
    for (const n of all) {
        if (!n.parentId || !byId.has(n.parentId))
            continue;
        if (!kids.has(n.parentId))
            kids.set(n.parentId, []);
        kids.get(n.parentId).push(n);
    }
    const roots = all.filter((n) => !n.parentId || !byId.has(n.parentId));
    const row = (n, depth) => {
        const cls = n.status ? ST_CLS[n.status] || "" : "";
        const st = n.state || n.status || "";
        const tail = [n.tag, n.state ? n.state : ""].filter(Boolean).slice(1);
        // Клик ведёт в фокус только у открытого эпика: слот закрытого в TREES уже нет.
        const key = n.kind === "slot" ? String(n.id).slice(5) : "";
        const live = key && ((S.trees || []).some((t) => t.key === key));
        const open = live ? ` data-act="slotgo" data-tree="${esc(key)}"` : "";
        return `<div class="srow"${open} style="padding-left:${8 + depth * 14}px" title="${esc(KIND[n.kind] || n.kind)}${n.branch ? " · " + esc(n.branch) : ""}">`
            + `<span class="dotc" style="--c:${n.kind === "epic" ? "var(--accent)" : n.kind === "agent" ? "var(--good)" : "var(--text-3)"}"></span>`
            + `<div><div class="t">${n.kind !== "epic" ? "└ " : ""}${esc(n.label || n.id)}</div>`
            + `<div class="d">${esc(KIND[n.kind] || n.kind)}${tail.length ? " · " + esc(tail.join(" · ")) : ""}${n.by ? " · " + esc(n.by) : ""}</div></div>`
            + (st ? `<span class="chip ${cls}">${esc(st)}</span>` : "<span></span>") + "</div>";
    };
    const walk = (n, depth) => row(n, depth) + (kids.get(n.id) || []).sort((a, b) => String(a.kind).localeCompare(String(b.kind)) || String(a.id).localeCompare(String(b.id))).map((c) => walk(c, depth + 1)).join("");
    const body = LN.err ? `<div class="sub">${esc(LN.err)}</div>` : all.length ? roots.sort((a, b) => String(a.id).localeCompare(String(b.id))).map((r) => walk(r, 0)).join("") : '<div class="sub">Пусто: эпиков, агентов и заданий нет.</div>';
    const html = `<div class="grph">Дерево <span class="chip">${all.length}</span><span class="sp"></span>`
        + `<button class="sm" data-ln="all" title="Показать и завершённые задания">${LN.closed ? "скрыть завершённые" : "показать всё"}</button>`
        + `<button class="sm" data-ln="reload" title="Перечитать">↻</button></div>`
        + `<div class="sub" style="margin:0 2px 6px">Кто кого породил: эпик → слот → агент → задание. Повторы и деления — под родителем.</div>`
        + body + `<div class="sub" style="margin:10px 2px 0">${LN.at ? "обновлено " + new Date(LN.at).toLocaleTimeString("ru-RU") : ""}</div>`;
    setHTML(panel, html);
}

function onClick(e) {
    const t = e.target.closest && e.target.closest("[data-ln]");
    if (!t)
        return;
    if (t.dataset.ln === "all") {
        LN.closed = !LN.closed;
        repaint();
    }
    else if (t.dataset.ln === "reload") {
        LN.data = null;
        load();
    }
}

export function installLineage() {
    if (!RAIL.some((x) => x[0] === MODE))
        RAIL.push([MODE, "🌳", "Дерево", "кто кого породил: эпик → слот → агент → задание", "lineage"]);
    RAIL_PANELS[MODE] = { render: renderPanel };
    document.addEventListener("click", onClick);
}
