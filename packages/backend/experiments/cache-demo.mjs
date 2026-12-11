// ЭКСПЕРИМЕНТ: Prompt Caching (context / KV cache) в DeepSeek — через Anthropic-фасад.
//
// Показываем на цифрах:
//   ТЕСТ 1 — холодный старт и build-lag: ОДИН и тот же промпт с паузой.
//            req1 = hit 0 (нечего хитать), req2 после паузы = hit почти всё.
//   ТЕСТ 2 — стабильный префикс + РАЗНЫЙ хвост (как в реальном чате).
//            Первые запросы мимо, затем система "замечает" общий префикс
//            и сохраняет его как единицу -> 3-й запрос хитит большой BIG.
//   ТЕСТ 3 — "ломаем" префикс (меняем одно слово внутри BIG) -> кэш рушится.
//
// Ключевая мысль: кэш = ТОЧНОЕ совпадение стабильного префикса, а не "похожесть".
// В Anthropic-формате usage другой: input_tokens (мимо кэша),
// cache_read_input_tokens (хиты), output_tokens (ответ).
// Цены ниже — offpeak, $ за 1M токенов (в peak всё x2, но hit/miss = 50x всё равно).
//
// Запуск: node packages/backend/experiments/cache-demo.mjs

import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';

process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY не найден в packages/backend/.env');
  process.exit(1);
}

const client = new Anthropic({ apiKey, baseURL: 'https://api.deepseek.com/anthropic' });

// Та же формула, что в server.js (offpeak).
const P = { hit: 0.003, miss: 0.15, out: 0.60 };
const costOf = (u) => {
  const hit = u.cache_read_input_tokens ?? 0;
  const miss = u.input_tokens ?? 0;
  const out = u.output_tokens ?? 0;
  return (hit * P.hit + miss * P.miss + out * P.out) / 1e6;
};

// Большой СТАБИЛЬНЫЙ префикс (system). Между запросами — байт-в-байт одинаковый.
const HEAD = 'Ты — опытный IT-рекрутер и карьерный консультант. Ниже методичка по поиску работы. Опирайся на неё.';
const PARA =
  'Правило: определи цель и роль, приведи резюме в порядок с измеримыми результатами, собери список целевых компаний, готовься к интервью, веди дневник откликов. Воронка: отклик → скрин → тех.интервью → оффер. ';

// Уникальный "нонс" на КАЖДЫЙ запуск: префикс не совпадает с прошлыми прогонами,
// поэтому req1 каждый раз реально холодный. Внутри одного прогона RUN_ID один и
// тот же, поэтому последующие запросы прогреваются и хит возвращается.
const RUN_ID = Date.now();
const BIG = `[run:${RUN_ID}]\n` + HEAD + '\n\n' + PARA.repeat(80); // большой стабильный префикс

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OPTS = { model: 'deepseek-flash', thinking: { type: 'disabled' }, max_tokens: 24, temperature: 0 };

async function ask(system, question) {
  const res = await client.messages.create({
    ...OPTS,
    system,
    messages: [{ role: 'user', content: question }],
  });
  return res.usage;
}

function line(tag, u) {
  const hit = u.cache_read_input_tokens ?? 0;
  const miss = u.input_tokens ?? 0;
  const out = u.output_tokens ?? 0;
  console.log(
    `${tag} | in ${String(miss).padStart(4)} | hit ${String(hit).padStart(4)} | out ${String(out).padStart(3)} | $${costOf(u).toFixed(7)}`
  );
}

// --- ТЕСТ 1: одинаковый промпт дважды (холод + build-lag) ---
console.log('\n=== ТЕСТ 1: один и тот же промпт дважды (пауза 5с) ===');
const q1 = 'В одном предложении: главный шаг в поиске работы?';
line('req1 (холод)    ', await ask(BIG, q1));
await sleep(5000);
line('req2 (после 5с) ', await ask(BIG, q1));

// --- ТЕСТ 2: стабильный префикс, разный хвост (как в чате) ---
console.log('\n=== ТЕСТ 2: system=BIG одинаковый, вопрос меняется (паузы 5с) ===');
line('reqA            ', await ask(BIG, 'Дай 1 короткий совет по резюме.'));
await sleep(5000);
line('reqB (+5с)      ', await ask(BIG, 'Дай 1 короткий совет по интервью.'));
await sleep(5000);
line('reqC (+5с)      ', await ask(BIG, 'Дай 1 короткий совет по нетворкингу.'));

// --- ТЕСТ 3: ломаем префикс (меняем одно слово внутри BIG) ---
console.log('\n=== ТЕСТ 3: меняем слово внутри BIG -> кэш рушится ===');
const BIG_BROKEN = BIG.replace('Правило:', 'Принцип:');
line('reqD (broken)   ', await ask(BIG_BROKEN, 'Дай 1 короткий совет по нетворкингу.'));

console.log('\nГотово.');
