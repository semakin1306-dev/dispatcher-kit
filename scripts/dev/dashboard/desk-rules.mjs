// desk-rules.mjs — чат «Пульт»: агент, который правит саму диспетчерскую прямо из её страницы. Один ключ и одна
// запись списка чатов для страницы (ui/) и сервера (agents.mjs): иначе ключ в двух местах разъедется молча.
export const DESK_KEY = "dispatcher-desk";

/** Строка в списке чатов: не слот и не эпик, а сама диспетчерская (её код — папка установки). */
export const DESK_TREE = {
    key: DESK_KEY,
    kind: "desk",
    tag: "Пульт",
    title: "Диспетчерская: правка пульта",
    branch: "",
    color: "#7c5cff",
    exists: true,
};

export const isDesk = (key) => key === DESK_KEY;
