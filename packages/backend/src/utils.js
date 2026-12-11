
// Прайс deepseek-flash, $ за 1M токенов. off-peak = ровно половина peak.
const PRICES = {
  'deepseek-flash': {
    peak:    { hit: 0.006, miss: 0.30, out: 1.20 },
    offpeak: { hit: 0.003, miss: 0.15, out: 0.60 },
  },
  'deepseek-v4-pro': {
    peak:    { hit: 0.044, miss: 1.32, out: 3.96 },
    offpeak: { hit: 0.022, miss: 0.66, out: 1.98 },
  },

  'qwen3:8b': {
    peak:    { hit: 0, miss: 0, out: 0 },
    offpeak: { hit: 0, miss: 0, out: 0 },
  },
};

// Peak: 01:00–04:00 и 06:00–10:00 UTC, Пн–Пт (праздники Китая не учитываем).
function isPeak(date = new Date()) {
  const day = date.getUTCDay();          // 0=вс .. 6=сб
  const hour = date.getUTCHours();
  const weekday = day >= 1 && day <= 5;
  const peakHours = (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
  return weekday && peakHours;
}

export function calcCost(usage, model) {
  const prices = PRICES[model];
  if (!prices) {
    throw new Error(
      `calcCost: нет прайса для модели «${model}» (есть: ${Object.keys(PRICES).join(', ')})`,
    );
  }
  const hit  = usage?.cache_read_input_tokens ?? 0;
  const miss = usage?.input_tokens ?? 0;
  const out  = usage?.output_tokens ?? 0;

  const tier = isPeak() ? 'peak' : 'offpeak';
  const p = prices[tier];
  return { cost: (hit * p.hit + miss * p.miss + out * p.out) / 1_000_000, tier };
}

export function sumUsage(a, b) {
  return {
    input_tokens: (a?.input_tokens ?? 0) + (b?.input_tokens ?? 0),
    output_tokens: (a?.output_tokens ?? 0) + (b?.output_tokens ?? 0),
    cache_read_input_tokens:
      (a?.cache_read_input_tokens ?? 0) + (b?.cache_read_input_tokens ?? 0),
    cache_creation_input_tokens:
      (a?.cache_creation_input_tokens ?? 0) + (b?.cache_creation_input_tokens ?? 0),
  };
}

// ── Эмбеддинги (Ollama) ───────────────────────────────────────────────────────
// Ollama — локальный сервис (по умолчанию http://localhost:11434).
// POST /api/embed: input строкой или массивом → { embeddings: number[][] }.
// Модель по умолчанию bge-m3 (1024-мерная, мультиязычная).
export async function embed(texts) {
  const url   = process.env.OLLAMA_URL   ?? 'http://localhost:11434';
  const model = process.env.EMBED_MODEL  ?? 'bge-m3';
  const input = Array.isArray(texts) ? texts : [texts];

  const res = await fetch(`${url}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`embed: ${res.status} ${res.statusText} ${body}`.trim());
  }
  const data = await res.json();
  return data.embeddings; // number[][] — по вектору на каждый текст
}
