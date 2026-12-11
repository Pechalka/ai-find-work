// Простейший скрипт: один запрос к модели DeepSeek — БЕЗ SDK, голым fetch.
// Запуск (из любой папки):  node packages/backend/experiments/ask-raw.mjs
//
// DeepSeek отдаёт Anthropic-совместимый эндпоинт, поэтому «сырой» протокол такой:
//  - POST https://api.deepseek.com/anthropic/v1/messages
//  - заголовок x-api-key: <ключ>  (или Authorization: Bearer)
//  - system передаётся ОТДЕЛЬНЫМ полем, а не сообщением с role: 'system'
//  - ответ: массив content-блоков, текст — в блоках type: 'text'
//  - usage — сколько токенов потрачено
// Сравни с ask.mjs, где то же самое уже через SDK.

import path from 'node:path';

// Подгружаем переменные из packages/backend/.env в process.env
// (встроенная функция Node, dotenv не нужен)
process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY не найден в packages/backend/.env');
  process.exit(1);
}

// СИСТЕМНЫЙ ПРОМПТ — роль/тон/ограничения модели (в Anthropic API — отдельное поле).
const systemPrompt = `Ответь строго в формате JSON с полями title, skills
`;

// ПОЛЬЗОВАТЕЛЬСКОЕ СООБЩЕНИЕ — конкретный запрос на этот раз.
const userMessage = 'что такое API?';

// Обычный HTTP POST — тот же curl, только из кода.
const response = await fetch('https://api.deepseek.com/anthropic/v1/messages', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01', // фасад его игнорирует, но так делает SDK
  },
  body: JSON.stringify({
    model: 'deepseek-flash',
    max_tokens: 1000, // в Anthropic API обязателен
    system: systemPrompt,
    thinking: { type: 'disabled' }, // DeepSeek по умолчанию «думает» — тут выключаем
    messages: [
      { role: 'user', content: userMessage },
    ],
  }),
});

if (!response.ok) {
  // 401 — неверный ключ, 402 — нет баланса, 429 — лимит запросов
  console.error('HTTP', response.status, await response.text());
  process.exit(1);
}

const data = await response.json();

// Текст склеиваем из блоков type: 'text' (бывают ещё блоки 'thinking').
const reply = data.content
  .filter((b) => b.type === 'text')
  .map((b) => b.text)
  .join('');

console.log('=== ВОПРОС ===');
console.log(userMessage);

console.log('\n=== ОТВЕТ ===');
console.log(reply);

console.log('\n=== USAGE (токены) ===');
console.log(data.usage);
