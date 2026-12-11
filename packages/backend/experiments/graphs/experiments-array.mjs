// Эксперимент на массиве строк. Запуск: node packages/backend/experiments/graphs/experiments-array.mjs
import { END, START, StateGraph, StateSchema, ReducedValue } from '@langchain/langgraph';
import * as z from 'zod';

const State = new StateSchema({
  // доска-список: reducer ДОПИСЫВАЕТ пришедшие элементы в конец
  board: new ReducedValue(z.array(z.string()).default([]), { reducer: (a, b) => [...a, ...b] }),
  // то же самое, но числом: прибавить
  count: new ReducedValue(z.number().default(0), { reducer: (a, b) => a + b }),
});

// узел возвращает ДЕЛЬТУ: одна новая строка + единица
const write = (s) => {
  console.log(`  доска=${JSON.stringify(s.board)} count=${s.count} -> кладу ["#${s.count + 1}"] и count: 1`);
  return { board: [`#${s.count + 1}`], count: 1 };
};

const mk = (node) =>
  new StateGraph(State)
    .addNode('n', node)
    .addEdge(START, 'n')
    .addConditionalEdges('n', (s) => (s.board.length < 3 ? 'n' : END))
    .compile();

console.log('=== 1. дельта (правильно) ===');
console.log('RESULT', JSON.stringify(await mk(write).invoke({})));

console.log('=== 2. узел вернул [] — доска не растёт ===');
try {
  await mk(() => ({ board: [], count: 0 })).invoke({}, { recursionLimit: 5 });
} catch (e) {
  console.log('✔ остановлено:', e.message.split('\n')[0]);
}

console.log('=== 3. узел вернул ВЕСЬ список вместо дельты ===');
console.log('RESULT', JSON.stringify(await mk((s) => ({ board: [...s.board, `#${s.board.length + 1}`] })).invoke({})));
