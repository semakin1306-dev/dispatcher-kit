// desk.js — чат «Пульт» на странице: ключ и строка списка. Тот же ключ объявлен на сервере (desk-rules.mjs) —
// совпадение проверяет desk-rules.test.mjs, иначе чат на странице и агент на сервере разошлись бы молча.
export const DESK_KEY = "dispatcher-desk";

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
