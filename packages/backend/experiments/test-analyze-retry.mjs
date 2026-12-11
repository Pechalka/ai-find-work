// Детерминированный тест: zod-валидация + ретрай-цикл extractStructured.
// Не ходит в сеть: подсовываем фейковый client, который отдаёт заранее
// заготовленные "ответы модели". Так видно, что при кривых полях цикла
// возвращает модели её же вызов + ошибки и повторяет до валидного ответа.

import {
  OUTPUT_TOOLS,
  AnalysisSchema,
  extractStructured,
} from '../src/tools.js';

let failed = 0;
const assert = (cond, msg) => {
  if (cond) {
    console.log(`  ✓ ${msg}`);
  } else {
    console.error(`  ✗ ${msg}`);
    failed++;
  }
};

// Ответ "модели": один tool_use блок, как его вернул бы Anthropic SDK.
const toolMsg = (input, id) => ({
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id, name: 'emit_vacancy_analysis', input }],
  usage: {
    input_tokens: 100,
    output_tokens: 40,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  },
});

// Фейковый client: отдаёт ответы из очереди, запоминает переданные параметры.
const fakeClient = (queue) => {
  const calls = [];
  return {
    calls,
    messages: {
      create: async (params) => {
        calls.push(params);
        if (queue.length === 0) throw new Error('очередь фейковых ответов пуста');
        return queue.shift();
      },
    },
  };
};

// ── Тест A: zod ловит неверные типы ─────────────────────────────────────────
console.log('A) zod-валидация:');
const badInput = {
  salary_from: '3500', // строка вместо number
  salary_to: null,
  currency: 'USD',
  skills: ['react', 'node'],
  match: { score: '72', strengths: [], gap: [] }, // строка вместо integer
};
const parsedBad = AnalysisSchema.safeParse(badInput);
assert(!parsedBad.success, 'кривой input НЕ проходит валидацию');
if (!parsedBad.success) {
  const issues = parsedBad.error.issues.map(
    (i) => `${i.path.join('.')}: ${i.message}`,
  );
  console.log('    ошибки →', issues);
  assert(issues.length >= 2, 'zod вернул несколько понятных ошибок');
}

// ── Тест B: ретрай bad -> good ──────────────────────────────────────────────
console.log('\nB) ретрай: 1-я попытка кривая, 2-я валидная:');
const goodInput = {
  salary_from: 3500,
  salary_to: null,
  currency: 'USD',
  skills: ['react', 'node'],
  seniority: 'middle',
  match: {
    score: 72,
    strengths: ['react 8 лет'],
    gap: ['нет Vue'],
    questions: ['Какие задачи на бэкенде?', 'Какой процесс релизов?', 'Есть ли on-call?'],
  },
};
const client = fakeClient([
  toolMsg(badInput, 'tu_1'),
  toolMsg(goodInput, 'tu_2'),
]);

const result = await extractStructured({
  client,
  model: 'fake-model',
  schema: AnalysisSchema,
  tool: OUTPUT_TOOLS[0],
  system: 'sys',
  prompt: 'prompt',
});

assert(result.attempts === 2, `понадобилось 2 попытки (получено ${result.attempts})`);
assert(result.data.match.score === 72, 'вернулся валидный score = 72');
assert(client.calls.length === 2, 'модель вызвана ровно 2 раза');

// Проверяем, что во 2-й вызов ушла обратная связь: tool_result с is_error.
const secondCallLastMsg = client.calls[1].messages.at(-1);
const toolResult = Array.isArray(secondCallLastMsg.content)
  ? secondCallLastMsg.content.find((b) => b.type === 'tool_result')
  : null;
assert(!!toolResult, 'во 2-й вызов добавлен tool_result');
assert(toolResult?.is_error === true, 'tool_result помечен is_error = true');
assert(
  toolResult?.tool_use_id === 'tu_1',
  'tool_result ссылается на tool_use_id = tu_1',
);
console.log('    обратная связь для модели →', toolResult?.content);

// ── Тест C: все попытки кривые -> бросаем ошибку ────────────────────────────
console.log('\nC) ретрай исчерпан (все попытки кривые):');
const badClient = fakeClient([
  toolMsg(badInput, 'tu_1'),
  toolMsg(badInput, 'tu_2'),
  toolMsg(badInput, 'tu_3'),
]);
let threw = false;
try {
  await extractStructured({
    client: badClient,
    model: 'fake-model',
    schema: AnalysisSchema,
    tool: OUTPUT_TOOLS[0],
    system: 'sys',
    prompt: 'prompt',
    attempts: 3,
  });
} catch (e) {
  threw = true;
  console.log('    ошибка →', e.message);
}
assert(threw, 'после 3 неудачных попыток бросается исключение');
assert(badClient.calls.length === 3, 'сделано ровно 3 попытки');

console.log(`\nИтог: ${failed === 0 ? 'ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ ✅' : `${failed} проверок упало ❌`}`);
process.exitCode = failed === 0 ? 0 : 1;
