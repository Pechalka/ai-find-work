// ─────────────────────────────────────────────────────────────────────────────
// ЭТАП 3. Тот же цикл, но на async-генераторе (pull-модель). ЖИВАЯ реализация
// по умолчанию (AGENT_IMPL=loop).
//
// Контракт: ../agent-contract.js. Минимальный happy-path — намеренно БЕЗ
// таймеров/ретраев/бюджета тулов (они остались в этапе 02 как справка).
//
// Что изменилось относительно этапа 1:
//   • наружу — генератор, а не колбэки: потребитель сам тянет события
//     (backpressure), а исключение в потребителе не ломает SDK-стрим;
//   • signal уходит В САМ SDK-запрос: abort рвёт сеть, а не просто «перестаём
//     читать» (в этапе 1 request уходил без signal);
//   • шаг/тул/финал — события одного вида, сервер не знает про раунды.
// ─────────────────────────────────────────────────────────────────────────────
import { client, MODEL, MODEL_PARAMS, SYSTEM_PROMPT } from '../llm.js';
import { TOOLS, runTool } from '../tools.js';
import { sumUsage } from '../utils.js';
import { ev, MAX_STEPS, withStopNote } from '../agent-contract.js';

export async function* stream({ messages: incoming }, config = {}) {
  // R2: рабочая копия на время ответа — дописываем по раундам сюда, вход не мутируем.
  const messages = [...incoming];
  const signal = config.signal;
  const limit = config.maxSteps ?? MAX_STEPS;

  let full = '';
  let usage = null;

  for (let round = 0; round < limit; round++) {
    yield ['custom', ev.step('agent')];

    // (1) раунд: просим модель и отдаём текст по мере прихода.
    const s = client.messages.stream(
      {
        model: MODEL,
        ...MODEL_PARAMS,
        system: SYSTEM_PROMPT,
        tools: TOOLS,
        messages,
      },
      { signal },
    );

    for await (const chunk of s) {
      // Нам нужен только текст: input_json_delta (аргументы тула) и thinking
      // клиенту не показываем — плашки тулов появятся ПОСЛЕ исполнения.
      if (chunk.type !== 'content_block_delta') continue;
      const { delta } = chunk;
      if (delta?.type === 'text_delta' && delta.text) {
        full += delta.text;
        yield ['custom', ev.token(delta.text)];
      }
    }
    const resp = await s.finalMessage();       // уже собранное сообщение целиком
    usage = sumUsage(usage, resp.usage);

    // (2) модель не просит инструмент → это финальный ответ.
    if (resp.stop_reason !== 'tool_use') {
      yield ['values', { messages, full, usage }];
      return;
    }

    // (3) ответ модели ЦЕЛИКОМ (текст + блоки tool_use) — в историю раунда:
    // tool_result.tool_use_id должен ссылаться на tool_use.id из этого сообщения.
    messages.push({ role: 'assistant', content: resp.content });

    // (4) исполняем каждый tool_use (ошибка инструмента не роняет цикл).
    const calls = resp.content.filter((b) => b.type === 'tool_use');
    const toolResults = [];
    for (const call of calls) {
      let content;
      let preview;
      let isError = false;
      try {
        content = String(await runTool(call.name, call.input));
        preview = content.slice(0, 100);
      } catch (e) {
        isError = true;
        content = `Ошибка инструмента ${call.name}: ${e.message}`;
        preview = e.message;
      }
      yield ['custom', ev.tool({ name: call.name, input: call.input, preview, isError })];
      toolResults.push({ type: 'tool_result', tool_use_id: call.id, content, is_error: isError });
    }

    // (5) все результаты — одним user-сообщением, и на следующий круг.
    messages.push({ role: 'user', content: toolResults });
  }

  // Раунды кончились — мягкая остановка: клиент должен увидеть предупреждение.
  const note = '⚠️ Остановился: слишком много шагов.';
  full = withStopNote(full, note);
  yield ['custom', ev.stop('max_steps', note)];
  yield ['custom', ev.token(note)];
  yield ['values', { messages, full, usage, stopReason: 'max_steps' }];
}
