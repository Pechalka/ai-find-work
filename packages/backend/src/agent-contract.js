// ── Контракт агентской реализации ─────────────────────────────────────────────
// Единственный формат, который знает server.js. Реализации живут в agents/ и
// друг о друге не знают:
//   agents/01-loop-callbacks.js       этап 1 — колбэки (историческая справка)
//   agents/02-loop-callbacks-full.js  этап 2 — колбэки + таймеры (справка)
//   agents/03-loop-generator.js      этап 3 — генератор, сырой SDK
//   agents/04-graph-raw.js           этап 4 — LangGraph, сырой SDK в узлах
//   agents/05-graph-lc.js            этап 5 — LangGraph + ChatAnthropic
//
// Контракт:
//   export async function* stream(input, config = {})
//     input  = { messages }      // wire-формат Anthropic; вход НЕ мутируем
//     config = { signal, maxSteps }   // maxSteps — РАУНДЫ «модель→тулы→модель»
//     yield  = [mode, payload]   // те же режимы, что у LangGraph
//
// maxSteps намеренно в раундах, а не в супер-шагах графа: иначе лимит значил бы
// разное в разных реализациях. Граф сам умножает его на 2 (recursionLimitFor).
//
// server.js понимает ровно два режима:
//   ['custom', { type: 'token' | 'tool' | 'step' | 'stop' }]  — события по ходу
//   ['values', { messages, full, usage, stopReason? }]        — итог (последний = финал)
//
// Почему генератор, а не колбэки (этапы 01/02): pull-модель сама решает, когда
// запросить следующее событие — backpressure и отмена встроены, а исключение в
// потребителе не ломает SDK-стрим (в push-модели ломало).
export const MAX_STEPS = 8;

// Режимы строго вместе: 'custom' отдаёт то, что узел положил через config.writer,
// 'values' — доску целиком после каждого супер-шага (последний = итог).
export const GRAPH_MODES = ['custom', 'values'];

// Супер-шагов на запрос: agent + tools = 2 на раунд «модель→тулы→модель».
export const recursionLimitFor = (maxSteps = MAX_STEPS) => maxSteps * 2;

// События. Один конструктор на тип — чтобы сервер не парсил свободные объекты.
export const ev = {
  token: (text) => ({ type: 'token', text }),
  tool: ({ name, input, preview, isError }) => ({ type: 'tool', name, input, preview, isError }),
  step: (name) => ({ type: 'step', name }),
  stop: (reason, message) => ({ type: 'stop', reason, message }),
};

// Мягкая остановка: предупреждение дописываем к ответу, чтобы клиент его увидел.
export const withStopNote = (full, note) => (full ? `${full}\n\n${note}` : note);
