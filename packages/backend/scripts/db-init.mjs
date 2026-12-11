// Создаёт расширение pgvector и схему БД (таблицы vacancies, applications).
// Идемпотентно (CREATE ... IF NOT EXISTS) — можно гонять повторно.
// Запуск (из корня): node packages/backend/scripts/db-init.mjs
// Нужен запущенный контейнер (DATABASE_URL в packages/backend/.env).

import path from 'node:path';
import pg from 'pg';
import pgvector from 'pgvector/pg';

try {
  process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));
} catch {}

const connectionString =
  process.env.DATABASE_URL ?? 'postgres://postgres:secret@localhost:5434/findwork';

console.log('connectionString ', connectionString)


const SCHEMA = `
CREATE TABLE IF NOT EXISTS vacancies (
    id           INT PRIMARY KEY,
    url          TEXT,
    title        TEXT NOT NULL,
    company      TEXT NOT NULL,
    city         TEXT NOT NULL,
    format       TEXT NOT NULL,
    salary       TEXT,
    salary_from  INT,
    salary_to    INT,
    currency     TEXT,
    experience   TEXT NOT NULL,
    text         TEXT NOT NULL,
    work_formats TEXT[] NOT NULL DEFAULT '{}',
    embedding    vector(1024)
);

CREATE TABLE IF NOT EXISTS applications (
    id         SERIAL PRIMARY KEY,
    vacancy_id INT,
    company    TEXT NOT NULL,
    position   TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'applied',
    note       TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chunks (
    id        SERIAL PRIMARY KEY,
    source    TEXT NOT NULL,
    content   TEXT NOT NULL,
    embedding vector(1024) NOT NULL,
    tsv       tsvector GENERATED ALWAYS AS (to_tsvector('russian', content)) STORED
);

CREATE TABLE IF NOT EXISTS traces (
    id            SERIAL PRIMARY KEY,
    request_id    TEXT NOT NULL,
    step          INT NOT NULL,
    model         TEXT NOT NULL,
    input_tokens  INT NOT NULL,
    output_tokens INT NOT NULL,
    cost_usd      NUMERIC(10, 6) NOT NULL,
    tool_calls    TEXT NOT NULL,
    duration_ms   INT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE traces ADD COLUMN IF NOT EXISTS cache_read INT NOT NULL DEFAULT 0;
`;

const client = new pg.Client({ connectionString });

try {
  await client.connect();
  await client.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pgvector.registerTypes(client);
  await client.query(SCHEMA);
  console.log('Схема готова: таблицы vacancies, applications, chunks, traces');
} catch (e) {
  console.error('Ошибка:', e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
