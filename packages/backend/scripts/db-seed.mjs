// Засевает демо-данные: vacancies (из data/vacancies.enriched.json) и applications.
// ПЕРЕД запуском: node packages/backend/scripts/db-init.mjs (создаёт таблицы).
// Запуск (из корня): node packages/backend/scripts/db-seed.mjs
// Нужны: контейнер (DATABASE_URL) + Ollama с моделью bge-m3 (эмбеддинги вакансий).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import pgvector from 'pgvector/pg';
import { embed } from '../src/utils.js';

try {
  process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));
} catch {}

const connectionString =
  process.env.DATABASE_URL ?? 'postgres://postgres:secret@localhost:5434/findwork';

const DATA_DIR = path.join(import.meta.dirname, '..', 'data');
const VACANCIES_FILE = path.join(DATA_DIR, 'vacancies.enriched.json');
const APPLICATIONS_FILE = path.join(DATA_DIR, 'applications.json');

async function readJson(file, hint) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    console.error(`Нет файла ${path.relative(process.cwd(), file)}. ${hint}`);
    process.exit(1);
  }
}

const docText = (v) => [v.title, v.text].filter(Boolean).join('\n');

// vacancies.enriched.json — производный файл: сырьё data/vacancies.json плюс
// типизированные salary_from/salary_to/currency/work_formats. В git его нет.
const vacancies = await readJson(
  VACANCIES_FILE,
  'Собери его из data/vacancies.json: pnpm --filter backend normalize',
);
const applications = await readJson(APPLICATIONS_FILE, 'Файл с откликами обязателен.');

const client = new pg.Client({ connectionString });

try {
  await client.connect();
  await client.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pgvector.registerTypes(client);

  // источник — JSON-файл (а НЕ listVacancies, т.к. тот читает из БД)
  const vectors = await embed(vacancies.map(docText));

  if (vectors[0]?.length !== 1024) {
    throw new Error(
      `Ожидали 1024 измерения, получили ${vectors[0]?.length} (проверь EMBED_MODEL)`,
    );
  }

  await client.query('TRUNCATE vacancies');
  await client.query('BEGIN');
  for (let i = 0; i < vacancies.length; i++) {
    const v = vacancies[i];
    await client.query(
      `INSERT INTO vacancies
         (id, url, title, company, city, format, salary, salary_from, salary_to,
          currency, experience, text, work_formats, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        v.id,
        v.url ?? null,
        v.title,
        v.company,
        v.city,
        v.format,
        v.salary ?? null,
        v.salary_from ?? null,
        v.salary_to ?? null,
        v.currency ?? null,
        v.experience,
        v.text,
        v.work_formats ?? [],
        pgvector.toSql(vectors[i]),
      ],
    );
  }
  await client.query('COMMIT');

  console.log(
    `Загружено вакансий: ${vacancies.length} (embedding: ${vectors[0].length}-мерный)`,
  );

  // Отклики: id фиксированные (на них ссылаются заметки), поэтому TRUNCATE
  // с RESTART IDENTITY и явный id в INSERT, затем двигаем sequence вперёд —
  // иначе следующий add_application получит конфликт по первичному ключу.
  await client.query('TRUNCATE applications RESTART IDENTITY');
  await client.query('BEGIN');
  for (const a of applications) {
    await client.query(
      `INSERT INTO applications
         (id, vacancy_id, company, position, status, note, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        a.id,
        a.vacancy_id ?? null,
        a.company,
        a.position,
        a.status,
        a.note ?? '',
        a.created_at ?? new Date(),
        a.updated_at ?? a.created_at ?? new Date(),
      ],
    );
  }
  await client.query(
    `SELECT setval(
       pg_get_serial_sequence('applications', 'id'),
       GREATEST((SELECT COALESCE(MAX(id), 0) FROM applications), 1)
     )`,
  );
  await client.query('COMMIT');

  console.log(
    `Загружено откликов: ${applications.length} (статусы: ` +
      `${[...new Set(applications.map((a) => a.status))].join(', ')})`,
  );

  console.log('Таблица chunks очищена — переиндексируй заметки: pnpm --filter backend notes:index');
  await client.query('TRUNCATE chunks');
} catch (e) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('Ошибка:', e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}

