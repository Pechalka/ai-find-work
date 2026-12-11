// packages/backend/limits.js
// Не больше 10 запросов в минуту с адреса и не больше $5 в сутки.
// Одна проверка ДО вызова модели: после вызова деньги уже потрачены.

import { query } from './db.js';

const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN ?? 10);
const DAILY_BUDGET_USD  =  Number(process.env.DAILY_BUDGET_USD ?? 5);

export const limits = { RATE_LIMIT_PER_MIN, DAILY_BUDGET_USD };

// ip → времена запросов. В проде это Redis (один счётчик на все инстансы), здесь — память процесса.
const hits = new Map();

// Единственный источник правды о расходе — таблица traces.
// Сутки считаем явно в UTC: current_date зависит от TimeZone сессии.
export async function spentToday() {
  const { rows } = await query(
    `SELECT coalesce(sum(cost_usd), 0)::float8 AS spent
       FROM traces
      WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
  );
  return rows[0].spent;
}

export const getLimitsConfig = async () => {
    const spent = await spentToday();
    return {
        spent,
        RATE_LIMIT_PER_MIN,
        DAILY_BUDGET_USD
    }
}

// Частота: дешёвая проверка, только память процесса. 429 = «ты слишком быстрый».
export function rateLimit(req, res, next) {
  const now = Date.now();
  const calls = (hits.get(req.ip) ?? []).filter((t) => now - t < 60_000); // скользящее окно
  hits.set(req.ip, calls);

  if (calls.length >= RATE_LIMIT_PER_MIN) {
    const retryAfter = Math.ceil((60_000 - (now - calls[0])) / 1000);
    return res.status(429).json({ error: 'rate limit', limit: RATE_LIMIT_PER_MIN, retryAfter });
  }

  calls.push(now);
  next();
}

// Деньги: ходит в БД, поэтому только на платных роутах. 503 = «я больше не могу тратить».
export async function budget(req, res, next) {
  const spent = await spentToday().catch(() => 0);   // БД лежит → не блокируем продукт
  if (spent >= DAILY_BUDGET_USD) {
    return res.status(503).json({ error: 'daily budget exhausted', spent, limit: DAILY_BUDGET_USD });
  }
  next();
}
