// Независимый откат оптимизаций. Сверка принадлежности волне и полноты ревью обязательна всегда.
export const enabledSaving = name => !(process.env.DASH_ECONOMY_OFF || "").split(/[,\s]+/).some(x => x === "all" || x === name);
