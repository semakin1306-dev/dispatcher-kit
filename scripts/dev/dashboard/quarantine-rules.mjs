// Карточка живёт независимо от обрезаемого журнала прогонов.
export const DAY = 86400000;
export const TARGET = 8;
export function observe(q, history, x) {
    if (q?.job === x.job || q?.last > x.at || q?.closed >= x.at) return q;
    if (!q?.active) {
        const pair = x.code && !x.code.endsWith(":") && history.slice(-14).some(y =>
            y.at > (q?.closed || 0) && y.code === x.code && y.ok !== x.ok && y.job !== x.job);
        if (!pair) return q;
        q = { active: true, since: x.at, previous: q?.closed, exits: q?.exits || 0,
            lastFail: history.findLast(y => !y.ok)?.at };
    }
    const next = { ...q, last: x.at, job: x.job, green: x.ok ? (q.green || 0) + 1 : 0 };
    if (!x.ok) next.lastFail = x.at;
    if (x.probe) {
        next.probeCode = x.code;
        next.failures = x.ok ? [] : [...(q.probeCode === x.code ? q.failures || [] : []), x.job].slice(-2);
    }
    if (next.green >= TARGET) return close(next, x.at, "8 успешных прогонов");
    return next;
}
export function close(q, at, reason) {
    return { ...q, active: false, closed: at, reason, exits: q.exits + 1 };
}
export function repairOwner(epics, areas, history) {
    const trains = epics.flatMap(e => e.slots.filter(t => t.wagons && areas.includes(t.trainArea)).map(t => ({ epic: e.id, slot: t.slot })));
    const owners = trains.filter(t => history.some(x => x.code?.startsWith(t.slot + ":")));
    if (owners.length === 1) return owners[0];
    return trains.length === 1 ? trains[0] : null;
}
export function affected(job, spec) {
    const base = p => p.replaceAll("\\", "/").split("/").pop();
    const name = base(spec);
    if (Object.keys(job.snap || {}).some(f => base(f) === name)) return true;
    return (job.affectedPlans || []).some(it => {
        if (!it.input) return true;
        const clean = it.input.replace(/\\(.)/g, "$1");
        return clean.split(/[,|]| or /).some(p => p.trim() && (name.includes(p.trim()) || p.includes(name)));
    });
}
