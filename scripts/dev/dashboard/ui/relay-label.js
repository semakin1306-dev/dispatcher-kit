// Показываем намерение слота. Доставку подтверждает только журнал передач.
export function relayLabel(body) {
    const line = body.trim().split("\n").at(-1).trim();
    if (/^ДАЛЬШЕ:\s*ПЕРЕПРОГОН(?:\s|$)/i.test(line)) return "Решение слота · перепрогон";
    if (/^ДАЛЬШЕ:\s*ЖДУ(?:\s|$)/i.test(line)) return "Слот ждёт";
    if (/^ДАЛЬШЕ:\s*ОРКЕСТРАТОРУ(?:\s|$)/i.test(line)) return "Запрос оркестратору";
    return "Действия с блоком";
}
