// В остановленном слоте показываем назначение следующего запуска, в работающем — фактический процесс.
export function chatRoute(agent,project) {
    const route=agent.route;
    if (!route) return {select:true};
    const runtime=route.runtime || project?.id || "";
    const model=(agent.running && agent.model) || route.model || "";
    const label=runtime==="opencode" && model.startsWith("opencode-go/") ?
        "OpenCode Go · "+model.slice("opencode-go/".length) : [runtime,model].filter(Boolean).join(" · ");
    const title=(agent.running ? "Запущен" : "При запуске")+" · "+runtime+" · "+model+(route.locked ? " · закреплено эпиком" : "");
    return {label,title,select:!route.locked && runtime===project?.id};
}
