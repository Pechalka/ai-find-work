// Режем заметки с собесов на куски и кладём в базу вместе с векторами.
// ПЕРЕД запуском: node packages/backend/scripts/db-init.mjs
// Запуск (из корня): node packages/backend/scripts/notes-index.mjs
// Нужны: контейнер (DATABASE_URL) + Ollama с моделью bge-m3.

import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import pgvector from 'pgvector/pg';
import { embed } from '../src/utils.js';

try {
  process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));
} catch {}

const connectionString =
  process.env.DATABASE_URL ?? 'postgres://postgres:secret@localhost:5434/findwork';

const NOTES_DIR = path.join(import.meta.dirname, '..', 'data', 'notes');

// Режем текст на куски по абзацам, чтобы не рвать мысль посередине.
function splitText(text, maxChars = 500) {
  const paragraphs = text.split('\n\n').map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  for (const p of paragraphs) {
    if (current && current.length + p.length > maxChars) {
      chunks.push(current);
      current = '';
    }
    current = (current + '\n\n' + p).trim();
  }
  if (current) chunks.push(current);
  return chunks;
}

const client = new pg.Client({ connectionString });

try {
  await client.connect();
  await client.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pgvector.registerTypes(client);

  // (1) нарезка: заголовок первой строкой в каждый кусок — чтобы было ясно, о какой компании речь
  const items = []; // { source, content }
  const files = fs.readdirSync(NOTES_DIR).filter((f) => f.endsWith('.md')).sort();
  for (const name of files) {
    const text = fs.readFileSync(path.join(NOTES_DIR, name), 'utf8');
    
    const title = text.split('\n')[0];
    for (const part of splitText(text)) {
      items.push({
        source: name,
        content: part.startsWith(title) ? part : `${title}\n\n${part}`,
      });
    //    console.log('name', name)
    //    console.log('content', part.startsWith(title) ? part : `${title}\n\n${part}`)

    }

    // console.log(' -------- ')
  }

  // (2) эмбеддинги — одним батчем
  const vectors = await embed(items.map((i) => i.content));
  if (vectors[0]?.length !== 1024) {
    throw new Error(
      `Ожидали 1024 измерения, получили ${vectors[0]?.length} (проверь EMBED_MODEL)`,
    );
  }

  // (3) переиндексация целиком: TRUNCATE + INSERT в одной транзакции
  await client.query('BEGIN');
  await client.query('TRUNCATE chunks RESTART IDENTITY');
  for (let i = 0; i < items.length; i++) {
    await client.query(
      'INSERT INTO chunks (source, content, embedding) VALUES ($1, $2, $3)',
      [items[i].source, items[i].content, pgvector.toSql(vectors[i])],
    );
    console.log('--------');
    // console.log(items[i].source + '\n')
    // console.log(vectors[i])
    // console.log('\n');
    console.log(items[i].content);
  }
  await client.query('COMMIT');

  console.log(`Проиндексировано: ${items.length} чанков из ${files.length} файлов`);
} catch (e) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('Ошибка:', e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
