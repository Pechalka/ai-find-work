// Демонстрация STATELESS-API: "память" чата живёт ТОЛЬКО в массиве messages,
// который вы отправляете сами. Модель между запросами ничего не помнит.
//
//   A) шлём всю историю     -> модель "помнит" имя
//   B) шлём только вопрос    -> модель имени не знает
//
// Запуск: node packages/backend/experiments/remember-demo.mjs

import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY не найден в packages/backend/.env');
  process.exit(1);
}

const client = new Anthropic({ apiKey, baseURL: 'https://api.deepseek.com/anthropic' });

// Задача простая -> thinking выключаем (дешевле, без обрезов).
const OPTS = {
  model: 'deepseek-flash',
  thinking: { type: 'disabled' },
  max_tokens: 256,
};

async function ask(messages) {
  const res = await client.messages.create({ ...OPTS, messages });
  return res.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

// --- Ход 1: пользователь представляется ---
const intro = 'Привет, меня зовут Андрей';
const reply1 = await ask([{ role: 'user', content: intro }]);
console.log('ХОД 1');
console.log('  user     :', intro);
console.log('  assistant:', reply1);
console.log();

// --- Сценарий A: шлём ВСЮ историю (intro + ответ + новый вопрос) ---
const question = 'Как меня зовут?';
const replyA = await ask([
  { role: 'user', content: intro },
  { role: 'assistant', content: reply1 },
  { role: 'user', content: question },
]);
console.log("СЦЕНАРИЙ A — С ИСТОРИЕЙ (шлём весь диалог)");
console.log('  user     :', question);
console.log('  assistant:', replyA);
console.log();

// --- Сценарий B: шлём ТОЛЬКО вопрос, без истории ---
const replyB = await ask([{ role: 'user', content: question }]);
console.log('СЦЕНАРИЙ B — БЕЗ ИСТОРИИ (шлём только вопрос)');
console.log('  user     :', question);
console.log('  assistant:', replyB);
