// lineage.mjs — «кто кого породил» из того, что уже есть: эпик → слот → агент → задание.
// Чистые правила: принимают снимок эпиков/деревьев/заданий/агентов, отдают узлы и рёбра.
// Идея T3: цепочка должна быть видна, а не восстанавливаться по логам.

const node = (id, kind, label, parentId = null, extra = {}) => ({ id, kind, label, parentId, ...extra });

/**
 * epics — [{id,title,slots:[{slot}]}], trees — [{key,epic,tag,title,kind}],
 * jobs — [{id,tree,task,status,splitOf,requeuedFrom,by,label}], agents — {key:{state,model,sessionId}}.
 * → { roots, nodes, edges }.
 */
export function buildLineage({ epics = [], trees = [], jobs = [], agents = {} } = {}) {
    const byId = new Map(), edges = [];
    const add = (n) => {
        if (!n.id || byId.has(n.id))
            return byId.get(n.id);
        byId.set(n.id, n);
        if (n.parentId && byId.has(n.parentId))
            edges.push({ from: n.parentId, to: n.id, kind: n.kind });
        return n;
    };
    const slotEpic = new Map((trees || []).map((t) => [t.key, t.epic || ""]));
    for (const e of epics || []) {
        add(node("epic:" + e.id, "epic", e.title || e.id));
        for (const s of e.slots || []) {
            const t = (trees || []).find((x) => x.key === s.slot) || {};
            add(node("slot:" + s.slot, "slot", t.title || t.tag || s.slot, "epic:" + e.id, { epic: e.id, tag: t.tag || s.tag || "" }));
        }
    }
    for (const t of trees || []) {
        if (!t || !t.key || t.kind === "orch")
            continue;
        const pid = t.epic ? "epic:" + t.epic : null;
        add(node("slot:" + t.key, "slot", t.title || t.tag || t.key, pid, { epic: t.epic || "", tag: t.tag || "", branch: t.branch || "" }));
    }
    for (const [key, a] of Object.entries(agents || {})) {
        if (!a || (!a.running && !a.state && !a.model))
            continue;
        const sid = slotEpic.get(key);
        add(node("agent:" + key, "agent", a.model || key, key && byId.has("slot:" + key) ? "slot:" + key : sid ? "epic:" + sid : null, { state: a.state || "", session: a.sessionId || "" }));
    }
    for (const j of jobs || []) {
        if (!j || !j.id)
            continue;
        const parent = j.splitOf ? "job:" + j.splitOf
            : j.requeuedFrom ? "job:" + j.requeuedFrom
                : j.tree && byId.has("agent:" + j.tree) ? "agent:" + j.tree
                    : j.tree && byId.has("slot:" + j.tree) ? "slot:" + j.tree : null;
        add(node("job:" + j.id, "job", (j.task || "") + (j.label ? " · " + j.label : ""), parent, { tree: j.tree || "", status: j.status || "", by: j.by || "" }));
    }
    const nodes = [...byId.values()], roots = nodes.filter((n) => !n.parentId || !byId.has(n.parentId));
    return { roots, nodes, edges };
}
