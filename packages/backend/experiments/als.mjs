// Демо AsyncLocalStorage: контекст запроса (requestId/фаза) без протаскивания аргументов.
// Запуск: node packages/backend/experiments/als.mjs
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ═══ ЧАСТЬ 1: ALS ═══
const als = new AsyncLocalStorage();

// хелпер-логгер: единственное место, где читается контекст
const log = (kind, msg) => {
  const ctx = als.getStore();                          // ← вот оно
  const id = (ctx?.requestId ?? '--').slice(0, 6);     // вне трейса — '--'
  console.log(`  [${id}] ${kind}: ${msg}   step=${ctx?.step ?? '-'}`);
};

// «глубина»: эти функции не знают ни про Express, ни про трейс
async function embed(t)       { await sleep(5);        log('embed', t); }
async function searchNotes(q) { await embed(q); await sleep(5);  log('retrieval', q); }
async function runTool(n)     { await searchNotes(n); await sleep(10); log('tool', n); }

async function llmCall() {
  const ctx = als.getStore();
  if (ctx) ctx.step++;            // счётчик шагов живёт В КОНТЕКСТЕ, а не в модуле
  await sleep(20);
  log('llm', 'ответ модели');
}

// вход: ОДНА обёртка на запрос — здесь и только здесь известен id
const withTrace = (requestId, fn) => als.run({ requestId, step: 0 }, fn);

const handleRequest = async (q) => {
  await llmCall();        // шаг 1
  await runTool(q);       // внутри: retrieval + embed
  await llmCall();        // шаг 2
};

console.log('== ALS: два запроса параллельно ==');
await Promise.all([
  withTrace(randomUUID(), () => handleRequest('notes A')),
  withTrace(randomUUID(), () => handleRequest('notes B')),
]);
