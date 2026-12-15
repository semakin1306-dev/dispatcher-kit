# Рецепты

Рецепт — описание того, как подогнать диспетчерскую под свой проект, когда стартовой настройки мало: когда нужен, что сделать, какие ключи `dispatcher.project.json` или какие функции `dispatcher.project.mjs` за это отвечают, где подводные камни.

Код-надстройка `dispatcher.project.mjs` лежит рядом с конфигом и экспортирует только функции из закрытого списка: `buildSteps`, `slotPrepare`, `remoteCmd`, `parseOutput`, `checkScopes`. Другой экспорт диспетчерская не использует и предупреждает о нём в `node setup.mjs doctor`. Файл читается при старте сервера: после правки сервер нужно перезапустить (`node tools/restart-dashboard.mjs`).

Примеры конфига в рецептах — для вымышленного проекта `demo-shop` (областей две: `api` и `web`), как в `test/fixtures/project.demo.json`. После любой правки конфига — `node setup.mjs doctor`.

| Рецепт | Ключи и функции |
|---|---|
| [Приёмка волны](acceptance.md) | `accept.run`, `accept.specGlob`, `accept.autoRun`, `accept.autoRecord`, `accept.prices` |
| [Свой разбор вывода тестов](parse-output.md) | `tasks.*.parser`, `parseOutput` |
| [Подготовка слота и сборка ветки](slot-prepare.md) | `slotPrepare`, `areas.*.build`, задача `build`, `slotPrepare()`, `buildSteps()` |
| [Службы для тестов: БД, Redis](test-services.md) | `machines.*.services` |
| [Удалённая машина прогонов](remote-machine.md) | `machines.*`, `tasks.*.lane`, `remoteCmd()` |
| [Приёмка на стенде](stand-acceptance.md) | `accept.run`, `accept.specGlob`, `accept.standUrl` |
| [Стенд как воспроизводимый продукт](stand-reproducible.md) | `stand:up`/`stand:reset`, факты стенда, `tools/readiness-passport.mjs` |
| [Выкат стенда и прода, проверка после выката](release.md) | `release.stand`, `release.prod`, папка `_main` |
| [Агент на удалённой машине](remote-agent.md) | — (не входит в ядро) |
| [Как проверить экономию токенов на эпике](token-economy.md) | Ход эпика и изолированный опыт |
| [Граф знаний и разведка перед волной](knowledge-graph.md) | — (идея) |
| [Телеграм-бот](telegram.md) | `modules.tg`, `scripts/dev/tg-setup.mjs` |
| [Codex вместо Claude Code](codex.md) | `agent.runtime`, `agent.network`, `agent.bin` |
| [DeepSeek Harness (ACP)](acp.md) | `agent.runtime: "acp"`, `agent.bin`, `agent.models` |
| [opencode: бесплатные модели](opencode.md) | `agent.runtime: "opencode"`, `agent.bin`, `agent.models` |
| [Linux: страница как служба systemd](linux-systemd.md) | `DASH_PORT`, `DASH_SERVICE_RESTART` |

### Независимые проверки

Для локальной задачи, принимающей через запятую независимые фильтры, можно описать исключения из отпечатка кода в `dispatcher.project.mjs`.

```js
export function checkScopes() {
  return { smoke: { routing: /^web\//, layout: /^api\// } }
}
```

Здесь проверку `routing` можно повторно использовать при правках только в `web/`, а `layout` — только в `api/`. Указывайте только заведомо независимые пути. Общие библиотеки, команды, тесты и настройки должны оставаться в отпечатке. Каждый известный фильтр запускается отдельно. Неизвестный набор выполняется обычной командой. Адресные и ручные запуски выполняются полностью.
