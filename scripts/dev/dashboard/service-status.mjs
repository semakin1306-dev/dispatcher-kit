// Проверки доступности отделены от запуска служб. Команды, адреса и вывод в интерфейс не передаём.
export function machineServices(machines = []) {
    return machines.filter(m => m.id !== "local").map(m => ({
        id: "worker-" + m.id, name: m.label || m.id, need: false, ok: !!m.online,
        note: m.online ? "Занято мест " + m.reserved + " из " + m.workers : "Нет свежего ответа машины",
    }));
}

export async function checkServices(items, run) {
    return Promise.all(items.map(async (s, i) => {
        let ok = false;
        try { ok = (await run(s))?.ok === true; } catch { /* Публикуем только состояние. */ }
        return { id: "probe-" + i, name: s.name, ok, need: s.required !== false, note: ok ? s.label || "Проверка прошла" : "Проверка не прошла" };
    }));
}
