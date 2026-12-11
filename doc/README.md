# Документация проекта

Конспекты по ходу обучения: что сделано, какие решения приняты и почему, где ловушки.
Основной вход — [`progress-log.md`](progress-log.md).

## Документы

- [`progress-log.md`](progress-log.md) — журнал глав (29 глав): от первого багфикса
  до публикации репозитория (§26), включая evals (§21), трейсинг (§22), безопасность (§23),
  деньги и лимиты (§24), локальный прогон (§25).
- [`agent-loop.md`](agent-loop.md) — устройство агентного цикла, каналы ошибок, таймауты.
- [`evals-and-tracing.md`](evals-and-tracing.md) — дизайн главы evals/трейсинг: метрики,
  модель спанов, точки хуков, порядок руками → Langfuse → LangSmith. Evals по нему
  сделаны (`packages/backend/evals/`), трейсинг — Langfuse v6.
- [`ai-engineering-cheatsheet.md`](ai-engineering-cheatsheet.md) — теория + примеры из
  кода + вопросы к собесу.
- [`probes.md`](probes.md) — вопросы-пробы к модели: что на них видно.

## Карта тем: что где лежит

Пути — от `packages/backend/`, если не указано иное.

| Тема | В репозитории | Глава журнала |
| --- | --- | --- |
| Первый запрос к LLM и чат со стримингом на Express | `src/llm.js` (`chat()`), `src/server.js` (`POST /api/chat/stream`, SSE), `packages/client` | — |
| Structured Output: строгий JSON (zod) | `extractStructured` в `src/llm.js` + zod-схемы; `GET /api/vacancies/:id/analyze` с ретраем на невалидном JSON | — |
| Tool Calling и цикл AI-агента с нуля | `src/tools.js` (схемы аргументов + `runTool`), `src/agents/02`–`03`, `src/agent-contract.js` | §4, §5, §13 |
| Поиск по смыслу: эмбеддинги и pgvector | `src/db.js`, `src/storage.js`, `scripts/db-seed.mjs`, `bge-m3` через Ollama | §10, §11 |
| RAG и гибридный поиск | `search_notes`: FTS + вектора + RRF, `scripts/notes-index.mjs` (rrf 0.86 recall@1 — разовый замер, §20) | §12 |
| AI-агенты на LangGraph и Human-in-the-loop | `src/agents/05-graph-lc.js`, `confirm`-узел + гард в `route` | §14, §15 |
| MCP: свой сервер на Node и Go | `src/mcp/core.js`, `stdio.js`, `http.js` (6 read-only тулов); Go — `src/mcp/go-mcp/main.go` | §16–§19 |
| Evals и трейсинг | `evals/cases.json` (10 кейсов) + `run.mjs` + LLM-as-judge; Langfuse v6 в `05-graph-lc.js` | §20–§22 |
| Безопасность и расходы: prompt injection, кэш, лимиты | вакансия #14 + кейс 9; `src/limits.js` (429/503) и дневной бюджет; учёт `cache_read` в `src/traces.js`/`calcCost` | §23, §24 |
| Локальные LLM: Ollama, Qwen и vLLM | `LLM_PROVIDER=ollama` + `AGENT_MODEL=qwen3:8b`, нулевой прайс в `PRICES`; vLLM на стенде не пробовали — нужен GPU-сервер | §25 |

Три оговорки к карте: **кэш** мы измеряем (`cache_read_input_tokens` в `traces` и в
`calcCost`), а не включаем — явных `cache_control`-breakpoint в коде нет, префикс
кэширует сам провайдер. Тема **«structured output»** отдельной главой не писалась:
её доказательство — код и `doc/agent-loop.md`. **Evals** меряют поведение агента (тулы,
факты в ответе, отсутствие записи), а не ранжирование: retrieval-метрики (`recall@k`/`MRR`)
и сверка результатов тулов — известное ограничение, апгрейд в бэклоге (1b).

## Шпаргалка по командам

```bash
# зависимости и приложение
pnpm install
pnpm dev:backend            # :5000
pnpm dev:client             # :2000, проксирует /api

# база (Postgres + pgvector; в контейнере — только она)
docker compose -f deploy/docker-compose.yml up -d
pnpm --filter backend db:init
pnpm --filter backend normalize      # vacancies.json → vacancies.enriched.json
pnpm --filter backend db:seed        # вакансии + отклики (нужны эмбеддинги)
pnpm --filter backend notes:index    # заметки → chunks с векторами

# проверки
pnpm --filter backend check:data     # инварианты фикстур (8 удалённых, #14 payload, ...)
pnpm --filter backend eval           # 10 кейсов
EVAL_ONLY=9 pnpm --filter backend eval
EVAL_VERBOSE=1 pnpm --filter backend eval
pnpm --filter backend parity
```

Если контекст локальной модели мал:

```bash
OLLAMA_CONTEXT_LENGTH=16384 ollama serve
```

SQL-проверка после сида:

```bash
docker exec -it database psql -U postgres -d findwork \
  -c "SELECT id, city, salary_to, currency, vector_dims(embedding) FROM vacancies ORDER BY id;"
```

## MCP

Запуск (из `packages/backend`):

```bash
pnpm mcp                                   # stdio
pnpm mcp:http                              # Streamable HTTP, 127.0.0.1:5001/mcp
node tools/mcp-probe.mjs                 # SDK-клиент: stdio + get_resume
node tools/mcp-probe-raw.mjs             # тот же разговор без SDK (видно кадры)
npx --yes @modelcontextprotocol/inspector@v1-latest node src/mcp/stdio.js
```

Проверка Go-сервера (второй рантайм, отдельный сервер `applications-stats`):

```bash
pnpm --filter backend mcp:go:build
node tools/mcp-probe.mjs src/mcp/go-mcp/bin/applications-stats applications_stats '{}'
```

