# 📦 @goodandready/dsh-opencode-provider

<div align="center">

<h3>Плагин-провайдер OpenCode Console и OpenCode Go для DeepSeek Harness</h3>

<p>
  <a href="https://goodandready.app/"><img src="https://img.shields.io/badge/🌐_DSH_Hub-goodandready.app-ff4500.svg?style=for-the-badge&labelColor=1a1a2e" alt="Витрина GoodAndReady"></a>
  <a href="https://www.npmjs.com/package/@goodandready/dsh-opencode-provider"><img src="https://img.shields.io/npm/v/@goodandready/dsh-opencode-provider?style=for-the-badge&color=crimson&logo=npm" alt="npm версия"></a>
  <a href="https://github.com/GooDAnDReaDY/dsh-opencode-provider/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="Лицензия"></a>
</p>

</div>

<table align="center">
  <tr>
    <td align="center">
      ⭐ <strong>Если вам нравится этот плагин, поставьте ему Star на GitHub</strong> — это покажет мне, что плагин полезен, и добавит мотивации продолжать его развитие.
      <br><br>
      🐛 <strong>Если вы нашли баг или хотите предложить новую функцию</strong>, создайте Issue на GitHub на любом языке — я рассмотрю предложение и реализую полезные улучшения в одной из следующих версий плагина.
    </td>
  </tr>
</table>

---

Плагин-провайдер OpenCode / OpenCode Go для [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) (dsh).

Плагин регистрирует два нативных LLM-маршрута:

| Маршрут | Продукт / Тариф | Базовый эндпоинт | Назначение |
|---|---|---|---|
| `opencode-direct` | OpenCode Console / Zen | `https://opencode.ai/inference` | Поминутная тарификация (pay-as-you-go) |
| `opencode-go-direct` | OpenCode Go / Go Plus | `https://opencode.ai/inference/go` | Фиксированная подписка с лимитами 5h / недели / месяца |

Ключи разрешаются динамически на каждый вызов: смена токена в настройках или в файле окружения вступает в силу мгновенно без перезапуска сервера.

Суффикс `-direct` нужен потому, что встроенный каталог `llm-pi-ai` уже объявляет
`opencode` и `opencode-go`. Повтор этих id даёт `DUPLICATE_DIRECTORY`, из-за чего
ядро отбрасывает встроенный каталог, исчезают остальные провайдеры и отключается
кнопка добавления. Старые сессии с прежними id остаются на встроенных маршрутах;
для возможностей плагина выбирайте **OpenCode (plugin)** или
**OpenCode Go (plugin)**.

## Архитектура

```mermaid
graph LR
    subgraph DSH["Ядро DeepSeek Harness"]
        Agent["DSH Агент / Чат"]
        Creds["Сервис учетных записей / auth.json"]
    end

    subgraph Plugin["dsh-opencode-provider"]
        Router{"Выбор маршрута"}
        Pool["Пул аккаунтов<br/>(Авто-ротация и Cooldown)"]
        Heatmap["Телеметрия и Heatmap<br/>(5h / Неделя / Месяц)"]
        
        subgraph Transports["4 Протокола передачи (Wire Transports)"]
            T1["OpenAI Chat"]
            T2["Anthropic Messages<br/>(Thinking Signatures)"]
            T3["OpenAI Responses"]
            T4["Google GenAI<br/>(thoughtSignature Replay)"]
        end
    end

    subgraph OpenCode["Шлюз OpenCode Gateway"]
        Console["opencode-direct (Console / Zen)"]
        Go["opencode-go-direct (Go / Go Plus)"]
    end

    Agent --> Router
    Creds -.-> Pool
    Router -->|opencode-direct| Pool
    Router -->|opencode-go-direct| Pool
    Pool --> Heatmap
    Pool --> Transports
    T1 & T2 & T3 & T4 --> Console & Go
```

## Полный обзор возможностей

- **Четыре нативных транспорта**, выбираемых автоматически под каждую модель:
  - OpenAI Chat Completions (DeepSeek, GLM, Kimi, MiMo, LongCat, Hy3, Step и др.).
  - Anthropic Messages (Claude, MiniMax, Qwen).
  - OpenAI Responses (GPT, Grok, Muse).
  - Google Generative AI (Gemini).
- **Полноценная поддержка всех типов данных**: текст, рассуждения (reasoning), стриминг вызовов инструментов (tool calls), статистика токенов (usage), корректные finish reasons.
- **Обработка изображений** через встроенный сервис attachments с нативным рендерингом под протокол конкретного транспорта; **файлы** проецируются в детерминированный handle-text DSH (с read-only путём от harness), без inline-байтов.
- **Изображения в tool-result** встраиваются в Anthropic, OpenAI Responses, Google и OpenAI Chat; offloaded или неразрешённые изображения сохраняют текстовый placeholder.
- **Воспроизведение метаданных провайдеров** при строгих требованиях API:
  - Подписи рассуждений Anthropic (`thinking signatures`).
  - Google `thoughtSignature` в истории вызовов функций.
- **Пул аккаунтов с интеллектуальной авто-ротацией** до старта генерации:
  - Автоматический переход на следующий аккаунт при 401/403/429 или ответах о превышении квот (400/402/403/429).
  - До 20 аккаунтов с drag-and-drop приоритетом. Недействительный ключ охлаждается 5 минут, превышение квоты — 10 минут (или по заголовку `Retry-After`), rate limit — 60 секунд (или по `Retry-After`). Аккаунт, обслуживший последний запрос, поднимается первым для следующих диалогов и сохраняется после рестарта.
  - Если запрос уже начал стриминг, он не переключается посреди ответа; следующий запрос берёт следующий готовый ключ.
- **Восстановление оборванного потока**: обрыв соединения, пустой ответ, повторяемая SSE-ошибка (`overloaded_error`, `rate_limit_error`, `api_error`, `server_error`) или зависание до первого полезного вывода приводят к повтору на следующем здоровом аккаунте. Частично полученный первый tool-call не отдаётся в DSH; после любого полезного текста, reasoning или валидного tool-call повтор запрещён. Управляется `midStreamRetryEnabled` (по умолчанию включено) и `firstTokenTimeoutMs` (по умолчанию 0 — выключено).
- **Межмодельный fallback**: `fallbackChains` с `fallbackEnabled` и `fallbackOn` (`rate_limit`, `quota`, `server_error`, `timeout`) переключают запрос на следующую модель после отказа всех аккаунтов текущей. Выполняется до трёх переходов, циклы отклоняются, модели без поддержки изображений пропускаются для запросов с картинками; тело запроса пересобирается под транспорт целевой модели, а фактическая модель фиксируется в логе и аналитике.
- **Мультитранспортный санитайзер истории**: осиротевшие tool-result превращаются в безопасный текст, незакрытые tool-call получают результат `[tool execution interrupted]`, чужие thinking-блоки без подписи удаляются, пустые текстовые блоки и подряд идущие одинаковые роли схлопываются, id вызовов нормализуются для Anthropic и Google.
- **Фильтрация исходящих секретов**: `secretRedaction.mode` (`off` по умолчанию, `redact`, `block`) и `notifyUser`. Сканирует system, текст сообщений и tool-result (блоки изображений и файлов пропускаются): PEM-ключи, известные префиксы токенов, credentials в URL, проверенные пользовательские regex и точный allowlist. `redact` заменяет совпадения на `[REDACTED:TYPE#N]`; `block` локально останавливает запрос с `LlmError` кодом `SECRET_DETECTED` и только типами правил. В request log пишутся только `redactedCount`/`ruleTypes`; в настройках есть локальный тест паттерна, а `notifyUser` показывает уведомление в composer.
- **Кэширование промптов (Anthropic)**: `promptCaching` по умолчанию `auto` для Claude и `promptCachingMinChars` 1024. До 4 ephemeral-точек `cache_control` (system, tools, последние сообщения) с сохранением существующих меток; `cache_read_input_tokens`/`cache_creation_input_tokens` читаются из `message_start` и `message_delta`. Аналитика показывает блок Prompt cache с hit rate и оценкой экономии; cache read считается как 0.1×, cache write — 1.25× input, если gateway не передал свои ставки.
- **Оптимизация схем инструментов**: `toolSchemaOptimization` (`off` по умолчанию, `safe`, `aggressive`) и `toolDescriptionMaxChars` (240). Safe удаляет `$schema`/`$id`, лишние пробелы, пустые description и избыточные title, детерминированно сортирует ключи; aggressive дополнительно сокращает описания, сохраняя первое предложение и enum. Ключевые слова валидации не меняются, результаты кэшируются в LRU 32, `toolSchemaSavedChars`/`toolSchemaSavedTokens` попадают в лог и аналитику.
- **Бюджетные лимиты**: необязательные USD-лимиты `dailyUsd` / `weeklyUsd` / `sessionUsd` на провайдера и отдельные аккаунты. Дневные/недельные периоды считаются по UTC (неделя с понедельника 00:00 UTC), сессионные — по id текущей сессии DSH; расход берется из персистентного request log, поэтому рестарт не сбрасывает дневной/недельный счётчик. Мягкий порог предупреждает один раз за период/сессию, жёсткий лимит выполняет `onHardCap` (`block` → `BUDGET_EXCEEDED`, `rotate_account` или `fallback_free` на `fallbackModelId`). Запросы без известной цены учитываются как `$0` с пометкой `unpricedRequests`; `/state` и `/analytics` отдают статус бюджетов (`ok`/`soft`/`hard`), а снятие/увеличение лимита применяется со следующего запроса без рестарта.
- **Шейпер параллельности и RPM**: необязательные `maxConcurrentPerAccount` и `maxRpmPerAccount` на аккаунт с FIFO-очередью и `queueTimeoutMs` (`QUEUE_TIMEOUT`); отмена через `AbortSignal` мгновенно удаляет запрос из очереди, слот освобождается в `finally` при успехе, ошибке или отмене. Если предпочтительный аккаунт занят, а другой свободен (без жёсткого pinned-ограничения), запрос сразу уходит на свободный аккаунт; `0` полностью прозрачно. `/state` отдаёт `inFlight`/`queued` по аккаунтам и полный снимок `/state.shaper`.
- **Оценка контекста и Context Guard**: быстрая локальная эвристика перед отправкой (`system + tools + messages + images`, отдельные коэффициенты латиницы/кириллицы/CJK, JSON-схемы инструментов, code-блоки и фиксированные 1024 токена на изображение). `contextGuard.mode` по умолчанию `warn` (пишет предупреждение с разбивкой и метаданные `estimatedInputTokens`, `contextWindow`, `contextUtilizationPct`, `contextBreakdown` в request log; никогда не блокирует), `off` отключает оценку, а `auto_upgrade_window` при ≥98% перенаправляет запрос на `largeContextModelId` до сети.
- **Sidebar-карточка квот**: режим **Auto / Always / Off** в разделе **Sidebar**; `Auto` показывает карточку при наличии Go-расхода, `Off` останавливает фоновый polling.
- **Квоты по каждому аккаунту**: отображение индивидуального расхода за 5 часов, неделю и месяц; активный аккаунт управляет сайдбаром и панелью.
- **Runway по каждому аккаунту**: оценка времени до исчерпания по среднему темпу каждого окна; отмечается первое окно, которое закончится раньше сброса. Оценка приблизительная: API отдаёт только текущий процент и время сброса.
- **Онбординг аккаунтов**: **Import all from auth.json** переносит все ключи OpenCode в отдельные credential ref и добавляет аккаунты; **Check all accounts** обновляет квоты и health по каждому аккаунту.
- **Правила «модель ➔ аккаунт»**: сопоставление по glob-паттернам закрепляет предпочтительный аккаунт за моделью; остальные аккаунты остаются в резерве.
- **Per-model overrides**: контекст и лимит вывода настраиваются для каждой модели; `0` убирает лимит вывода.
- **Квотный fallback**: выберите бесплатную модель в настройках; при ошибке квоты Go тот же запрос один раз повторяется через Console/Zen. Если fallback тоже не сработал, возвращается исходная ошибка квоты.
- **Липкий аккаунт**: последний успешный аккаунт предпочитается в том же диалоге и сохраняется между перезапусками в локальном `sticky.json` (только хешированные session id и fingerprint ключей); явные правила модели, закреплённый аккаунт и квотный fallback имеют приоритет.
- **Трассировка маршрутизации**: панель квот показывает последние решения (`rule`, `sticky`, `rotation`, `quota-fallback`, `model-fallback`) без промптов и ключей.
- **Статистика по аккаунтам**: в request log пишутся `ok`, `latencyMs`, `ttftMs` и `error`; heatmap показывает таблицу запросов, ошибок и средних latency/TTFT по каждому аккаунту.
- **Почасовой Heatmap запросов**: сетка «день недели × час» в локальном времени плюс суточная полоса агрегации. Фильтры переключают отображение между всеми запросами, конкретной моделью и аккаунтом. Лог `~/.dsh/storages/dsh-opencode/requests.jsonl` хранит только метаданные `{at, provider, model, purpose, account, reason, ok, latencyMs, ttftMs, error, attempts, requestedModel, retryReason, session, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, redactedCount, ruleTypes, toolSchemaSavedChars, toolSchemaSavedTokens, estimatedInputTokens, contextWindow, contextUtilizationPct, contextBreakdown}` (опциональные поля опускаются, когда неприменимы; промпты, ответы, ключи и значения секретов не сохраняются).
- **Стабильный заголовок `x-opencode-session`**: вычисляется из устойчивого ID сессии DSH, обеспечивая одинаковый ключ маршрутизации при повторах и диалоге.
- **Живой каталог моделей**: автоматическое чтение `/v1/models` с резервным fallback из `models.dev`.
- **Режимы прокси**: live-параметр `proxyMode` (`system`, `direct` или `custom`) управляет инференсом, каталогом и проверкой квот. `system` следует окружению хоста `HTTP_PROXY`/`HTTPS_PROXY`; `direct` принудительно идёт напрямую, игнорируя прокси-окружение; `custom` использует `proxyUrl` (HTTP, HTTPS или SOCKS5) с переиспользуемым dispatcher. Поведение по умолчанию не изменилось: пустой `proxyUrl` наследует системный прокси хоста, `proxyUrl: ""` не означает direct; старые конфиги с непустым `proxyUrl` остаются custom. `proxyUsername` и пароль из credential-сервиса включают Basic auth для HTTP и SOCKS5; пароль не возвращается в браузер. В режиме `system` также можно добавить `opencode.ai` в `NO_PROXY`, чтобы обойти прокси хоста.
- **Переключатели маршрутов**: Console/Zen и Go/Go Plus включаются и отключаются независимо; отключённый маршрут исчезает из выбора и отклоняет запросы. Хотя бы один маршрут остаётся включённым.
- **Оценки лимитов подписки OpenCode Go**: долларовый лимит и расчетное число запросов для окон 5h, недели и месяца для планов Go и Go Plus.
- **Команда `/opencode`**: быстрый просмотр статуса, квот, аккаунтов, моделей, правил и запуск теста связи `test [model]`.
- **Настройки в терминале (TUI)**: раздел `/settings → OpenCode` для профиля terminal с ключом, эндпоинтами, allowlist, активным аккаунтом, fallback-моделью, sticky-маршрутизацией и таймаутами.
- **Интеграция с Settings → OpenCode**: ключ и аккаунты управляются на собственной странице плагина; ключ вводится только там и хранится в credential-сервисе.
- **Индикаторы на экране выключены по умолчанию**: карточка квот в сайдбаре (`usageDisplay`) и уведомления о смене аккаунта (`showSwitchNotice`) включаются вручную в Settings → OpenCode.
- **One-Click обновление плагина**: кнопка **Update now** в настройках проверяет npm registry, ставит точную версию через DSH CLI и запрашивает перезапуск; POST обновления доступен только из loopback-браузера или DSH Desktop.
- **Plan-aware Go picker**: фильтрация моделей вне тарифной сетки Go с бейджами `Go`, `Console` или `FREE`.
- **Защита лимита MCP-инструментов**: сохраняет системные инструменты DSH (`read`, `write`, `edit`, `bash`, `glob`, `grep`) при сокращении сторонних инструментов под лимит 128.
- **Панель аналитики использования**: карточки KPI (запросы, токены, успешность, reasoning, кэш, TTFT, задержка), фильтр 7/30/90 дней и таблицы Models / Days / Sessions. Блок **Prompt cache** показывает `cacheHitRate = cacheRead / (input + cacheRead + cacheWrite)` и оценку экономии `estimatedSavingsUsd`; экономия схем инструментов агрегируется из request log.

## Установка

Сборка и упаковка из исходников:

```bash
npm install
npm run build
npm pack
```

Установка из **упакованного tarball**:

```bash
dsh plugin --profile web add /absolute/path/to/goodandready-dsh-opencode-provider-<version>.tgz
# DSH Desktop:
dsh plugin --profile desktop add /absolute/path/to/goodandready-dsh-opencode-provider-<version>.tgz

# Либо установка опубликованного пакета из npm:
dsh plugin --profile web add @goodandready/dsh-opencode-provider@<version>
```

После установки перезапустите dsh (или DSH Desktop) и выберите **OpenCode (plugin)** или **OpenCode Go (plugin)** в списке моделей.

## Конфигурация

Пример файла конфигурации:

```yaml
- id: llm-opencode
  name: "@goodandready/dsh-opencode-provider"
  config:
    apiKeyEnv: OPENCODE_API_KEY   # переменная окружения или имя credential
    # apiKey: oc_sk_...           # только для локальной сборки, не коммитить!
    openCodeAuthEntry: opencode-go
    requestTimeoutMs: 300000
    streamIdleTimeoutMs: 300000
    visibleModels: []
    modelTransports: {}
    # fallbackEnabled: false
    # fallbackOn: [rate_limit, quota, server_error]
    # fallbackChains: { "gpt-6-luna": ["claude-haiku-5-5"] }
    # midStreamRetryEnabled: true
    # firstTokenTimeoutMs: 0
    # secretRedaction: { mode: off, notifyUser: true, customPatterns: [], allowlist: [] }
    # promptCaching: auto
    # promptCachingMinChars: 1024
    # toolSchemaOptimization: off
    # toolDescriptionMaxChars: 240
    # budgets: { dailyUsd: 5, weeklyUsd: 25, softThresholdPct: 80, onHardCap: block, fallbackModelId: "", accounts: { "Go #2": { dailyUsd: 2 } } }
    # maxConcurrentPerAccount: 0
    # maxRpmPerAccount: 0
    # queueTimeoutMs: 30000
    # contextGuard: { mode: warn, warnThresholdPct: 85, largeContextModelId: "" }
    accounts:
      - label: Go #2
        apiKeyEnv: OPENCODE_API_KEY_2
    activeAccount: ''            # метка аккаунта для принудительного закрепления
```

### Источники ключей

1. `config.apiKey` в конфигурации DSH (`role('secret')`).
2. Системные учетные данные DSH по имени `apiKeyEnv`.
3. Авто-импорт из `~/.local/share/opencode/auth.json` (по ключу `openCodeAuthEntry`, по умолчанию `opencode-go`), записанный CLI-утилитой OpenCode.
4. Переменные окружения процесса, проекта `.env` или `$DSH_HOME/.env`.

### Настройка пула аккаунтов и ротации

Добавьте второй аккаунт в **Настройки → OpenCode → Accounts**: укажите метку (например, `Go #2`) и имя переменной/credential (`OPENCODE_API_KEY_2`), вставьте ключ и сохраните. Аккаунт по умолчанию (`default`) всегда обслуживает запросы первым, если не закреплен другой.

При ошибке авторизации, исчерпании лимита или rate limit адаптер помечает ключ периодом охлаждения (cooldown) и немедленно повторяет запрос со следующим доступным аккаунтом. Состояния cooldown сохраняются между перезапусками в `~/.dsh/storages/dsh-opencode/cooldowns.json` по SHA-256 хешу ключа — сырые токены на диск не записываются.

### Правила привязки «модель ➔ аккаунт»

С помощью glob-паттернов можно закрепить определенные модели за выделенными аккаунтами:

```yaml
modelAccountRules:
  - pattern: "*free*"
    account: "free"
  - pattern: "your-provider-*"
    account: "go"
```

## Страница настроек Web UI

В разделе **Настройки → OpenCode**:
- **Key**: статус ключа, вставка, импорт из OpenCode CLI, очистка и кнопка **Test connection** с замером задержки.
- **Quota**: шкалы расхода за 5 часов, неделю и месяц с датами сброса и предупреждениями при 80% и 95%.
- **Accounts**: управление пулом дополнительных учетных записей.
- **Models**: поиск, обновление каталога, фильтрация allowlist, переопределение транспорта и просмотр стоимости токенов.
- **Model fallback**: включение межмодельного fallback, выбор триггеров и редактор цепочек с проверкой циклов и неизвестных моделей.
- **Secret redaction**: режимы `Off` / `Redact` / `Block`, уведомление composer, пользовательские regex и allowlist, локальный тест паттерна с предпросмотром.
- **Budgets**: дневные/недельные/сессионные USD-лимиты, мягкий порог, политика жёсткого лимита (`block` / `fallback_free` / `rotate_account`), fallback-модель и переопределения по аккаунтам; при включённой карточке квот в сайдбаре отображаются строки прогресса бюджета.
- **Concurrency & rate shaper**: глобальные и по-аккаунтные лимиты `maxConcurrentPerAccount` / `maxRpmPerAccount`, `queueTimeoutMs`; `/state` отдаёт живые счётчики `inFlight` / `queued`.
- **Context guard**: режимы `off` / `warn` / `auto_upgrade_window`, порог предупреждения и выбор модели с большим контекстом.
- **Connection**: таймауты, базовые URL, прокси, admin token, переключатели маршрутов, повтор оборванного потока, таймаут первого токена, кэширование промптов с минимальной длиной и режим оптимизации схем инструментов с лимитом описания.
- **Plugin update**: статус версии и кнопка **Update now**.

### Межмодельный fallback и восстановление потока

Цепочки задаются в **Настройки → OpenCode → Model fallback chains** или в YAML:

```yaml
fallbackEnabled: true
fallbackOn: [rate_limit, quota, server_error, timeout]
fallbackChains:
  "gpt-6-luna": ["claude-haiku-5-5", "deepseek-v4.1-flash"]
```

Основная модель перебирает все аккаунты первой; переход к следующей модели происходит только после отказа всех аккаунтов с выбранным триггером (не более трёх переходов, защита от циклов). Ошибка запроса 400, неверный ключ и отмена пользователем каскад не запускают; запросы с изображениями пропускают текстовые модели. Фактическая модель и исходная модель фиксируются в request log, трассировке и атрибуции аналитики.

### Фильтрация секретов, кэширование промптов и схемы инструментов

Настраивается в **Настройки → OpenCode** или в YAML:

```yaml
secretRedaction:
  mode: redact                  # off (по умолчанию) | redact | block
  notifyUser: true
  customPatterns: ["tok_[A-Z]{3}\\d{2}"]
  allowlist: ["keep-me"]
promptCaching: auto             # auto (по умолчанию) | off
promptCachingMinChars: 1024
toolSchemaOptimization: safe    # off (по умолчанию) | safe | aggressive
toolDescriptionMaxChars: 240
```

Фильтрация секретов выполняется локально до отправки запроса в любой транспорт и не мутирует исходные сообщения DSH; блоки изображений и файлов пропускаются. Встроенные паттерны покрывают PEM-ключи, `sk-ant-*`/`sk-proj-*`/`sk-*`, GitHub-токены, AWS-ключи, Slack-токены и credentials в URL; пользовательские regex ограничены 32 паттернами по 200 символов, вложенные квантификаторы, неоднозначные повторения/перекрывающиеся квантификаторы и обратные ссылки отклоняются, сканирование — до 256 KiB сообщения. Allowlist сравнивает точные значения. `redact` нумерует плейсхолдеры по типу (`[REDACTED:OPENAI_KEY#1]`); `block` не обращается к сети и возвращает `SECRET_DETECTED` только с типами правил. Некорректные паттерны из статического конфига остаются видны в настройках для исправления, а runtime их пропускает; `/config` отклоняет неверные значения redaction/prompt caching/tool schema с 400. Кэширование промптов работает только для Claude; существующие `cache_control` сохраняются и учитываются в лимите четырёх точек. Оптимизация схем инструментов кэширует одинаковые входы в LRU 32; `off` ничего не меняет. Кнопка локального теста в карточке Secret redaction показывает предпросмотр без сетевых запросов.

### Бюджеты, шейпер запросов и Context Guard

Настраивается в **Настройки → OpenCode** или в YAML:

```yaml
budgets:
  dailyUsd: 5                    # пустое значение отключает лимит
  weeklyUsd: 25
  sessionUsd: 2
  softThresholdPct: 80
  onHardCap: block               # block | fallback_free | rotate_account
  fallbackModelId: ""
  accounts:
    Go #2: { dailyUsd: 2, weeklyUsd: 10 }
maxConcurrentPerAccount: 2       # 0 отключает
maxRpmPerAccount: 60             # 0 отключает
queueTimeoutMs: 30000            # 0 отключает таймаут очереди
contextGuard:
  mode: warn                     # off | warn | auto_upgrade_window
  warnThresholdPct: 85
  largeContextModelId: ""
```

Бюджеты проверяются до отправки запроса по персистентным записям request log. Дневной период сбрасывается в 00:00 UTC, недельный — в понедельник 00:00 UTC, сессионный следует за id текущей сессии DSH. Мягкий порог логирует предупреждение и создаёт одно composer-уведомление за период/сессию; жёсткий лимит возвращает структурированную ошибку `BUDGET_EXCEEDED` (лимит, расход, время сброса), ротирует аккаунт или перенаправляет на `fallbackModelId`. Запросы с неизвестной ценой считаются как `$0` с `unpricedRequests`. `GET /dsh-opencode/state` и `/analytics` отдают `budgets`, а `/state.accounts[]` — живые счётчики `inFlight`/`queued`. Шейпер ограничивает параллельность и RPM на аккаунт через FIFO-очередь; отмена по `AbortSignal` мгновенна, при превышении `queueTimeoutMs` возвращается `QUEUE_TIMEOUT` с сохранением failover. Ограничения аккаунта задаются `accounts[].maxConcurrentPerAccount`/`maxRpmPerAccount`. Context Guard — эвристика без блокировки в режиме `warn`; `auto_upgrade_window` при ≥98% переключает модель до сети и пишет оценку в request log.

## Команды CLI

```bash
/opencode status            # статус аккаунтов, квоты и правила
/opencode usage             # текущие окна квот
/opencode accounts          # список меток, статус и расход 5h/wk/mo
/opencode models            # список моделей и лимиты Go
/opencode rules             # правила модель ➔ аккаунт
/opencode test [model]      # проверочный запрос к модели
```

Язык вывода задаётся в **Настройки → OpenCode → `/opencode` command language** (`中文` включает китайский). По умолчанию английский.

### Матрица движков

`npm run test:engine -- <candidate.tgz>` проверяет неизменяемый уже собранный пакет по `engines.dsh`, `dsh.compatibility.dsh` и `dsh.compatibility.dshReleases`, а также состав production-файлов. Манифест заявляет DSH 0.2.1-rc.2–0.2.1-rc.5, 0.2.2, 0.2.3-alpha.2 и 0.3.0-rc.1 во всех диапазонах совместимости. Команда только читает: не ставит DSH, не запускает runtime, не распаковывает архив, не трогает другие плагины и не требует cleanup. Прогон совместимости выполняется на согласованном тестовом контуре MiniPC с опубликованным кандидатом — не из worktree и без принудительных процессов или рекурсивного удаления.

## Дополнительно в 0.5.22–0.5.36

- **Аутентифицированный прокси**: `proxyUsername` + пароль из credential-сервиса для HTTP/HTTPS/SOCKS5; пароль не возвращается в браузер.
- **Переключатели маршрутов** Console/Zen и Go/Go Plus; отключённый маршрут исчезает из picker и отклоняет запросы.
- **Переопределения по моделям**: контекст, лимит вывода, транспорт; `0` убирает лимит вывода.
- **Аналитика и heatmap**: запросы, токены, TTFT, задержки, модели/дни/сессии и сетка день×час; только локальные числовые метаданные.
- **Режимы квоты** Auto/Always/Off, sticky-маршрутизация, `autoSwitch`, уведомление о смене аккаунта и карточка обновления.
- **Admin token** для LAN/web-профиля; запросы через прокси без токена отклоняются (401 fail-closed).

## Безопасность и надежность

- Same-origin — это защита от CSRF, а не аутентификация. Задайте admin-токен владельца в конфиге профиля (`adminToken`) или `OPENCODE_ADMIN_TOKEN`; тогда все маршруты `/dsh-opencode/*` требуют `x-opencode-token` или `Authorization: Bearer`. UI спросит токен один раз и сохранит его в браузере. Без токена loopback-клиенты работают, а LAN-клиенты получают 401. POST обновления (`/update`) остаётся loopback-only даже с admin-токеном; LAN-профиль видит в карточке обновления пояснение.
- `npm audit` по-прежнему показывает `zod < 4.6.6` (GHSA-mrhx-c7xc-m3w5): пакеты `@deepseek-ai/dsh-*` 0.2.2-rc.1 фиксируют zod 4.4.3. Релиза DSH 0.2.2 с 4.6.6 пока нет; плагин не бандлит zod и не применяет принудительный override. Повторить аудит после обновления DSH.
- Тексты запросов и ответов пользователей никогда не записываются в файлы журнала.
- При исчерпании квоты на одном ключе диалог пользователя не прерывается благодаря бесшовной ротации.

## Ограничения

- Файловые вложения передаются как текст-хэндл DSH, а не как байты. Изображения в результатах инструментов встраиваются на Anthropic, OpenAI Responses, Google и OpenAI Chat; offloaded или неразрешённые изображения используют текстовый placeholder.
- Endpoint квот (`/zen/go/v1/usage`) неофициальный и может измениться; чат от него не зависит.
- Стоимость показывает только нативный индикатор DSH; отдельной пилюли в composer нет.
- Автоматическое обновление (POST `/update`) доступно только из loopback-браузера или DSH Desktop; по LAN карточка показывает локальное пояснение, даже с admin-токеном. Также нужен CLI-вход DSH в рантайме; без него карточка показывает текущую и последнюю версии и отправляет в менеджер плагинов.
- Оценки запросов подписки — публичные оценки OpenCode, а не жёсткие квоты; последнее слово за шлюзом.
- «Usage by model» агрегирует локальный projection-кэш и относит всю сессию к последней использованной модели; fallback-запросы, для которых в request log записаны сессия и токены, переатрибутируются фактической модели, остальные остаются приблизительными. Тексты запросов и заголовки не читаются.
- У маршрута `opencode-direct` (Console) нет пер-модельного лимита; основной сценарий — Go.

## Визуальная проверка

![OpenCode: бюджеты, шейпер, Context Guard и панель квот](media/visual-verification.png)

Визуальная проверка кандидата 0.5.60 в тестовом профиле DSH Web (светлая тема): карточка Budgets с лимитами по аккаунтам, Concurrency and rate shaper, настройки Token estimator и Context Guard, а также строки прогресса бюджетов в карточке и панели квот.

## Лицензия

MIT © [GooDAnDReaDY](https://github.com/GooDAnDReaDY). См. [LICENSE](./LICENSE) и [NOTICE](./NOTICE).

