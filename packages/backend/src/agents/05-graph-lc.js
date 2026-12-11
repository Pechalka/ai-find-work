// ─────────────────────────────────────────────────────────────────────────────
// ЭТАП 5. Тот же граф, но модель зовём через ChatAnthropic (LangChain), а не
// сырым SDK.
//
//   START ──▶ agent ──(tool_calls нет)──────────────────────────▶ END
//                │
//                ├── пишущий тул и нет «да» от пользователя ──▶ confirm ──▶ agent
//                │                                              (ToolMessage
//                │                                               «Не выполнено…»)
//                └── иначе ────────────────────────────────────▶ tools ──▶ agent
//                    (читающие тулы идут тут всегда)
//
// Контракт: ../agent-contract.js. Живая реализация: AGENT_IMPL=graph-lc.
//
// Отличие от 04: (1) слой модели — ChatAnthropic вместо сырого SDK; (2) узел
// confirm — подтверждение мутирующих тулов. Второе — осознанное расхождение:
// 04 заморожен как эталон механики, новые фичи идут только в 05. Остальные
// узлы, лимит шагов и мягкая остановка скопированы из 04 намеренно: иначе A/B
// по cost/in сравнивал бы две разные реализации. Промпты в tools/parity.mjs
// читающие, поэтому confirm там не срабатывает и сравнение остаётся честным.
//
// Что LangChain берёт на себя:
//   - формат сообщений: BaseMessage (Human/AI/Tool) вместо словарей {role,content};
//     system-промпт — обычное SystemMessage, а не отдельный параметр запроса;
//   - tool_calls: JSON аргументов уже разобран (+ invalid_tool_calls на битый);
//   - склейку чанков (AIMessageChunk.concat) и ретраи транспорта.
// Чего не берёт: таймеров, бюджета тулов, «безопасных для стрима» ретраев —
// это политика (см. agents/README.md).
//
// Подтверждение — ЧЕРЕЗ ИСТОРИЮ, а не пауза графа: checkpointer не подключён,
// значит interrupt() недоступен. Вместо паузы confirm возвращает ToolMessage
// «Не выполнено…», модель задаёт уточняющий вопрос, и на следующем ходе — если
// последняя реплика человека это «да» — вызов уходит в tools. Цена: +1
// обращение к модели на ход подтверждения, аргументы на «да» не редактируются,
// паузы и durability нет. Полноценный HITL (interrupt + checkpointer +
// POST /resume) — отдельный этап.
// ─────────────────────────────────────────────────────────────────────────────
import {
  Annotation,
  END,
  START,
  StateGraph,
  MessagesAnnotation,
  GraphRecursionError,
} from '@langchain/langgraph';
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  isAIMessage,
  isHumanMessage,
} from '@langchain/core/messages';
import { ChatAnthropic } from '@langchain/anthropic';
import { logStep } from '../traces.js'
// ---
import { NodeSDK } from '@opentelemetry/sdk-node';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { CallbackHandler } from '@langfuse/langchain';

let processor = null;
let handler = null;

// Трейсинг включается ТОЛЬКО явно: LANGFUSE_ENABLED=1 + оба ключа.
// Сам по себе факт «ключи лежат в .env» ничего не включает — иначе случайный
// запуск eval выливал бы данные в облако.
const TRACE =
  process.env.LANGFUSE_ENABLED === '1' &&
  Boolean(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY);

if (TRACE) {
  try {
    processor = new LangfuseSpanProcessor();
    new NodeSDK({ spanProcessors: [processor] }).start();
    handler = new CallbackHandler({ sessionId: 'chat-dev', userId: 'local-user', tags: ['graph-lc'] });
    console.log('[langfuse] включён');
  } catch (e) {
    processor = null; handler = null;                 // трейсинг не ломает продукт
    console.warn(`[langfuse] выключен: ${e.message}`);
  }
} else {
  console.log('[langfuse] выключен (LANGFUSE_ENABLED != 1 или нет ключей)');
}

// ---

import { API_KEY, BASE_URL, MODEL, MODEL_PARAMS, SYSTEM_PROMPT } from '../llm.js';
import { TOOLS, runTool } from '../tools.js';
import { sumUsage } from '../utils.js';
import { ev, MAX_STEPS, GRAPH_MODES, recursionLimitFor, withStopNote } from '../agent-contract.js';

// ── Доска ────────────────────────────────────────────────────────────────────
// ...MessagesAnnotation.spec — готовый messages-канал с messagesStateReducer
// (append + RemoveMessage). Узел возвращает ДЕЛЬТУ (массив новых сообщений).
// Со StateSchema этот spec НЕ работает (он ждёт схему/ReducedValue), поэтому тут
// классический Annotation.Root — единственный вариант «messages + свои поля».
const State = Annotation.Root({
  ...MessagesAnnotation.spec,
  full: Annotation({ reducer: (current, next) => current + next, default: () => '' }),
  usage: Annotation({ reducer: sumUsage, default: () => null }),
});

// ── Границы форматов ─────────────────────────────────────────────────────────
// Вход контракта — wire-словари ({role, content}), внутренность графа — BaseMessage.
// Конвертация только на границе: внутри узлов не должно быть «а это какого типа?».
const toLc = (messages) => [
  // system в LC — это сообщение, а не отдельный параметр запроса.
  new SystemMessage(SYSTEM_PROMPT),
  ...messages.map(({ role, content }) =>
    role === 'assistant' ? new AIMessage(content) : new HumanMessage(content)),
];

// Наружу (в контракт) отдаём wire-формат, как этапы 03/04: server.js это поле не
// читает, но одинаковая форма — это возможность сравнивать реализации в отладке.
const toWire = (messages) =>
  messages
    .filter((m) => isAIMessage(m) || isHumanMessage(m))
    .map((m) => ({ role: isAIMessage(m) ? 'assistant' : 'user', content: m.content }));

// ── usage: нормализованный → провайдерский ───────────────────────────────────
// Ловушка LangChain: buildUsageMetadata кладёт в input_tokens ВСЕ входные токены
// (input + cache_creation + cache_read). Наш calcCost ждёт раскладку Anthropic,
// где input_tokens — только ПРОМАХИ, а попадания в кэш считаются отдельно.
// Не вычесть кэш — и cost завышается (кэш посчитается по цене miss).
const toAnthropicUsage = (um) => {
  if (!um) return null;
  const cacheRead = um.input_token_details?.cache_read ?? 0;
  const cacheCreation = um.input_token_details?.cache_creation ?? 0;
  return {
    input_tokens: Math.max(0, (um.input_tokens ?? 0) - cacheRead - cacheCreation),
    output_tokens: um.output_tokens ?? 0,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
  };
};

// ── Модель ───────────────────────────────────────────────────────────────────
const chat = new ChatAnthropic({
  model: MODEL,
  apiKey: API_KEY,
  anthropicApiUrl: BASE_URL,        // DeepSeek-фасад вместо api.anthropic.com
  maxTokens: MODEL_PARAMS.max_tokens,
  temperature: MODEL_PARAMS.temperature,
  thinking: MODEL_PARAMS.thinking,  // { type: 'disabled' }
  streamUsage: true,                // usage приезжает в чанках — без этого cost = 0
  maxRetries: 0,                    // ретраи — политика, а не транспорт (этап 02)
});


// print(agent.get_graph().draw_mermaid())

// bindTools без конвертации: наши схемы уже в формате Anthropic
// (name/description/input_schema) — LangChain такой формат принимает как есть.
const model = chat.bindTools(TOOLS);

// ── Узел 1: спросить модель (≙ 04-graph-raw.js: agentNode) ───────────────────
async function agentNode(state, config) {
  config.writer?.(ev.step('agent'));

  const t0 = performance.now();        // таймер ОДНОГО вызова модели, не хода

  // Стрим чанков; concat склеивает content/tool_call_chunks/usage_metadata
  // в один AIMessageChunk. Текст сразу гоним наружу — так же, как в 04.
  let acc;
  for await (const chunk of await model.stream(state.messages, { signal: config.signal })) {
    acc = acc ? acc.concat(chunk) : chunk;
    if (chunk.text) config.writer?.(ev.token(chunk.text));
  }
  if (!acc) throw new Error('agentNode: пустой стрим от модели');

  // Трейс: один вызов модели = одна строка в traces.
  // requestId приходит из configurable (stream()/run() кладут его в конфиг графа);
  // step — это «какой по счёту вызов модели», поэтому считаем уже отвеченные AI.
  const usage = toAnthropicUsage(acc.usage_metadata);
  await logStep({
    requestId: config.configurable?.requestId ?? '-',
    step: state.messages.filter(isAIMessage).length,
    model: MODEL,
    usage,
    toolCalls: (acc.tool_calls ?? []).map((c) => c.name),
    durationMs: performance.now() - t0,
  });

  return {
    messages: [acc],                       // AIMessage: content + разобранные tool_calls
    full: acc.text ?? '',                  // дельта канала full (reducer склеит)
    usage: toAnthropicUsage(acc.usage_metadata),
  };
}

// ── Узел 2: исполнить тулы (≙ 04-graph-raw.js: toolsNode) ────────────────────
async function toolsNode(state, config) {
  const last = state.messages.at(-1);
  const calls = isAIMessage(last) ? (last.tool_calls ?? []) : [];
  const broken = isAIMessage(last) ? (last.invalid_tool_calls ?? []) : [];

  const results = [];

  for (const call of calls) {
    let content;
    let preview;
    let isError = false;
    try {
      content = String(await runTool(call.name, call.args ?? {}));
      preview = content.slice(0, 100);
    } catch (e) {
      isError = true;
      content = `Ошибка инструмента ${call.name}: ${e.message}`;
      preview = e.message;
    }
    config.writer?.(ev.tool({ name: call.name, input: call.args, preview, isError }));
    // ToolMessage вместо «user с tool_result»: LangChain сам положит tool_call_id
    // в tool_result и склеит результаты в одно сообщение.
    results.push(new ToolMessage({
      content,
      tool_call_id: call.id ?? call.name,
      status: isError ? 'error' : 'success',
    }));
  }

  // Битый JSON аргументов LangChain не бросает, а складывает в invalid_tool_calls.
  // Возвращаем ошибку тулом — модель перепишет вызов, а не упадёт рантайм.
  for (const bad of broken) {
    results.push(new ToolMessage({
      content: `Не смог разобрать аргументы вызова ${bad.name ?? '?'}: ${bad.error ?? 'invalid JSON'}`,
      tool_call_id: bad.id ?? bad.name ?? 'invalid',
      status: 'error',
    }));
  }

  return { messages: results };
}

const NEED_CONFIRM = new Set(['add_application', 'delete_application', 'update_application_status']);
const YES = new Set(['да', 'ок', 'подтверждаю', 'добавляй']);

// Текст последнего HumanMessage; content у нас строка, но блоки тоже поддержим.
const lastHumanText = (messages) => {
  const human = [...messages].reverse().find(isHumanMessage);
  return typeof human?.content === 'string' ? human.content : '';
};

const userConfirmed = (messages) =>
  YES.has(lastHumanText(messages).trim().toLowerCase().replace(/[!.]+$/, ''));

async function confirmNode(state, config) {
  config.writer?.(ev.step('confirm'));
  const calls = state.messages.at(-1).tool_calls ?? [];
  return {
    messages: calls.map((call) => {
      config.writer?.(ev.tool({
        name: call.name, input: call.args,
        preview: 'НЕ ВЫПОЛНЕНО: нужно подтверждение', isError: false,
      }));
      return new ToolMessage({
        content: 'Не выполнено. Сначала спроси у пользователя подтверждение: какая компания и должность. ' +
                 'Выполни, только когда он ответит «да».',
        tool_call_id: call.id ?? call.name,
      });
    }),
  };
}

// ── Развилка ────────────────────────────────────────────────────────────────
// В отличие от 04, смотрим не на stop_reason («магия провайдера»), а на
// нормализованные tool_calls — это то, что LangChain гарантирует для любой модели.
function route(state) {
  const last = state.messages.at(-1);
  if (!isAIMessage(last)) return END;
  const calls = [...(last.tool_calls ?? []), ...(last.invalid_tool_calls ?? [])];
  if (calls.length === 0) return END;
  if (calls.some((c) => NEED_CONFIRM.has(c.name)) && !userConfirmed(state.messages)) return 'confirm';
  return 'tools';
}

// ── Сборка ──────────────────────────────────────────────────────────────────
const agentGraph = new StateGraph(State)
  .addNode('agent', agentNode)
  .addNode('tools', toolsNode)
  .addNode('confirm', confirmNode)
  .addEdge(START, 'agent')
  // pathMap массивом: неизвестный выход route упадёт на compile(), а не «молча закончит граф»
  .addConditionalEdges('agent', route, ['confirm', 'tools', END])
  .addEdge('tools', 'agent')
  .addEdge('confirm', 'agent')
  // без checkpointer: interrupt() недоступен, подтверждение — через историю (шапка)
  .compile();

// ── Публичный контракт (см. ../agent-contract.js) ────────────────────────────
export async function* stream({ messages }, config = {}) {
  const limit = recursionLimitFor(config.maxSteps ?? MAX_STEPS);
  const initial = toLc(messages);
  let last = { messages: initial, full: '', usage: null };

  try {
    const chunks = await agentGraph.stream(
      { messages: initial, full: '', usage: null },
      { callbacks: handler ? [handler] : [], runId: config.requestId, signal: config.signal, streamMode: GRAPH_MODES, recursionLimit: limit, configurable: { requestId: config.requestId ?? '-' }  },
    );
    // Мульти-режим отдаёт кортежи [mode, payload] — это и есть контракт.
    for await (const [mode, payload] of chunks) {
      if (mode !== 'values') {
        yield [mode, payload];                 // custom: step/token/tool/stop как есть
        continue;
      }
      last = payload;
      yield ['values', { ...payload, messages: toWire(payload.messages) }];
    }
  } catch (e) {
    if (!(e instanceof GraphRecursionError)) throw e;  // отмена/сеть/баг — наверх
    const note = '⚠️ Остановился: слишком много шагов.';
    yield ['custom', ev.stop('max_steps', note)];
    yield ['custom', ev.token(note)];
    yield ['values', {
      messages: toWire(last.messages),
      full: withStopNote(last.full ?? '', note),
      usage: last.usage ?? null,
      stopReason: 'max_steps',
    }];
  }
}

export const drawGraph = async () => (await agentGraph.getGraphAsync({})).drawMermaid();

// ── Пара к stream(): тот же вход ({ messages }), но без стрима ────────────────
// Нужна eval-скрипту (evals/run.mjs) — аналог agent.invoke() из LangGraph.
// Почему не переиспользуем stream: там результаты тулов съедает toWire
// (пропускает только AI/Human), а событие ev.tool несёт preview в 100 символов.
// Судье нужны ДАННЫЕ, а не огрызок — state.messages отсюда содержит ToolMessage
// с полным content.
// toLc/agentGraph наружу не отдаём: иначе каждый вызывающий начнёт собирать
// сообщения сам и молча потеряет SYSTEM_PROMPT (то есть измерит другого агента).
// GraphRecursionError не ловим (в отличие от stream): для eval «упёрся в лимит
// шагов» — это провал кейса с причиной, а не мягкая остановка ответа.
export async function run({ messages }, config = {}) {
  return agentGraph.invoke(
    { messages: toLc(messages) },
    { recursionLimit: recursionLimitFor(config.maxSteps ?? MAX_STEPS) ,
      callbacks: handler ? [handler] : [], 
      runId: config.requestId,
      configurable: { requestId: config.requestId ?? '-' } }
  );
}

export const flushTraces = () => processor?.forceFlush();