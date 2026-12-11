import { z } from 'zod';
import {
  getResumeText, getVacancyById, filterVacancies, semanticSearch,
  addApplication, updateApplicationStatus, deleteApplication, listApplications,
  APP_STATUSES,
  searchNotes
} from './storage.js';

// ── Схема ответа (единый источник правды) ────────────────────────────────────
// Из этой zod-схемы мы и генерим JSON Schema для инструмента, и валидируем ответ.
// Поля совпадают с тем, что рисует AnalysisPanel на клиенте.
export const AnalysisSchema = z.object({
  salary_from: z.number().nullable(),
  salary_to: z.number().nullable(), ////.nullable(),
  currency: z.string().nullable(),
  skills: z.array(z.string()),
  match: z.object({
    score: z.number().int().min(0).max(100),
    strengths: z.array(z.string()),
    gap: z.array(z.string()),
    questions: z.array(z.string()).length(3)
      .describe('Три вопроса, которые кандидату стоит задать работодателю на собеседовании по этой вакансии'),
  }),
  seniority: z.enum(['junior', 'middle', 'senior'])
    // .describe('Уровень позиции по требуемому опыту и обязанностям'),

});

// zod -> JSON Schema для input_schema инструмента. Убираем "$schema":
// Anthropic/DeepSeek ждут сам объект схемы, а не обёртку с метаданными.
export function toInputSchema(schema) {
  const json = z.toJSONSchema(schema);
  delete json.$schema;
  return json;
}

// ── 1) Исполняемые тулы — модель решает звать их сама (agent loop) ───────────
// Аргументы get_resume: их нет — функция ничего не принимает.
export const GET_RESUME_ARGS = z.object({});

const GET_RESUME_TOOL = {
  name: 'get_resume',
  description:
    'Вернуть полный текст резюме пользователя (опыт, навыки, образование). ' +
    'Вызывай, когда нужно сравнить вакансию с опытом пользователя, ' +
    'написать сопроводительное письмо, или когда пользователь спрашивает ' +
    'о своём опыте, навыках или образовании.',
  input_schema: toInputSchema(GET_RESUME_ARGS),
};

// Аргументы search_vacancies как zod — единственный источник правды:
// из них строим и input_schema для модели (agent loop), и inputSchema для MCP-хоста.
export const SEARCH_VACANCIES_ARGS = z.object({
  query: z.string()
    .describe('Что ищем, своими словами'),
  format: z.enum(['remote', 'hybrid', 'onsite']).optional()
    .describe('Необязательно: сузить формат работы. Пример: «фронтенд на удалёнке» → format="remote"'),
  limit: z.coerce.number().int().min(1).max(50).optional()
    .describe('Сколько вернуть (по умолчанию 5)'),
});

export const SEMANTIC_SEARCH_TOOL = {
  name: 'search_vacancies',
  description:
    'Найти вакансии по СМЫСЛУ (семантический поиск): «бэкенд с нейросетями», «Go в финтехе». ' +
    'Возвращает самые похожие с similarity (0..1). Для точных условий ' +
    '(зарплата/валюта/формат/слово) используй filter_vacancies.',
  input_schema: toInputSchema(SEARCH_VACANCIES_ARGS),
};

// Аргументы search_notes: смысловой запрос + сколько кусков вернуть.
export const SEARCH_NOTES_ARGS = z.object({
  query: z.string()
    .describe('Что ищем, своими словами'),
  limit: z.coerce.number().int().min(1).max(10).optional()
    .describe('Сколько кусков вернуть (по умолчанию 4)'),
});

const SEARCH_NOTES_TOOL = {
  name: 'search_notes',
  description:
    'Найти в личных заметках пользователя о собеседованиях (что спрашивали, компании, фидбек). ' +
    'Зови на вопросы «что спрашивали в компании X», «какие вопросы были про Go/LLM», ' +
    '«что было на собесе в …». Возвращает куски заметок с source (файл) и score.',
  input_schema: toInputSchema(SEARCH_NOTES_ARGS),
};

// Аргументы filter_vacancies: все опциональны и комбинируются через AND.
export const FILTER_VACANCIES_ARGS = z.object({
  keyword: z.string().optional()
    .describe('Поиск по title/company/text, регистронезависимо'),
  format: z.enum(['remote', 'hybrid', 'onsite']).optional()
    .describe('Формат работы'),
  currency: z.enum(['RUB', 'USD', 'EUR', 'KZT', 'BYN', 'UAH', 'GEL']).optional()
    .describe('Валюта. ОБЯЗАТЕЛЬНА, если задан minSalary/maxSalary (сравнение только в одной валюте, без FX)'),
  minSalary: z.coerce.number().optional()
    .describe('Нижняя граница (в currency): salary_to >= minSalary'),
  maxSalary: z.coerce.number().optional()
    .describe('Верхняя граница (в currency): salary_from <= maxSalary'),
  limit: z.coerce.number().int().min(1).max(50).optional()
    .describe('Сколько вернуть (по умолчанию 10)'),
});

const FILTER_VACANCIES_TOOL = {
  name: 'filter_vacancies',
  description:
    'Найти вакансии в базе по фильтрам. Все фильтры опциональны и комбинируются (AND). ' +
    'Возвращает КРАТКИЕ карточки (id, title, company, city, форматы, валюта, зарплата), ' +
    'без полного текста. Для полного описания потом зови get_vacancy_by_id. ' +
    'Примеры: «удалённые с зарплатой от 300к в рублях», «вакансии по ключу react».',
  input_schema: toInputSchema(FILTER_VACANCIES_ARGS),
};

// Аргументы get_vacancy_by_id: только id.
export const GET_VACANCY_BY_ID_ARGS = z.object({
  id: z.coerce.number()
    .describe('Идентификатор вакансии'),
});

const GET_VACANCY_BY_ID_TOOL = {
  name: 'get_vacancy_by_id',
  description: 'Вернуть ПОЛНУЮ вакансию (весь текст описания, experience и т.д.) по id. Зови после search_vacancies, чтобы прочитать детали.',
  input_schema: toInputSchema(GET_VACANCY_BY_ID_ARGS),
};



// ── 2) Тул-формат — НЕ исполняется, только форсит JSON по схеме (analyze) ────
// Форс через tool_choice заставит модель ВСЕГДА возвращать вызов с полями
// строго по этой схеме.
const ANALYSIS_TOOL = {
  name: 'emit_vacancy_analysis',
  description:
    'Верни структурированный разбор вакансии относительно резюме кандидата.',
  input_schema: toInputSchema(AnalysisSchema),
};


export async function runTool(name, input = {}) {
  const handler = handlers[name];
  if (!handler) throw new Error(`unknown tool: ${name}`);
  const result = await handler(input);
  return typeof result === 'string' ? result : JSON.stringify(result); 
}

// ── Хелпер: tool calling + валидация + ретрай с обратной связью ──────────────
// Снаружи это «одна строка»: дал схему и промпт — получил валидный объект.
// Внутри: форсим вызов инструмента, проверяем zod-ом, а если модель прислала
// не те поля — возвращаем ей её же вызов + список ошибок (is_error) и повторяем.
export async function extractStructured({
  client,
  model,
  schema,
  tool,
  system,
  prompt,
  attempts = 3,
  maxTokens = 1500,
}) {
  const messages = [{ role: 'user', content: prompt }];
  let totalUsage = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const message = await client.messages.create({
      model,
      max_tokens: maxTokens,
      temperature: 0,
      thinking: { type: 'disabled' },
      system,
      tools: [tool],
      tool_choice: { type: 'tool', name: tool.name },
      messages,
    });

    totalUsage = addUsage(totalUsage, message.usage);

    // Обрезка по лимиту токенов — это не «кривая форма», JSON мог оборваться.
    if (message.stop_reason === 'max_tokens') {
      throw new Error('extractStructured: output truncated (max_tokens)');
    }

    const toolUse = message.content.find((b) => b.type === 'tool_use');

    // При форс-tool_choice почти не бывает; на всякий случай пинаем и повторяем.
    if (!toolUse) {
      messages.push({ role: 'assistant', content: message.content });
      messages.push({
        role: 'user',
        content: `Вызови инструмент ${tool.name} с обязательными полями по схеме.`,
      });
      continue;
    }

    const parsed = schema.safeParse(toolUse.input);
    if (parsed.success) {
      return { data: parsed.data, usage: totalUsage, attempts: attempt };
    }

    // Невалидно → кормим модели её вызов + ошибки и продолжаем диалог.
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join('.') || '(root)'}: ${i.message}`,
    );
    console.warn(`[extract] попытка ${attempt} невалидна →`, problems);

    messages.push({ role: 'assistant', content: message.content });
    messages.push({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUse.id,
          is_error: true,
          content: `Ошибки схемы: ${problems.join('; ')}. Вызови инструмент снова с корректными полями.`,
        },
      ],
    });
  }

  throw new Error(
    'extractStructured: не удалось получить валидный ответ за отведённые попытки',
  );
}

// Суммируем usage по всем попыткам, чтобы стоимость считалась честно.
function addUsage(a, b) {
  return {
    input_tokens: (a?.input_tokens ?? 0) + (b?.input_tokens ?? 0),
    output_tokens: (a?.output_tokens ?? 0) + (b?.output_tokens ?? 0),
    cache_read_input_tokens:
      (a?.cache_read_input_tokens ?? 0) + (b?.cache_read_input_tokens ?? 0),
    cache_creation_input_tokens:
      (a?.cache_creation_input_tokens ?? 0) +
      (b?.cache_creation_input_tokens ?? 0),
  };
}

const ADD_APPLICATION_TOOL = {
  name: 'add_application',
  description:
    'Зафиксировать отклик (application) на вакансию. Укажи ЛИБО vacancy_id ' +
    '(тогда company/position подтянутся из вакансии), ЛИБО company+position вручную. ' +
    'Статус по умолчанию "applied". Возвращает созданный отклик с id.',
  input_schema: {
    type: 'object',
    properties: {
      vacancy_id: { type: 'integer', description: 'id вакансии (тогда company/position можно не указывать)' },
      company:    { type: 'string', description: 'Компания, если не передаёшь vacancy_id' },
      position:   { type: 'string', description: 'Должность, если не передаёшь vacancy_id' },
    },
    additionalProperties: false,
  },
};

const UPDATE_APPLICATION_STATUS_TOOL = {
  name: 'update_application_status',
  description:
    'Сменить статус отклика по его id. Допустимые статусы: applied | interview | offer | rejected.',
  input_schema: {
    type: 'object',
    properties: {
      id:     { type: 'integer', description: 'id отклика' },
      status: { type: 'string', enum: APP_STATUSES, description: 'Новый статус отклика' },
    },
    required: ['id', 'status'],
    additionalProperties: false,
  },
};

const DELETE_APPLICATION_TOOL = {
  name: 'delete_application',
  description: 'Удалить отклик по его id.',
  input_schema: {
    type: 'object',
    properties: { id: { type: 'integer', description: 'id отклика' } },
    required: ['id'],
    additionalProperties: false,
  },
};

// Аргументы list_applications: их нет.
export const LIST_APPLICATIONS_ARGS = z.object({});

const LIST_APPLICATIONS_TOOL = {
  name: 'list_applications',
  description:
    'Вернуть все отклики пользователя (id, vacancy_id, company, position, status, даты). ' +
    'Зови, когда нужно показать отклики или узнать их id перед update/delete.',
  input_schema: toInputSchema(LIST_APPLICATIONS_ARGS),
};

// Массив для forced structured output (analyze). Не путать с TOOLS.
export const OUTPUT_TOOLS = [ANALYSIS_TOOL];

// ── Исполнение тулов ─────────────────────────────────────────────────────────
// Обработчики есть ТОЛЬКО у исполняемых тулов (TOOLS). У emit_vacancy_analysis
// обработчика нет: его «результат» — это сам input, который мы валидируем.
const handlers = {
  get_resume: () => getResumeText(),
  filter_vacancies: (filter) => filterVacancies(filter),
  search_vacancies: ({ query, limit, format }) =>
  semanticSearch(query, { limit: limit ?? 5, format }),
  get_vacancy_by_id: (filter) => getVacancyById(filter),

  add_application: ({ company, position, vacancy_id }) =>
    addApplication(company, position, vacancy_id != null ? Number(vacancy_id) : undefined),
  update_application_status: ({ id, status }) =>
    updateApplicationStatus(Number(id), status),
  delete_application: ({ id }) => deleteApplication(Number(id)),
  list_applications: () => listApplications(),
   search_notes: ({ query, limit }) => searchNotes(query, { limit: limit ?? 4 }),
};


// Массив тулов, который отдаём агенту в chat-стрим.
export const TOOLS = [
  GET_RESUME_TOOL,
  SEMANTIC_SEARCH_TOOL,
  FILTER_VACANCIES_TOOL,
  GET_VACANCY_BY_ID_TOOL,
  ADD_APPLICATION_TOOL,
  UPDATE_APPLICATION_STATUS_TOOL,
  DELETE_APPLICATION_TOOL,
  LIST_APPLICATIONS_TOOL,
  SEARCH_NOTES_TOOL
];

