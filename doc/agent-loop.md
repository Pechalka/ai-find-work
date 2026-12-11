# Агентный цикл `find-work` — как всё устроено

Справочник по устройству chat-части backend: поток запроса, слои, обработка
ошибок и таймаутов. Примеры — из этого репозитория (`packages/backend/`).

---

## 1. Поток одного запроса

```
client (React)
  │  POST /api/chat/stream  { text }
  ▼
server.js  (адаптер: память + HTTP + SSE + перевод форматов)
  1. history.push({ role:'user', content:text })           ← постоянная память
  2. const initialMessages = historyToApiMessages(history)  ← R1: storage → wire
  3. for await (const [mode, payload] of agent.stream({ messages: initialMessages }))
       'custom' → SSE (token / tool_call), 'values' → итог (full + usage)   ← контракт
  4. finally: history.push(assistant) + calcCost → send({type:'done'})
              (или откат при фатальной ошибке → send({type:'error'}))
  ▼
src/agents/03-loop-generator.js  |  src/agents/04-graph-raw.js   (выбор — AGENT_IMPL в .env)
  изолированное «ядро» цикла: про history/HTTP ничего не знает
  const messages = [...incoming]                            ← R2: рабочая копия
  loop (MAX_STEPS = 8):
    client.messages.stream(...)  →  stream.finalMessage()
      stop_reason !== 'tool_use'  →  return { full, usage }        (готово)
      иначе:
        messages.push({ role:'assistant', content: resp.content })  (текст + tool_use)
        for (tool of tool_use) → runTool(...)  →  toolResult
        messages.push({ role:'user', content: toolResults })        (все результаты разом)
  ▼
tools.js  (что умеют инструменты)  →  storage.js  (данные: Postgres + pgvector)
```

### Два ключевых слоя (R1 и R2)

При «сервер владеет диалогом + API stateless» нужны ровно **две** сущности,
не три:

- **`history`** — постоянная память (живёт между запросами), формат удобен UI:
  `{ id, role, content, usage, cost, tier }` + служебные `role:'tool'`.
- **`messages`** — рабочая копия на один запрос в wire-формате Anthropic
  (`{ role, content }`), которую агент дописывает и выбрасывает.

Роли разнесены по слоям, чтобы не смешивать «проекцию данных» и «изменяемую копию»:

| Роль | Что делает | Где |
|---|---|---|
| **R1** | достаёт стартовую историю из хранилища и приводит к wire-формату (проекция, новый массив) | `server.js` → `historyToApiMessages(history)` |
| **R2** | делает **локальную рабочую копию**, чтобы безопасно дописывать по раундам, не трогая вход | `src/agents/03-loop-generator.js` → `const messages = [...incoming]` |

> Почему `history` и `messages` — не дубли: `history` нужен, потому что сервер
> хранит диалог; `messages` — потому что API stateless (шлём всё каждый раунд),
> формат хранения ≠ wire (есть `id`/`usage`/`role:'tool'`), а транзиентные
> `tool_use`/`tool_result` нельзя писать в постоянную память (иначе висячие пары
> и рост контекста). R2 (`[...incoming]`) — это и есть «Python-шный»
> `messages = list(messages)`.

---

## 2. Три канала «ошибок» (главное, что путает)

Все три выглядят как «обработка ошибки», но отвечают на разные вопросы:
**масштаб × продолжаем ли × для кого сообщение**.

| Канал | Масштаб | Продолжаем? | Для кого | Что означает |
|---|---|---|---|---|
| **`isError:true`** (в `onToolCall` и `tool_result.is_error`) | один тул | **да**, цикл идёт | **модель** (через `tool_result`) + UI (инлайн) | «этот инструмент не сработал — модель, попробуй иначе» |
| **`return { …, stopReason }`** | весь ход | **нет** (ход завершён, но штатно) | **сервер** → сохраняет ассистента с ⚠️ ⇒ UI видит текст | «я сам остановился по своему лимиту — вот почему» |
| **`throw`** | весь ход | **нет** (непредвиденное) | **сервер `catch`** → откат `history` + `{type:'error'}` → UI | «что-то сломалось неожиданно — откати ход» |

### Дерево решений

```
Сломался ОДИН инструмент, но ответ можно продолжить?
   └─ да  → isError   (кормим модели tool_result с is_error, идём дальше)

Мы САМИ решили закончить ход (лимит шагов / бюджет тулов / тишина / кривой ответ)?
   └─ да  → return { full:'⚠️ …', usage, stopReason }

Что-то НЕОЖИДАННОЕ, продолжить нельзя (сеть/API/баг, клиент ушёл)?
   └─ да  → throw
```

### «Штатно» vs «сломалось»

- `isError` и `stopReason` — **штатные, предвиденные** ситуации (деградация);
- `throw` — **нештатная** (сбой/исключение), единственный честный выход — прервать и откатить.

### Маппинг реальных кейсов → канал

| Случай | Канал |
|---|---|
| `unknown tool`, неверный ввод, таймаут тула (`race`) | **`isError`** |
| дошли до `MAX_STEPS` | **`stopReason:'max_steps'`** |
| `stop_reason='tool_use'`, но блоков `tool_use` нет | **`stopReason:'bad_response'`** |
| слишком много тулов за ход (фан-аут/бюджет) | **`stopReason:'tool_budget'`** |
| LLM замолчал, ретраи кончились | **`stopReason:'stalled'`** |
| `client.messages.stream(...)`/`finalMessage()` кинули (сеть/API 500) | **`throw`** → `catch` сервера |
| клиент закрыл вкладку (`signal.aborted`) | **`throw`** (rethrow) → `catch` |
| баг в нашем коде (`TypeError`) | **`throw`** |

> Сейчас реализованы только `isError` (в `src/agents/03-loop-generator.js`) и `stopReason:'max_steps'`.
> Остальные `stopReason` и таймеры живут в расширенной версии `src/agents/02-loop-callbacks-full.js`
> (см. §4) и возвращаются по одному шагу.

### Одна фраза для памяти

- `isError` = «инструмент не сработал, **но разговор идёт** — модель, попробуй иначе».
- `stopReason` = «**я сам** закончил ход по лимиту — пользователь, вот почему».
- `throw` = «**я сломался** неожиданно — откати ход и покажи ошибку».

---

## 3. Таймауты и «тишина» (поведение API)

### «Модель долго думает / висит» — это НЕ ошибка API

Если API не падает, а просто не присылает `message_stop`, то `finalMessage()`
**никогда не резолвится**. Исключения нет ⇒ `try/catch` **молчит**. В минимальной
версии `agent.stream(...)` висит вечно: `finally` не выполняется, фронт
не получает ни `done`, ни `error`.

Вывод: чтобы «показать что-то на фронте», **тишину нужно искусственно превратить
в событие** — таймером.

### `signal` ≠ `timeout`

- `AbortController.signal` в `server.js` абортится только по `res.on('close')`
  (клиент ушёл). Сам по себе он **никогда не выстрелит по времени** — это не таймаут.
- Для таймаута нужен **таймер**: `AbortSignal.timeout(ms)`, либо комбинация
  «клиент ушёл ИЛИ время вышло»: `AbortSignal.any([controller.signal, AbortSignal.timeout(ms)])`.

### `Promise.race` = «перестать ждать», а не «отменить»

```js
await Promise.race([ runTool(...), timeoutReject(2_000) ]);  // массив обязателен!
```

- гонка возвращает первого, кто осёдлал (resolve **или** reject);
- проигравший **продолжает работать** в фоне (60с-`setTimeout` тикает дальше);
- **настоящая отмена** — только если сигнал протянут **внутрь** тула
  (`fetch(url, { signal })` рвётся по-настоящему; `setTimeout` — только через
  `clearTimeout` по событию `abort`);
- таймер надо **гасить** (`.finally(() => clearTimeout(t))`), если тул выиграл раньше;
- `timeout` должен **реджектить** (иначе `String(undefined)` уйдёт в `tool_result`).

> В текущем `src/agents/03-loop-generator.js` `runTool` вызывается внутри `try/catch`: реджект по
> таймауту аккуратно станет `tool_result` с `is_error:true` — цикл **не упадёт**,
> модель увидит «инструмент не ответил» и сможет отреагировать.

### idle-guard vs hard-timer (доказано trickle-тестом)

- **idle-guard** — нет событий `ROUND_IDLE_MS` → рвём вызов. Ловит «замолчавшее тело».
- **hard-timer** — абсолютный предел `ROUND_HARD_MS`, **не сбрасывается**. Нужен,
  когда поток постоянно «тикает» текстом: `'text'` перевзводит idle-таймер, idle не
  срабатывает, а `finalMessage()` ждёт вечно. Доказано: без hard-timer SSE-поток,
  который «тикает» и не шлёт `message_stop`, вешает `finalMessage()` навсегда.
- **`AbortSignal` сам по себе не рвёт залипший read** — поэтому в `src/agents/02-loop-callbacks-full.js`
  делают **гонку** `Promise.race([finalMessage(), guard])`, а не «просто signal».

---

## 4. Расширенная версия (`src/agents/02-loop-callbacks-full.js`) — что там есть

Этап 03 (`src/agents/03-loop-generator.js`) — happy-path (для обучения). Robust-эталон
рядом, но на старом контракте колбэков (к серверу не подключён):

- `ROUND_IDLE_MS` (≈12s), `ROUND_HARD_MS` (≈90s), `ROUND_RETRIES` (1);
- `idleCtrl` + `roundSignal = AbortSignal.any([signal, AbortSignal.timeout(hard), idleCtrl.signal])`
  → в `client.messages.stream(params, { signal: roundSignal })`;
- `Promise.race([stream.finalMessage(), guard])` + `bump()` на каждом событии;
- ретрай **только если ничего не стримили** (`streamed=false`), иначе мягкая
  остановка с ⚠️-заметкой (не дублировать уже показанный текст);
- бюджет: `MAX_TOOLS_PER_ROUND`, `MAX_TOTAL_TOOLS`;
- `stopReason`: `stalled` / `bad_response` / `tool_budget` / `max_steps`.

Порядок «возврата охраны» по одному шагу:
**idle-guard → hard-timer + race → retries → budget**.

---

## 5. Шпаргалка (3 строки)

- `isError` → **один тул** сломался, **разговор продолжается** (кормим модели).
- `stopReason` → **ход закончен нами** по лимиту, с ⚠️-заметкой, `history` сохраняется.
- `throw` → **сломалось неожиданно**, `catch` сервера откатывает `history` и шлёт `{type:'error'}`.
