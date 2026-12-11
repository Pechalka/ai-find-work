// packages/backend/traces.js
import { query } from './db.js';
import { calcCost } from './utils.js';

export async function logStep({ requestId, step, model, usage, toolCalls = [], durationMs }) {
  const { cost } = calcCost(usage, model);
  const cacheRead = usage?.cache_read_input_tokens ?? 0;             
  const inputTokens = (usage?.input_tokens ?? 0)
    + cacheRead
    + (usage?.cache_creation_input_tokens ?? 0);   
 
  try {
  await query(
    `INSERT INTO traces (request_id, step, model, input_tokens, cache_read, output_tokens,
                         cost_usd, tool_calls, duration_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [requestId, step, model, inputTokens, cacheRead, usage?.output_tokens ?? 0,
     cost, toolCalls.join(', '), Math.round(durationMs)],
  );
  } catch (e) {
    console.warn(`[trace] шаг ${step} не записан: ${e.message}`);
  }
}


// SELECT request_id, count(*) AS steps, round(sum(cost_usd), 6) AS cost_usd
//   FROM traces
//  WHERE created_at >= current_date
//  GROUP BY request_id
//  ORDER BY cost_usd DESC
//  LIMIT 10;