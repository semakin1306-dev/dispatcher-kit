# Передача: DeepSeek Harness (ACP) в диспетчерской — 02.12.2026

Короткая шпаргалка на новую сессию: что сделано, что включено на живой, что проверено и что осталось.

## Где что живёт

- **Живая диспетчерская** — этот репозиторий (`dispatcher-kit`), ветка `main`, коммит `948029b`, запуск:
  `~/.local/bin/dispatcher-open` → `systemctl --user` служба `dispatcher-dashboard.service` → `~/wt/dispatcher-kit`,
  страница `http://127.0.0.1:4777`.
- **`recca-dispatcher`** — отдельный репозиторий (линия Windows). Наши ранние волны W0–W7 (граница провайдера,
  настройки, remote-ACP, скиллы) делались там; в kit они **портированы не целиком**, а по смыслу: рантайм `acp`,
  окно настроек, исправления протокола. Для живой ветки `recca-dispatcher` не нужен.
- **origin kit** — GitHub `semakin1306-dev/dispatcher-kit`; `main` запушен.

## Что сделано в kit

- **Рантайм `acp`** — `scripts/dev/runtimes/acp.mjs`: один процесс `dsh --profile acp` на агента, ходы через
  `session/prompt`, события `session/update`, разрешения `session/request_permission`, очередь сообщений,
  своя история в `<данные>/acp-sessions/<папка>/<session>.jsonl`, разовый запуск через `dsh --profile headless`.
  Зарегистрирован в `runtimes/index.mjs`, бинарник `dsh` — в `runtimes/bin.mjs`, `acp` добавлен в `RUNTIMES`
  и `DEFAULT_MODELS` (`project.mjs`).
- **Скиллы** — патч профиля DSH (`skill-filesystem` → `customSkillDirs`: `~/.claude/skills`, `~/.agents/skills`).
- **Сеть** — туннель Anthropic (`agent.proxy`) в ACP не передаётся; исключение — `DASH_ACP_PROXY`.
- **Окно настроек** — шестерёнка в рейле или клавиша `,`: харнес → провайдер (для ACP) → модели ролей
  (оркестратор, слоты, ревью). API: `GET/POST /api/agent-settings` (`scripts/dev/dashboard/agent-settings.mjs`,
  чистые правила — `ui/agent-settings-rules.js`). Сохранение пишет `dispatcher.project.json` с бэкапом `.prev`,
  проверяет `loadProject` и откатывает плохой конфиг; после сохранения предлагает перезапуск.
- **Исправления протокола** (важные мелочи, найденные на живом прогоне):
  - вид инструмента выводится из имени и полей (`kind:"other"` + `rawInput.command` → `bash`), иначе в ленте
    было просто «bash» без команды;
  - `usage_update` (`used`/`size`) → `turn.end.ctxTokens`: без него контекст в журнале был 0;
  - история чата пишет **все** события (текст, инструменты, итог) — иначе после перезапуска чат агента пустел.

## Что включено на живой (02.12.2026)

`dispatcher.project.json` (файл gitignored, бэкап `dispatcher.project.json.bak-acp`):

```json
"agent": {
  "runtime": "acp",
  "bin": "dsh",
  "proxy": "http://127.0.0.1:3129",
  "models": {
    "slot":   "[\"polza\",\"deepseek/deepseek-v4.1-flash\"]",
    "orch":   "[\"polza\",\"deepseek/deepseek-v4.1-flash\"]",
    "review": "[\"polza\",\"deepseek/deepseek-v4.1-flash\"]"
  }
}
```

- `dispatcher.project.json` — рантайм один на проект, пер-slot выбора в kit нет.
- Обёртка `~/.local/bin/dsh` запускает DSH под Node 24 (`~/.nvm/versions/node/v24.22.3`): служба работает на Node 22,
  а DSH требует ≥24.9.
- Профиль DSH `~/.dsh/profiles/acp` содержит маршрут `polza` (бэкап `.bak-acp`); ключ берётся из credential-хранилища DSH.
- Туннель остался в конфиге для отката на Claude; ACP его игнорирует.

## Проверено на реальных задачах

- Оркестратор на DSH: 3 хода, **139 вызовов инструментов** (121 `bash`, 17 `edit`), 93 непустых ответа,
  7 вопросов владельцу, брифы слотам по ~11 КБ; ходы завершены `completed`, было 3 транзиентных `llm/retry`.
- Дальше пошли слоты: `slot.autostart`, автопоезд (`chain.kick`/`chain.step`), `gate.blocked` корректно
  заблокировал прогон невлитой волны; прогоны `j1109–j1121` завершились `ok`, 5–6 агентов работали параллельно.
- После перезапуска на `948029b` короткая проверка через тот же адаптер: `ctxTokens=6861`,
  `tool.start {kind:"bash", command:"ls /tmp | head -2"}`, история `user → tool → assistant`.
- Сюита: `node --test` — 1178 тестов, 1176 pass, 0 fail, 2 skipped.

## 02.12, позже: почему не стартовал ревьюер

Все три ревью на ACP-рантайме (j1181 и j1211 — `tr-backend2-cpa-scaleo-parity`/WV-1210, j1253 —
`tr-backend4-cpa-scaleo-parity`) упали за ~3 с с пустым логом: `✗ ревьюер завершился с кодом 1`. Причина —
разовый запуск идёт `dsh --profile headless -`, а профиль `headless` собран из `dsh-base` + `dsh-headless`:

- в `dsh-base` плагин `credentials` выключен — маршрут не видит ключ из `~/.dsh/.credentials.yaml`;
- умолчание профиля — `deepseek-official`/`deepseek-flash`, а `DEEPSEEK_API_KEY` у службы нет.

Починено в двух местах:

1. **Хостовый профиль** `~/.dsh/profiles/headless/cordis.patch.yml` (бэкап `.bak-20261202-reviewer`): провайдер
   `polza` (как у профиля `acp`) **и** `- id: credentials` / `disabled: false` — без второго маршрут падает на
   `POLZA_AI_API_KEY`, хотя запись в хранилище есть. Действует сразу, перезапуск службы не нужен. Проверка:
   `printf 'ok\n' | dsh --profile headless -` в папке слота даёт код 0 (в окружении службы).
2. **Kit**: разовый запуск ставит маршрут роли (`agent.models.review`) патчем `agent-default-model`, передаёт
   патч скиллов, снимает туннель Anthropic (у ACP сеть прямая — `directNetwork` в адаптере) и **пишет stderr
   рантайма в лог прогона**: падение больше не будет слепым. Профили настраиваются `agent.acpProfile` /
   `agent.acpOnceProfile` (раньше `acpProfile` до `PROJECT` не доходил вовсе). Нужен перезапуск службы — тихое окно.

Сюита после правок: `node --test` — 1182 теста, 1180 pass, 0 fail, 2 skipped.

Осталось решить: `readOnly`, `allowBash` и `maxTurns` в разовом запуске ACP не применяются (у headless нет
allowlist-флага) — «ревьюер только на чтение» держится промптом, а не песочницей. Если граница важна —
`--permission-mode read-only`.

## 02.12, ещё позже: перезапуск терял контекст агентов

Перезапуск диспетчерской вскрыл вторую поломку, уже в самом ACP-адаптере. DSH отвечает на `session/resume`
**без `sessionId`** (только `configOptions`) — это успех. Адаптер ждал `sessionId`, считал продолжение провалом
(«ACP: сессия не открылась (нет sessionId)»), а процесс не снимал: тот оставался жить и держал запись сессии,
и следующая попытка получала `session "…" is already owned by an active write handle`. Итог перезапуска:

- пять слотов ушли в **новые** сессии (контекст потерян), у каждого остался брошенный процесс;
- оркестратор и один слот не поднялись вовсе (в чате «Не удалось запустить агента: ACP: сессия не открылась»).

Починено (`c15ff69`): id продолжения берётся из запроса, провал рукопожатия снимает процесс. Проверено на
настоящем DSH (сессия та же, ход идёт) и живьём: после второго перезапуска все 7 агентов поднялись **со своими
сессиями** — оркестратор `8146156b…` продолжил свой контекст («работа не потерялась, планы на месте»). Сюита
после этой правки: 1184 теста, 1182 pass, 0 fail, 2 skipped.

Брошенные процессы, державшие старые записи, снимаются разбором `/proc/<pid>/fd` → `sessions/<папка>/<id>/session.lock`:
держит сессию не из `agents.json` — сирота (разовый скрипт остался в `/tmp/clean-orphans.mjs`; после фикса такие
процессы не появляются).

## Открытые вопросы (следующая сессия)

1. **Расход токенов и деньги.** DSH через ACP отдаёт только контекст, не in/out — в журнале `agent.turn`
   будет `in:0 out:0 cost:0`. Токены есть в нативной сессии DSH
   (`~/.dsh/sessions/<папка>/<session>/session.v4.jsonl.zstd`, событие `assistant/message.data.usage`,
   формат v4, zstd) — если нужно считать деньги, читать её.
2. **Разрешения.** Профиль DSH выполняет инструменты сам, `session/request_permission` не приходит. Владельцу так и
   надо (полные разрешения), но вместе с карточками не работают и жёсткие запреты kit (push, ssh, защищённые папки) —
   эта граница теперь на стороне DSH. Если понадобится — настраивать approval policy профиля.
3. **Удалённые агенты на homeserver.** В `recca-dispatcher` для этого сделана песочница
   `/usr/local/lib/recca-dash/dsh-sandbox.sh`, профиль `acp` с Polza, `/etc/recca-dash/dsh.env`,
   `~/.agents/skills` и Node 24 в `~/.local/node24`. В kit удалённый агент — рецепт
   (`docs/recipes/remote-agent.md`), не ядро: при переносе туда повторить setup.
4. **Старые ACP-сессии** (до `948029b`) имеют короткую историю — в них записаны только вопрос и конец хода.
5. **Модель на роль** меняется в окне настроек; модели `deepseek`/`deepseek-account` требуют
   `DEEPSEEK_API_KEY`/входа в аккаунт на машине, где идёт агент.

## Откат и полезные команды

```sh
# откат на Claude: в dispatcher.project.json agent.runtime = "claude" (models можно очистить) и
systemctl --user restart dispatcher-dashboard

node setup.mjs doctor                        # проверка конфига и рантайма
journalctl --user -u dispatcher-dashboard -f # журнал службы
curl -s localhost:4777/api/agent-settings    # текущие настройки агента
curl -s localhost:4777/api/state             # агенты, прогоны, очереди
```

Наблюдатель тихого перезапуска (если снова понадобится): ждёт `busy=0`, прогонов `0` и пустых очередей,
затем перезапускает службу — использовался 02.12.2026, лог `/tmp/quiet-restart.log`.
