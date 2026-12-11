// ─────────────────────────────────────────────────────────────────────────────
// ЭТАП 4. Тот же цикл на LangGraph, но модель зовём СЫРЫМ SDK в узлах.
//
//   START ──▶ agent ──(stop_reason='tool_use')──▶ tools ──▶ agent ──▶ ...
//                └────────────(иначе)────────────▶ END
//
// Контракт: ../agent-contract.js (генератор [mode, payload]). Живая реализация:
// AGENT_IMPL=graph.
//
// Что даёт граф относительно этапа 3: маршрут и состояние объявлены явно
// (доска + reducer), а не размазаны по петле; отсюда растут чекпоинты и
// interrupt/resume.
// Что НЕ даёт: таймеров, ретраев, бюджета тулов — библиотека про оркестрацию,
// а не про политику поведения (см. agents/README.md).
//
// События наружу — через config.writer(...): он работает только если в
// streamMode есть 'custom' (см. GRAPH_MODES), иначе события молча теряются.
// ─────────────────────────────────────────────────────────────────────────────
import { END, START, StateGraph, StateSchema, ReducedValue, GraphRecursionError } from '@langchain/langgraph';
import * as z from 'zod';

import { client, MODEL, MODEL_PARAMS, SYSTEM_PROMPT } from '../llm.js'; // один источник правды
import { TOOLS, runTool } from '../tools.js';
import { sumUsage } from '../utils.js';
import { ev, MAX_STEPS, GRAPH_MODES, recursionLimitFor, withStopNote } from '../agent-contract.js';

// ── Доска ────────────────────────────────────────────────────────────────────
// messages — сырые сообщения в wire-формате Anthropic ({role, content}), где
// content — строка или блоки tool_use/tool_result. server.js уже отдаёт такой
// формат, конвертировать нечего.
//
// full и usage тоже на доске (в этапе 3 это были локальные переменные):
// итог контракта читается из последнего чанка 'values', а не из замыкания.
const State = new StateSchema({
  messages: new ReducedValue(z.array(z.any()).default([]), {
    // Узел возвращает ДЕЛЬТУ (одно новое сообщение), reducer склеивает.
    reducer: (current, next) => [...current, ...next],
  }),
  full: new ReducedValue(z.string().default(''), {
    reducer: (current, next) => current + next,           // текст всех раундов
  }),
  usage: new ReducedValue(z.any().default(null), {
    reducer: (current, next) => sumUsage(current, next),  // сумма по раундам
  }),
});

// Проекция доски в wire-формат: служебный stop_reason нужен роутеру, но API
// такого поля не знает — на отправке его срезаем.
const toWire = (messages) => messages.map(({ role, content }) => ({ role, content }));

// ── Узел 1: спросить модель (≙ 03-loop-generator.js: раунд) ──────────────────
async function agentNode(state, config) {
  config.writer?.(ev.step('agent'));

  const s = client.messages.stream(
    {
      model: MODEL,
      ...MODEL_PARAMS,
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages: toWire(state.messages),
    },
    { signal: config.signal },
  );

  for await (const chunk of s) {
    if (chunk.type !== 'content_block_delta') continue;
    const { delta } = chunk;
    if (delta?.type === 'text_delta' && delta.text) {
      config.writer?.(ev.token(delta.text));      // стрим наружу через writer
    }
  }
  const resp = await s.finalMessage();

  // Текст этого раунда — дельта канала full (reducer склеит по раундам).
  const text = resp.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');

  // Ответ ЦЕЛИКОМ (текст + блоки tool_use): tool_result.tool_use_id ссылается
  // на tool_use.id из этого же сообщения. stop_reason — на доску, чтобы роутер
  // принимал решение, не заглядывая в locals.
  return {
    messages: [{ role: 'assistant', content: resp.content, stop_reason: resp.stop_reason }],
    full: text,
    usage: resp.usage,
  };
}

// ── Узел 2: исполнить тулы (≙ 03-loop-generator.js: шаг 4) ───────────────────
async function toolsNode(state, config) {
  const last = state.messages.at(-1);
  const calls = (last.content ?? []).filter((b) => b.type === 'tool_use');

  // Модель сказала tool_use, но блоков нет — не зацикливаемся молча.
  if (calls.length === 0) {
    return {
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: 'Инструмент не был вызван. Ответь пользователю текстом.' }],
      }],
    };
  }

  const results = [];
  for (const call of calls) {
    let content;
    let preview;
    let isError = false;
    try {
      content = String(await runTool(call.name, call.input));
      preview = content.slice(0, 100);
    } catch (e) {
      isError = true;
      content = `Ошибка инструмента ${call.name}: ${e.message}`;
      preview = e.message;
    }
    config.writer?.(ev.tool({ name: call.name, input: call.input, preview, isError }));
    results.push({ type: 'tool_result', tool_use_id: call.id, content, is_error: isError });
  }

  // ВСЕ результаты — одним сообщением: API требует, чтобы tool_result'ы на блоки
  // одного assistant-сообщения приходили вместе.
  return { messages: [{ role: 'user', content: results }] };
}

// ── Развилка ────────────────────────────────────────────────────────────────
function route(state) {
  const last = state.messages.at(-1);
  return last.stop_reason === 'tool_use' ? 'tools' : END;
}

// ── Сборка ──────────────────────────────────────────────────────────────────
const agentGraph = new StateGraph(State)
  .addNode('agent', agentNode)
  .addNode('tools', toolsNode)
  .addEdge(START, 'agent')
  // pathMap массивом: неизвестный выход из route упадёт на compile(), а не «молча закончит граф»
  .addConditionalEdges('agent', route, ['tools', END])
  .addEdge('tools', 'agent')
  .compile(); // без checkpointer: пауз/interrupt в этом этапе нет

// ── Публичный контракт (см. ../agent-contract.js) ────────────────────────────
export async function* stream({ messages }, config = {}) {
  const limit = recursionLimitFor(config.maxSteps ?? MAX_STEPS);
  // Последний 'values' = итог. Первый чанк 'values' — это ВХОДНОЕ состояние.
  let last = { messages, full: '', usage: null };

  try {
    const chunks = await agentGraph.stream(
      { messages },
      { signal: config.signal, streamMode: GRAPH_MODES, recursionLimit: limit },
    );
    // Мульти-режим отдаёт кортежи [mode, payload] — это и есть контракт.
    for await (const [mode, payload] of chunks) {
      if (mode === 'values') last = payload;
      yield [mode, payload];
    }
  } catch (e) {
    if (!(e instanceof GraphRecursionError)) throw e;  // отмена/сеть/баг — наверх
    const note = '⚠️ Остановился: слишком много шагов.';
    yield ['custom', ev.stop('max_steps', note)];
    yield ['custom', ev.token(note)];
    yield ['values', {
      messages: last.messages,
      full: withStopNote(last.full ?? '', note),
      usage: last.usage ?? null,
      stopReason: 'max_steps',
    }];
  }
}
