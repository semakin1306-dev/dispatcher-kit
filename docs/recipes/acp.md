# DeepSeek Harness (рантайм `acp`)

Диспетчерская умеет вести агентов не только через Claude Code и Codex CLI, но и через
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) по Agent Client Protocol (ACP).
Рантайм называется `acp`: диспетчерская поднимает `dsh --profile acp` и говорит с ним JSON-RPC по stdio.

## Что нужно

- Node 24+ и `dsh` в PATH (`npm i -g @deepseek-ai/dsh`) — или путь в `agent.bin`.
- Профиль DSH `acp` с маршрутом модели (имя профиля можно сменить: `agent.acpProfile`). Для Polza AI это патч
  профиля (`~/.dsh/profiles/acp/cordis.patch.yml`):

```yaml
- id: llm-pi-ai
  config:
    providers:
      polza:
        displayName: Polza AI
        apiKeyEnv: POLZA_AI_API_KEY
        api: openai-completions
        baseURL: https://polza.ai/api/v1
        models:
          - id: deepseek/deepseek-v4.1-flash
            name: DeepSeek 4.1 Flash
```

Ключ — в credential-хранилище DSH или в окружении диспетчерской (`POLZA_AI_API_KEY`).

## Конфиг проекта

```json
{
  "agent": {
    "runtime": "acp",
    "bin": "dsh",
    "models": {
      "slot": "[\"polza\",\"deepseek/deepseek-v4.1-flash\"]",
      "review": "[\"polza\",\"deepseek/deepseek-v4.1-flash\"]"
    }
  }
}
```

`agent.models` — маршрут ACP (JSON-строка), а не имя модели: DSH принимает пару «провайдер, модель».

## Поведение и ограничения

- **Разрешения настоящие**: каждый инструмент приходит карточкой «Разрешить?» и решается политикой
  диспетчерской (`agent-policy`) или человеком. Имена инструментов ACP (`execute`, `edit`, `read`) переводятся
  в нейтральные виды (`bash`, `edit`, `read`), поэтому запреты конфига работают как для Claude.
- **Один процесс на агента**, ходы — `session/prompt`; сообщение во время хода встаёт в очередь.
- **История чата своя**: `<данные>/acp-sessions/<папка>/<sessionId>.jsonl`; продолжение — `session/resume`.
- **Сеть прямая**: туннель Anthropic (`agent.proxy`) в ACP не передаётся. Нужен прокси и для DSH —
  задайте `DASH_ACP_PROXY`.
- **Скиллы**: диспетчерская передаёт корни скиллов патчем профиля (`skill-filesystem` → `customSkillDirs`),
  по умолчанию `~/.claude/skills` и `~/.agents/skills`; свой список — `DSH_SKILLS_DIRS`.
- **Разовый запуск** (ревью, ретро) — `dsh --profile headless -`, задание в stdin; профиль можно сменить
  (`agent.acpOnceProfile`). Флага модели у headless нет, поэтому диспетчерская ставит маршрут роли
  (`agent.models.review` и т.п.) патчем `agent-default-model`. **Как дойти до провайдера — дело профиля**: если
  у профиля умолчание без рабочего ключа (в `dsh-base` это `deepseek-official`, а `DEEPSEEK_API_KEY` у службы
  обычно нет), ревьюер падает `MISSING_CREDENTIAL` за 3 с и не стартует — лог прогона тогда короткий, но теперь
  в нём есть и вывод рантайма. Рабочий `cordis.patch.yml` профиля `headless`: провайдер `polza` **и**
  `- id: credentials` / `disabled: false` — без второго маршрут не видит ключ из `~/.dsh/.credentials.yaml`
  (в `dsh-base` этот плагин выключен, а у профиля `acp` включён). Проверка профиля:
  `dsh --profile headless --dump-config | grep -A5 agent-default-model` и
  `printf 'ok\n' | dsh --profile headless -` в папке слота (ожидается код 0).
- **Удалённые машины**: рантайм запускается там, где живёт папка слота; на домашнем сервере нужен свой
  `dsh` и профиль. Туннельная песочница Claude для DSH не подходит (в ней нет прямой сети).
