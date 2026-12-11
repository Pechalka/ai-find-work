// Ядро MCP-сервера: whitelist тулов + регистрация хендлеров.
// Про транспорт НЕ знает ничего — транспорты подключаются в entrypoints:
//   stdio.js — локальный хост (дефолт): пайпы, процесса-демона нет
//   http.js  — Streamable HTTP: порт, много клиентов
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import {
  semanticSearch,
  filterVacancies,
  getVacancyById,
  getResumeText,
  listApplications,
  searchNotes,
} from '../storage.js';
import {
  TOOLS,
  GET_RESUME_ARGS,
  SEARCH_VACANCIES_ARGS,
  FILTER_VACANCIES_ARGS,
  GET_VACANCY_BY_ID_ARGS,
  LIST_APPLICATIONS_ARGS,
  SEARCH_NOTES_ARGS,
} from '../tools.js';

// Whitelist наружу: имя → zod-схема аргументов + ЯВНЫЙ вызов доменной функции.
// runTool() здесь не используется сознательно: он адаптер под tool_use (dispatch по строке
// + контракт «строка вернулась модели»), а MCP — другой транспорт с другой формой ответа.
// Схема и description берутся из tools.js — один источник правды с чатом.
export const EXPOSED = {
  get_resume: {
    args: GET_RESUME_ARGS,
    call: () => getResumeText(), // plain text, не JSON
  },
  search_vacancies: {
    args: SEARCH_VACANCIES_ARGS,
    call: ({ query, limit, format }) => semanticSearch(query, { limit, format }),
  },
  filter_vacancies: {
    args: FILTER_VACANCIES_ARGS,
    call: (filter) => filterVacancies(filter),
  },
  get_vacancy_by_id: {
    args: GET_VACANCY_BY_ID_ARGS,
    call: ({ id }) => getVacancyById({ id }), // undefined, если такой вакансии нет
  },
  list_applications: {
    args: LIST_APPLICATIONS_ARGS,
    call: () => listApplications(),
  },
  search_notes: {
    args: SEARCH_NOTES_ARGS,
    call: ({ query, limit }) => searchNotes(query, { limit }),
  },
};

const text = (t) => ({ content: [{ type: 'text', text: t }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });

// instructions — часть handshake: сервер отдаёт эту строку в ответе на initialize,
// хост может подмешать её в системный промпт агента. Коротко: что это и чего тут нет.
const INSTRUCTIONS = [
  'find-work: личная база вакансий, откликов и заметок.',
  'Тулы только читают. Семантический поиск — search_vacancies(query),',
  'точные фильтры — filter_vacancies. Отклики создаются и меняются в самом приложении.',
].join(' ');

// notifications/message — протокольный канал «сервер → хост» (capability logging).
// На stdio уходит сразу в stdout кадром; на нашем stateless HTTP SDK его дропает:
// одиночная нотификация ищет standalone-стрим в СВОЁМ транспорте (webStandardStreamableHttp:846),
// а GET-стрим живёт в соседнем, созданном на другой запрос.
const log = (server, level, data) =>
  server.server.sendLoggingMessage({ level, data, logger: 'find-work' }).catch(() => {});

// Фабрика, а не singleton: McpServer нельзя подключить к двум транспортам (`connect()`
// перезаписывает транспорт). stdio — один сервер на процесс; HTTP — свой сервер на сессию
// (а в stateless-режиме — хоть на каждый запрос).
export function createMcpServer() {
  // capabilities.logging — право слать notifications/message (хост/инспектор покажет их у себя).
  const server = new McpServer(
    { name: 'find-work', version: '0.0.1' },
    { capabilities: { logging: {} }, instructions: INSTRUCTIONS },
  );

  for (const [name, { args, call }] of Object.entries(EXPOSED)) {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) throw new Error(`EXPOSED: тула ${name} нет в tools.js`);

    server.registerTool(
      name,
      { description: tool.description, inputSchema: args },
      async (input) => {
        const t0 = Date.now();
        try {
          const out = await call(input);
          // getVacancyById отдаёт undefined на несуществующий id: в content он превратился бы
          // в "undefined"/null. Для хоста это сигнал «не тот id», а не валидный пустой ответ.
          if (out === undefined) {
            await log(server, 'warning', `${name}: ничего не найдено`);
            return fail(`${name}: ничего не найдено`);
          }
          await log(server, 'info', `${name} ok ${Date.now() - t0}ms`);
          return text(typeof out === 'string' ? out : JSON.stringify(out));
        } catch (err) {
          const msg = String(err?.message ?? err);
          await log(server, 'error', `${name} fail: ${msg}`);
          // Ошибку возвращаем модели результатом тула: исключение убило бы процесс.
          return fail(msg);
        }
      },
    );
  }

  return server;
}
