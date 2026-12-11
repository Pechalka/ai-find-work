// ─────────────────────────────────────────────────────────────────────────────
// ЭТАП 1. Агентная петля на КОЛБЭКАХ (push-модель). НЕ подключён к серверу.
//
// Как её вызывал старый server.js:
//
//   const result = await runAgentStream({
//     messages: initialMessages,                    // wire-формат Anthropic
//     signal: controller.signal,
//     onToken: (piece) => send({ type: 'token', text: piece }),
//     onToolCall: ({ name, input, preview, isError }) => {
//       const id = nextId++;
//       history.push({ id, role: 'tool', name, input, preview, isError });
//       send({ type: 'tool_call', name, input, preview, isError });
//     },
//   });
//   // → { full, usage } | { full, usage, stopReason: 'max_steps' }
//
// Почему несовместима с новым сервером: сервер больше не передаёт колбэки — он
// читает AsyncIterable<[mode, payload]> из stream() (см. ../agent-contract.js).
//
// Что видно на этом этапе: управление отдано наружу колбэками — исключение в
// onToken ломает SDK-стрим, backpressure нет, signal до SDK не доходил,
// а usage/stopReason возвращаются только в конце (UI не видит стоимость в потоке).
// ─────────────────────────────────────────────────────────────────────────────
import path from 'path';
import dotenv from 'dotenv';
import Anthropic from '@anthropic-ai/sdk';
import { TOOLS, runTool } from '../tools.js';
import { sumUsage } from '../utils.js';

dotenv.config({ path: path.join(import.meta.dirname, '..', '..', '.env') });

// Клиент DeepSeek через Anthropic-совместимый фасад (как в agent-full.js).
export const client = new Anthropic({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: 'https://api.deepseek.com/anthropic',
});

export const MODEL = 'deepseek-flash';

export const SYSTEM_PROMPT = `Ты — карьерный ассистент разработчика. Помогаешь искать работу в IT.
Умеешь: сравнивать вакансию с резюме пользователя, искать вакансии в базе,
писать сопроводительные письма и добавлять отклики в трекер.

Инструменты:
- search_vacancies — поиск по СМЫСЛУ: топ-k похожих («найди про X», «похожие на…»).
- filter_vacancies — по ТОЧНЫМ условиям (зарплата, валюта, формат, слово): возвращает ВСЕ подходящие («сколько», «все удалённые», «от 300к»).
- get_vacancy_by_id — полный текст; зови лишь по 1–3 вакансиям, для «всех» показывай карточки.
- get_resume — текст резюме; бери факты отсюда для сравнения и письма.
- search_notes — заметки о собеседованиях: что спрашивали, компании, фидбек. Источник фактов про интервью.
- Трекер откликов: add_application, list_applications, update_application_status, delete_application.

Правила:
- Про резюме и вакансии отвечай только по данным из инструментов, не выдумывай.
- Когда называешь вакансию из базы, указывай её id в формате #12.
- Добавляй отклик в трекер, только если пользователь прямо попросил.
- Про собеседования отвечай ТОЛЬКО по данным search_notes и указывай источник в виде [имя-файла.md].
  Если поиск ничего релевантного не вернул — скажи, что в заметках этого нет, не выдумывай.
- Не выдумывай id откликов: перед update/delete при сомнении сперва list_applications; после изменений коротко перескажи (id, компания, должность, статус).
- Пиши по-русски, коротко и по делу.`;
const MAX_STEPS = 8;

// Минимальная агентная петля (happy-path) 
export async function runAgentStream({ messages: incoming, onToken, onToolCall }) {
  // R2: рабочая копия на время ответа — дописываем по раундам сюда, вход (incoming) не мутируем.
  const messages = [...incoming];
  let full = '';
  let usage = null;

  for (let round = 0; round < MAX_STEPS; round++) {
    //(1) просим модель; копим текст из потока
    const stream = client.messages.stream({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      temperature: 0.2,
      thinking: { type: 'disabled' },
      tools: TOOLS,
      messages,
    });
    stream.on('text', (piece) => {
      full += piece;
      onToken(piece);
    });
    const resp = await stream.finalMessage();
    usage = sumUsage(usage, resp.usage); 

    // (2) модель не просит тул → финальный ответ, возвращаем
    if (resp.stop_reason !== 'tool_use') { 
      return { full, usage };
    }

    // (3) кладём ответ модели ЦЕЛИКОМ (текст + блоки tool_use)
    // для отсылки в следкющей итерации цыкла 
    // когда один вопрос закончин филтруем tool_use и tool_result
    messages.push({ role: 'assistant', content: resp.content });

    // (4) исполняем каждый tool_use (ошибка инструмента не роняет цикл)
    const toolResults = [];
    const tools = resp.content.filter((b) => b.type === 'tool_use');
    for (const tool of tools) {
      let content;
      let isError = false;
      let preview;
      try {
        content = String(await runTool(tool.name, tool.input));
        preview = content.slice(0, 100);
      } catch (e) {
        isError = true;
        content = `Ошибка инструмента ${tool.name}: ${e.message}`;
        preview = e.message;
      }
      onToolCall({ name: tool.name, input: tool.input, preview, isError });
      toolResults.push({ type: 'tool_result', tool_use_id: tool.id, content, is_error: isError });
    }

    // (5) все результаты — одним user-сообщением, и на следующий круг
    messages.push({ role: 'user', content: toolResults });
  }

  // количестов раундов превышено
  return { full: full + '\n\n⚠️ Остановился: слишком много шагов.', usage, stopReason: 'max_steps' };
}

