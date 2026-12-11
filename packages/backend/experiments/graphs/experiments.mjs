// Эксперимент LangGraph v1: state → node → edge → reducer.
// Запуск: node packages/backend/experiments/graphs/experiments.mjs
import { END, START, StateGraph, StateSchema, ReducedValue, GraphRecursionError } from '@langchain/langgraph';
import * as z from 'zod';

export const State = new StateSchema({
  count: new ReducedValue(z.number().default(0), { reducer: (a, b) => a + b }),
  log:   new ReducedValue(z.array(z.string()).default([]), { reducer: (a, b) => [...a, ...b] }),
  note:  z.string().default(''),
});

const draft = (s) => {
  const step = s.count + 1;
  console.log(`  draft: count ${s.count} → ${step}`);
  return { count: 2, log: [`draft #${step}`], note: `шаг ${step}` };
};

const check = (s) => {
  console.log(`  check: count=${s.count}, note="${s.note}"`);
  return {};                       // узел-предикат ничего не меняет
};

const route = (s) => (s.count < 3 ? 'draft' : END);   // тот самый if, но декларативно

const graph = new StateGraph(State)
  .addNode('draft', draft)
  .addNode('check', check)
  .addEdge(START, 'draft')
  .addEdge('draft', 'check')
  .addConditionalEdges('check', route)
  .compile();

console.log('=== цикл: выход по conditional edge ===');
console.log('RESULT:', JSON.stringify(await graph.invoke({})));

console.log('=== recursionLimit=4 ===');
try {
  await graph.invoke({}, { recursionLimit: 4 });
  console.log('лимит не сработал');
} catch (e) {
  console.log(e instanceof GraphRecursionError ? `✔ GraphRecursionError: ${e.message}` : `✖ ${e}`);
}
