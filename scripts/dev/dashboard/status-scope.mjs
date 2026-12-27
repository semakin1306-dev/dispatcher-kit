export function ownerQuestions(cards, epic, trees) {
    const keys = new Set(Object.values(trees || {}).filter(t => t.epic === epic).map(t => t.key));
    return (cards || []).filter(c => c.kind === "ownerq" && (!epic ||
        (c.epic ? c.epic === epic : c.tree === "orchestrator@" + epic || keys.has(c.tree))));
}

export function acceptanceCounts(waves) {
    return {
        accepted: waves.filter(w => w.verdict === "accepted").length,
        rejected: waves.filter(w => w.verdict === "rejected").length,
        waiting: waves.filter(w => !w.verdict).length,
        noChecklist: waves.filter(w => !w.verdict && !w.items?.length).length,
    };
}

export function drainReason(drain) {
    if (drain?.standby) return "Режим ожидания — новые операции не запускаются";
    return !drain ? "" : drain.by === "стоп всё" ? "Стоп всё — запуски приостановлены" : "Подготовка к перезапуску — запуски приостановлены";
}
