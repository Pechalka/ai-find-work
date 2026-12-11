// ── Один источник правды о модели ─────────────────────────────────────────────
// Клиент — Anthropic SDK. Для Claude он родной, для остальных — Anthropic-совместимый
// фасад (DeepSeek cloud) или локальный Ollama (/v1/messages). Реализации берут
// клиента/модель/промпт ТОЛЬКО отсюда — иначе A/B сравнивает промпты, а не реализации.
import path from 'path';
import dotenv from 'dotenv';
import Anthropic from '@anthropic-ai/sdk';

// dotenv обязан выполниться ДО чтения process.env кем угодно: этот модуль
// импортируется первым (agents/index.js), поэтому .env читается на старте.
dotenv.config({ path: path.join(import.meta.dirname, '..', '.env') });

// Провайдер выбирается в .env, а не правкой кода: LLM_PROVIDER=deepseek | ollama.
// Ключи живут только в backend — в client они не уезжают (см. README).
const PROVIDERS = {
  deepseek: {
    apiKey: process.env.DEEPSEEK_API_KEY,
    baseURL: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash',
  },
  ollama: {
    apiKey: 'ollama',   // локальный сервер ключ не проверяет
    baseURL: process.env.OLLAMA_URL ?? 'http://localhost:11434',
    model: 'qwen3:8b',
  },
};

const PROVIDER = process.env.LLM_PROVIDER ?? 'deepseek';
const preset = PROVIDERS[PROVIDER];

if (!preset) {
  throw new Error(`LLM_PROVIDER=${PROVIDER}: ожидаем deepseek или ollama (llm.js)`);
}
if (!preset.apiKey) {
  throw new Error(
    `Нет ключа модели для LLM_PROVIDER=${PROVIDER}: заполни packages/backend/.env (см. .env.example)`,
  );
}

// Ключ и адрес фасада — экспортируем: этап 05 (ChatAnthropic) не имеет своего
// клиента, он собирает модель из ЭТИХ значений. Иначе A/B сравнивал бы два
// разных бэкенда вместо двух реализаций.
export const API_KEY = preset.apiKey;
export const BASE_URL = preset.baseURL;

export const client = new Anthropic({
  apiKey: API_KEY,
  baseURL: BASE_URL,
});

// Модель можно переопределить поверх провайдера: AGENT_MODEL=qwen3:8b / deepseek-v4-pro.
export const MODEL = process.env.AGENT_MODEL ?? preset.model;

// ── Судья (eval) — отдельная роль, отдельная конфигурация ────────────────────
// Модель-судья НЕ обязана совпадать с моделью агента: одна и та же модель
// оценивает свои же ответы (self-preference) и «не видит» своих галлюцинаций.
// Переопределяется в .env, агента это не трогает: JUDGE_MODEL=qwen2.5:7b и т.п.
export const JUDGE_MODEL = process.env.JUDGE_MODEL ?? MODEL;

// Судья может жить на другом эндпоинте — но только Anthropic-совместимом
// (прокси/LiteLLM): extractStructured зовёт messages.create + tool_choice.
// По умолчанию — тот же фасад, что у агента.
export const JUDGE_BASE_URL = process.env.JUDGE_BASE_URL ?? BASE_URL;
export const JUDGE_API_KEY = process.env.JUDGE_API_KEY ?? API_KEY;

// Отдельный клиент, а не общий: смена судьи не должна влиять на прод-путь агента.
export const judgeClient = new Anthropic({
  apiKey: JUDGE_API_KEY,
  baseURL: JUDGE_BASE_URL,
});

// Параметры раунда — одинаковые у всех реализаций. thinking выключен:
// DeepSeek по умолчанию «думает», а нам нужен предсказуемый стрим текста.
export const MODEL_PARAMS = {
  max_tokens: 4096,
  temperature: 0.2,
  thinking: { type: 'disabled' },
};

export const FAST_MODEL = process.env.FAST_MODEL  ?? MODEL;   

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
