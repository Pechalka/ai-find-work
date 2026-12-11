// Сравнение реализаций агента на одних и тех же промптах (A/B без сервера и UI).
// Запуск:  node tools/parity.mjs               — все зарегистрированные реализации
//          node tools/parity.mjs loop graph    — выборочно
//
// Что печатает: число шагов/тулов/токенов, ttft, total, usage и стоимость.
// Одинаковая последовательность (start → tool_call → token… → done) при разных
// ttft/cost — это и есть «tradeoffs числами» для agents/README.md.
import { agents } from '../src/agents/index.js';
import { MAX_STEPS } from '../src/agent-contract.js';
import { calcCost } from '../src/utils.js';
import { MODEL } from '../src/llm.js';

const PROMPTS = [
  { id: 'A', text: 'Ответь одним словом: привет', tools: 0 },
  { id: 'B', text: 'Покажи все удалённые вакансии из базы (используй filter_vacancies).', tools: 1 },
];

const wanted = process.argv.slice(2);
const chosen = wanted.length ? wanted : Object.keys(agents);

for (const id of chosen) {
  const impl = agents[id];
  if (!impl) {
    console.error(`нет реализации "${id}" (есть: ${Object.keys(agents).join(', ')})`);
    continue;
  }

  for (const p of PROMPTS) {
    const t0 = Date.now();
    let ttft = null;
    let tokens = 0;
    let steps = 0;
    const tools = [];
    let final = null;

    for await (const [mode, payload] of impl.stream(
      { messages: [{ role: 'user', content: p.text }] },
      { maxSteps: MAX_STEPS },
    )) {
      if (mode === 'values') { final = payload; continue; }   // последний = итог
      if (payload.type === 'token') {
        if (ttft === null) ttft = Date.now() - t0;
        tokens++;
      } else if (payload.type === 'tool') {
        tools.push(payload.name);
      } else if (payload.type === 'step') {
        steps++;
      }
    }

    const total = Date.now() - t0;
    const usage = final?.usage;
    const { cost, tier } = calcCost(usage, MODEL);

    console.log(
      `${id.padEnd(9)} ${p.id}  ttft=${String(ttft ?? '-').padStart(5)}ms ` +
      `total=${String(total).padStart(5)}ms  steps=${steps}  tools=[${tools.join(',')}]  ` +
      `chunks=${tokens}  in/out=${usage?.input_tokens ?? 0}/${usage?.output_tokens ?? 0}  ` +
      `cost=$${cost.toFixed(9)} (${tier})` +
      (final?.stopReason ? `  stop=${final.stopReason}` : ''),
    );
    console.log(`          ответ: ${JSON.stringify((final?.full ?? '').slice(0, 90))}`);

    if (tools.length !== p.tools) {
      console.warn(`          ⚠️ ожидалось тулов: ${p.tools}, было: ${tools.length} (поведение модели)`);
    }
  }
}
