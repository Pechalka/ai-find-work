// Эксперимент: умеет ли официальный Anthropic SDK говорить с DeepSeek
// через их «антропо-фасад» (https://api.deepseek.com/anthropic).
//
// Запуск:  node packages/backend/experiments/test-anthropic-deepseek.mjs
//
// Проверяем три вещи по порядку:
//   1) связка вообще работает (обычный текстовый ответ);
//   2) tool calling (портативный структурный вывод);
//   3) нативный output_format (ожидаем, что НЕ сработает — beta игнорируется).
// По результату решаем, строить структуру на Anthropic SDK или откатиться
// на openai SDK + json_object.

import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY не найден в packages/backend/.env');
  process.exit(1);
}

// baseURL переключает SDK с Anthropic на «антропо-фасад» DeepSeek.
const client = new Anthropic({
  apiKey,
  baseURL: 'https://api.deepseek.com/anthropic',
});

const MODEL = 'deepseek-flash';

// --- ТЕСТ 1: работает ли связка Anthropic SDK <-> DeepSeek ---------------
console.log('\n=== ТЕСТ 1: базовый вызов ===');
try {
  const m1 = await client.messages.create({
    model: MODEL,
    max_tokens: 100,
    system: 'Отвечай кратко, по-русски.',
    messages: [{ role: 'user', content: 'Скажи "привет" одним словом.' }],
  });
  console.log('OK, content:');
  console.log(m1.content);
} catch (e) {
  console.error('FAILED:', e.status, e.message);
}

// --- ТЕСТ 2: tool calling (портативный структурный вывод) -----------------
console.log('\n=== ТЕСТ 2: tool calling ===');
try {
  const m2 = await client.messages.create({
    model: MODEL,
    max_tokens: 500,
    tools: [
      {
        name: 'emit_vacancy_analysis',
        description: 'Верни структурированный анализ вакансии',
        input_schema: {
          type: 'object',
          properties: {
            salary_from: { type: ['number', 'null'] },
            salary_to: { type: ['number', 'null'] },
            currency: { type: ['string', 'null'] },
            skills: { type: 'array', items: { type: 'string' } },
          },
          required: ['salary_from', 'salary_to', 'currency', 'skills'],
        },
      },
    ],
    tool_choice: { type: 'tool', name: 'emit_vacancy_analysis' },
    messages: [
      {
        role: 'user',
        content: 'Вакансия: React dev, от 1000 до 3000 USD. Навыки: React, Node.',
      },
    ],
  });
  const toolUse = m2.content.find((b) => b.type === 'tool_use');
  console.log('stop_reason:', m2.stop_reason);
  console.log('tool_use input:', JSON.stringify(toolUse?.input, null, 2));
} catch (e) {
  console.error('FAILED:', e.status, e.message);
}

// --- ТЕСТ 3: нативный output_format (ждём провал) -------------------------
console.log('\n=== ТЕСТ 3: нативный output_format ===');
try {
  const m3 = await client.messages.create({
    model: MODEL,
    max_tokens: 300,
    messages: [
      { role: 'user', content: 'React dev, от 1000 до 3000 USD, skills: React, Node.' },
    ],
    // beta-фича Anthropic; DeepSeek игнорирует anthropic-beta -> ждём обычный текст
    output_format: {
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: {
          salary_from: { type: ['number', 'null'] },
          skills: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  });
  console.log('content:', m3.content);
  console.log('parsed_output:', m3.parsed_output ?? '(нет)');
} catch (e) {
  console.error('FAILED (ожидаемо):', e.status, e.message);
}

console.log('\n=== ГОТОВО ===');
