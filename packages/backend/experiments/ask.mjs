// То же самое, но через официальный Anthropic SDK, направленный на DeepSeek.
// Запуск:  node packages/backend/experiments/ask.mjs
//
// DeepSeek предоставляет Anthropic-совместимый эндпоинт:
//   baseURL = https://api.deepseek.com/anthropic
// Тот же SDK, что используется для Claude, только другой baseURL и ключ.
// Сравни с ask-raw.mjs (там тот же запрос голым fetch).

import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

// .env -> process.env (встроенная функция Node)
process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY не найден в packages/backend/.env');
  process.exit(1);
}

const client = new Anthropic({
  apiKey,
  baseURL: 'https://api.deepseek.com/anthropic',
});

// СИСТЕМНЫЙ ПРОМПТ — роль/тон/правила модели (отдельное поле system).
const systemPrompt = `Ты — опытный IT-рекрутер и карьерный консультант.
Отвечай кратко, по делу, по-русски.`;

// ПОЛЬЗОВАТЕЛЬСКИЙ ЗАПРОС.
const userMessage = 'В одном предложении: что такое эмбеддинг?';

// Тело запроса — те же поля, что в ask-raw, но аргументами create().
const message = await client.messages.create({
  model: 'deepseek-flash',
  max_tokens: 1000,
  system: systemPrompt,
  messages: [{ role: 'user', content: userMessage }],
  thinking: { type: 'disabled' }, // DeepSeek по умолчанию «думает» — тут выключаем
});

const reply = message.content
  .filter((b) => b.type === 'text')
  .map((b) => b.text)
  .join('');

console.log('=== ОТВЕТ ===');
console.log(reply);

console.log('\n=== USAGE (токены) ===');
console.log(message.usage);
