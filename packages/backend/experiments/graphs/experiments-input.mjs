// Сценарий: спрашиваем ввод → кладём в доску → отвечаем 'ответ на ...'
// Запуск: node packages/backend/experiments/graphs/experiments-input.mjs
import * as readline from 'node:readline';
import { END, START, StateGraph, StateSchema, ReducedValue, interrupt, Command, MemorySaver } from '@langchain/langgraph';
import * as z from 'zod';

// ── служебное: очередь строк из stdin (к графу отношения не имеет) ────────
const rl = readline.createInterface({ input: process.stdin });
const lines = [];
const waiting = [];
rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
rl.on('close', () => {
  while (waiting.length) waiting.shift()(undefined);
});
const askUser = (prompt) => {
  process.stdout.write(prompt);
  return new Promise((resolve) => (lines.length ? resolve(lines.shift()) : waiting.push(resolve)));
};

// ── 1. ДОСКА: список строк, правило «дописать в конец» ────────────────────
const State = new StateSchema({
  board: new ReducedValue(z.array(z.string()).default([]), {
    reducer: (было, пришло) => [...было, ...пришло],
  }),
  stop: z.boolean().default(false), 
  last: z.string().default(''), 
  ok: z.boolean().default(false), 
});

// ── 2. ШАГ: спрашивает ввод, возвращает ДВЕ новые строки ─────────────────
const ask = async (state) => {
    const input = await askUser(`[${state.board.length} строк] введи текст (q = выход): `);

    if (input === undefined || input.trim() === 'q') {
        return { stop: true,  board: [`я: q (запрос выхода)`]} ;                                      // только флаг
    }
    
    const text = input.trim();
    return { last: text, board: [`я: ${text}`]};   // дописать 2 строки
};

const say = (text) => {
  console.log(text);          // 1) видно сразу
  return { board: [text] };   // 2) и уходит на доску (дельта — одна строка)
};

const route = (state) => {
  if (state.stop) return 'bye';
  const cmd = state.last.toLowerCase();      
  if (cmd === 'name')   return 'name';
  if (cmd === 'help')   return 'help';       
  if (cmd === 'delete') return 'confirm';    
  return 'echo';
};

const echo = (state) => say(`бот: ответ на ${state.last}`);
const name = () => say('бот: меня зовут бот');
const help = () => say('бот: команды: name, help, delete, q'); 
const bye  = () => say('бот: пока');
const del = () => say('бот: deleted');

// const confirm = async () => {
//   const answer = await askUser('   вы уверены? (y/n): ');
//   const ok = String(answer).trim().toLowerCase() === 'y';
//   console.log(ok ? '   -> подтверждено' : '   -> отмена, возвращаемся в цикл');
//   return { ok };   // false тоже пишем, иначе прошлое true «залипнет»
// };
const confirm = () => {
  const answer = interrupt('   вы уверены? (y/n): ');
  const ok = String(answer).trim().toLowerCase() === 'y';
  console.log(ok ? '   -> подтверждено' : '   -> отмена, возвращаемся в цикл');
  return { ok };   // false тоже пишем, иначе прошлое true «залипнет»
};

const graph = new StateGraph(State)
  .addNode('del', del).addEdge('del', 'ask')
  .addNode('echo', echo).addEdge('echo', 'ask')
  .addNode('name', name).addEdge('name', 'ask')
  .addNode('help', help).addEdge('help', 'ask') 
  .addNode('confirm', confirm).addConditionalEdges('confirm', (state) => (state.ok ? 'del' : 'ask'))
  .addNode('ask', ask).addEdge(START, 'ask').addConditionalEdges('ask', route)
  .addNode('bye', bye).addEdge('bye', END)
  .compile({ checkpointer: new MemorySaver() }); 
  //   .compile();

// ── 4. ЗАПУСК ───────────────────────────────────────────────────────────
const config = { configurable: { thread_id: 'experiment-1' } };
let result = await graph.invoke({}, config);

// const result = await graph.invoke({});


// while (result.__interrupt__?.length) {
//   const question = result.__interrupt__[0].value;   // вопрос, который выбросил interrupt()
//   const answer = await askUser(question);           // «клиент» даёт ответ
//   console.log(`   [граф на паузе, снаружи отвечаем: ${answer}]`);
//   result = await graph.invoke(new Command({ resume: answer }), config);   // продолжить
// }

const pendingQuestion = async () => {
  const snapshot = await graph.getState(config);
  return snapshot.tasks?.[0]?.interrupts?.[0]?.value;
};


for (let question = await pendingQuestion(); question; question = await pendingQuestion()) {
  const answer = await askUser(question);           // «клиент» даёт ответ
  console.log(`   [граф на паузе, снаружи отвечаем: ${answer}]`);
  result = await graph.invoke(new Command({ resume: answer }), config);   // продолжить
}

rl.close();

console.log('ДОСКА:');
result.board.forEach((line, i) => console.log(`  [${i}] ${line}`));
