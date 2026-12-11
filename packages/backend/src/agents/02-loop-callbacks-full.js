// ─────────────────────────────────────────────────────────────────────────────
// ЭТАП 2. Та же петля на колбэках + robustness. НЕ подключён к серверу.
//
// Как её вызывал старый server.js:
//
//   const result = await runAgentStream({
//     apiMessages,                 // ВНИМАНИЕ: имя другое, и массив МУТИРУЕТСЯ
//     signal: controller.signal,
//     onToken: (piece) => send({ type: 'token', text: piece }),
//     onToolCall: ({ name, input, preview, isError }) => send({ type: 'tool_call', ... }),
//   });
//   // → { full, usage } | { full, usage, stopReason: 'stalled' | 'bad_response'
//   //                                          | 'tool_budget' | 'max_steps' }
//
// Что добавилось относительно этапа 1: idle-guard (модель замолчала → рвём),
// hard-timer на раунд, повтор раунда (только если ничего не отдали — иначе дубли),
// бюджет вызовов (5 за раунд / 15 за запрос), защита от stop_reason='tool_use'
// без блоков.
//
// Почему несовместима с новым сервером: тот же push-контракт колбэков.
// Осторожно при сравнении с этапом 1: здесь ДРУГОЙ SYSTEM_PROMPT (короткий) и
// вход мутируется — это не «лучше/хуже», это разные условия эксперимента.
// ─────────────────────────────────────────────────────────────────────────────
import path from 'path';
import dotenv from 'dotenv';
import Anthropic from '@anthropic-ai/sdk';
import { TOOLS, runTool } from '../tools.js';
import { sumUsage } from '../utils.js';

dotenv.config({ path: path.join(import.meta.dirname, '..', '..', '.env') });

// Клиент DeepSeek через Anthropic-совместимый фасад.
// Тот же SDK, что и для Claude, только другой baseURL и ключ DeepSeek.
export const client = new Anthropic({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: 'https://api.deepseek.com/anthropic',
});

export const MODEL = 'deepseek-flash';

// Таймауты на ОДИН раунд обращения к модели. Переопределяются через .env:
//   ROUND_IDLE_MS — сколько модель может МОЛЧАТЬ (без единого события), прежде
//                   чем мы прервём вызов. Ловит случай, когда тело ответа «замолчало»
//                   (сокет открыт, но данных нет) и finalMessage() висит вечно —
//                   AbortSignal сам по себе такой залипший read не рвёт.
//   ROUND_HARD_MS — жёсткий предел на раунд (страховка для сети).
//   ROUND_RETRIES — сколько раз повторить вызов раунда, если он «замолчал»
//                   (столл флапающий, поэтому повтор часто спасает).
const ROUND_IDLE_MS = Number(process.env.ROUND_IDLE_MS ?? 12_000);
const ROUND_HARD_MS = Number(process.env.ROUND_HARD_MS ?? 90_000);
const ROUND_RETRIES = Number(process.env.ROUND_RETRIES ?? 1);

export const SYSTEM_PROMPT =
  'Ты — ассистент по поиску работы. Отвечай кратко, по делу, по-русски.\n' +
  'Работа с инструментами:\n' +
  '- Всегда опирайся на данные инструментов; НЕ выдумывай, сколько вакансий в базе и что в них.\n' +
  '- Если просят показать/найти/перечислить вакансии — вызывай search_vacancies и показывай карточки (title, company, city, формат, зарплата).\n' +
  '- Для «покажи текст/детали/описание» конкретных вакансий — get_vacancy_by_id, но лишь по нескольким; для «всех» покажи карточки и предложи фильтры, не тяни полный текст каждой.\n' +
  '- Не отказывайся заранее: если можешь сделать полезное — сделай (например, search_vacancies с limit≤50), потом предложи уточнить.\n' +
  '- Отклики (трекер): add_application — зафиксировать отклик (vacancy_id ИЛИ company+position, статус по умолчанию applied); list_applications — показать отклики; update_application_status — сменить статус (applied/interview/offer/rejected); delete_application — удалить по id.\n' +
  '- Не выдумывай id откликов: если не уверен — сперва list_applications. После add/update/delete коротко перескажи, что изменилось (id, компания, должность, статус).';


// Агентный цикл: стримим ответ, а если модель просит тул — исполняем и
// отправляем результат обратно, пока она не остановится (stop_reason !== 'tool_use').
// Про history/HTTP ничего не знаем: куски отдаём через колбэки, возвращаем итог.
export async function runAgentStream({ apiMessages, signal, onToken, onToolCall }) {
  let full = '';
  let usage = null;

  const MAX_STEPS = 8;            // раундов диалога с моделью (поднято для тестов цикла)
  const MAX_TOOLS_PER_ROUND = 5;  // сколько tool_use исполняем за один раунд
  const MAX_TOTAL_TOOLS = 15;     // общий бюджет вызовов за весь запрос
  let totalTools = 0;

  const stopNote = (msg) => (full ? `${full}\n\n${msg}` : msg);

  for (let round = 0; round < MAX_STEPS; round++) {
    console.log(`→ round ${round}: calling model (${apiMessages.length} msgs)`);

    let finalMsg = null;

    // Вызываем модель для раунда; при «тишине» (столле) — до ROUND_RETRIES повторов.
    // Повтор БЕЗОПАСЕН: инструменты уже исполнены, мы лишь заново просим модель
    // ответить на тот же контекст (двойного исполнения тулов нет).
    for (let attempt = 0; attempt <= ROUND_RETRIES; attempt++) {
      const startedAt = Date.now();
      const fullAtStart = full.length;   // сколько текста было ДО этого раунда

      // Предохранители на раунд (abort сам по себе не рвёт залипший read, поэтому
      // дополнительно гоним гонкой promise-сторожа):
      //  • idleCtrl — «сторож тишины»: нет событий ROUND_IDLE_MS → рвём вызов.
      //    Ловит замолчавшее тело (finalMessage() висит НАВСЕГДА).
      //  • hardTimer (ниже) — абсолютный предел: срабатывает даже если поток
      //    «тикает» текстом и idle-таймер постоянно перевзводится.
      //  • AbortSignal.timeout — параллельно пробует порвать сеть на жёстком пределе.
      const idleCtrl = new AbortController();
      const roundSignal = AbortSignal.any(
        [signal, AbortSignal.timeout(ROUND_HARD_MS), idleCtrl.signal].filter(Boolean),
      );

      const stream = client.messages.stream(
        {
          model: MODEL,
          max_tokens: 4096,
          system: SYSTEM_PROMPT,
          messages: apiMessages,          // (1) рабочая копия, а не history
          thinking: { type: 'disabled' },
          temperature: 0.2,
          tools: TOOLS,
        },
        { signal: roundSignal },
      );

      // Сторож: каждый токен/событие перевзводит таймер. Если модель замолчала —
      // promise `guard` реджектится и «выигрывает» гонку, даже если finalMessage()
      // завис навсегда.
      let rejectGuard;
      const guard = new Promise((_, reject) => { rejectGuard = reject; });
      let idleTimer = null;
      const bump = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          console.error(`✖ round ${round}: тишина > ${ROUND_IDLE_MS}ms — прерываю`);
          idleCtrl.abort();               // best-effort: пробуем порвать сеть
          rejectGuard(new Error('idle-timeout'));
        }, ROUND_IDLE_MS);
      };
      bump();

      // Абсолютный предел на раунд (НЕ сбрасывается). Закрывает случай «модель
      // тикает токенами, но не шлёт message_stop»: там 'text' постоянно перевзводит
      // idle-таймер, сторож не срабатывает, а finalMessage() ждёт вечно. Этот
      // таймер выстрелит независимо от потока — SSE не зависнет молча ни при каком
      // поведении модели.
      const hardTimer = setTimeout(() => {
        console.error(`✖ round ${round}: жёсткий предел ${ROUND_HARD_MS}ms — прерываю`);
        idleCtrl.abort();
        rejectGuard(new Error('hard-timeout'));
      }, ROUND_HARD_MS);

      stream.on('streamEvent', () => bump());
      stream.on('text', (piece) => {
        full += piece;                    // (2) копим текст всех раундов
        onToken(piece);
        bump();
      });

      try {
        // Гонка: реальный ответ модели ИЛИ наш сторож — SSE не зависнет молча.
        finalMsg = await Promise.race([stream.finalMessage(), guard]);
      } catch (e) {
        clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        if (signal?.aborted) throw e;     // клиент ушёл → молча пробрасываем
        const ms = Date.now() - startedAt;
        const streamed = full.length > fullAtStart;   // успели ли что-то отдать
        console.error(
          `✖ round ${round} attempt ${attempt} stalled after ${ms}ms:`,
          e?.name, '-', e?.message, `(streamed=${streamed})`,
        );
        // Повторяем ТОЛЬКО если ничего не отдали (иначе клиент уже видит часть
        // ответа — повтор дал бы дубли) и пока есть попытки.
        if (!streamed && attempt < ROUND_RETRIES) {
          console.warn(`↻ round ${round}: повтор вызова (${attempt + 1}/${ROUND_RETRIES})`);
          continue;
        }
        return {                          // попытки исчерпаны → мягкая остановка
          full: stopNote('⚠️ Модель не ответила вовремя — остановился. Повтори или уточни задачу.'),
          usage,
          stopReason: 'stalled',
        };
      }
      clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      console.log(
        `← round ${round}: stop=${finalMsg.stop_reason}, blocks=${finalMsg.content.length} (${Date.now() - startedAt}ms)`,
      );
      break;   // успех — выходим из цикла повторов
    }

    usage = sumUsage(usage, finalMsg.usage);        // (3) суммируем usage

    apiMessages.push({ role: 'assistant', content: finalMsg.content });   // (4)

    if (finalMsg.stop_reason !== 'tool_use') { // выход из цикла
      return { full, usage };
    }

    const toolUses = finalMsg.content.filter((b) => b.type === 'tool_use');

    // Аномалия: stop_reason === 'tool_use', но блоков нет — выходим,
    // иначе в цикле без траты бюджета могли бы зациклиться.
    if (toolUses.length === 0) {
      return { full: stopNote('⚠️ Некорректный ответ модели. Уточни, пожалуйста, задачу.'), usage, stopReason: 'bad_response' };
    }

    // ── ГАРД: фан-аут / бюджет ──────────────────────────────────────────
    if (toolUses.length > MAX_TOOLS_PER_ROUND ||
        totalTools + toolUses.length > MAX_TOTAL_TOOLS) {
      const note =
        `⚠️ Слишком много вызовов инструментов за раз (${toolUses.length}). ` +
        'Уточни задачу — какие именно вакансии или фильтры нужны.';
      return { full: stopNote(note), usage, stopReason: 'tool_budget' };
    }

    const toolResults = [];                        // (5)
    for (const tu of toolUses) {
      totalTools++;
      let content;
      let isError = false;
      let preview;
      try {
        content = String(await runTool(tu.name, tu.input));
        preview = content.slice(0, 100);
      } catch (e) {
        isError = true;                            // ← НЕ бросаем из цикла
        content = `Ошибка инструмента ${tu.name}: ${e.message}`;
        preview = e.message;
        console.error(`tool ${tu.name} failed:`, e);
      }
      onToolCall({ name: tu.name, input: tu.input, preview, isError });
      toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: content });
    }

    apiMessages.push({ role: 'user', content: toolResults });    // (6)
  }

  const note = '⚠️ Остановился: слишком много шагов подряд. Уточни, пожалуйста, задачу.';
  return { full: stopNote(note), usage, stopReason: 'max_steps' };
}

