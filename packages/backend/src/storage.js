import pgvector from 'pgvector/pg';
import { embed } from './utils.js';

import resumeJson from '../data/resume.json' with { type: 'json' };

import { query } from './db.js';

export const APP_STATUSES = ['applied', 'interview', 'offer', 'rejected'];


// Семантический поиск: ближайшие по смыслу вакансии + similarity (0..1).
export async function semanticSearch(q, { limit = 5, format } = {}) {
  const [qVec] = await embed([q]);

  const params = [pgvector.toSql(qVec)];
  let whereSql = '';
  if (format) {
    params.push(format);
    whereSql = `WHERE $${params.length} = ANY(work_formats)`; // pre-filter
  }
  params.push(limit);

  const sql =
    `SELECT id, title, company, city, work_formats, currency,
            salary_from, salary_to,
            1 - (embedding <=> $1::vector) AS similarity
       FROM vacancies
       ${whereSql}
      ORDER BY embedding <=> $1::vector
      LIMIT $${params.length}`;
  const { rows } = await query(sql, params);

  return rows.map((r) => ({ ...r, similarity: Math.round(r.similarity * 100) / 100 }));
}


export async function listVacancies() {
  const { rows } = await query(
    `SELECT id, url, title, company, city, format, salary,
            salary_from, salary_to, currency, experience, text, work_formats
       FROM vacancies
      ORDER BY id`,
  );

  return rows;
}

export async function getVacancyById(filter) {
  const { id } = filter;
  const { rows } = await query(
    `SELECT id, url, title, company, city, format, salary,
            salary_from, salary_to, currency, experience, text, work_formats
       FROM vacancies
       WHERE id = $1
      ORDER BY id`,
      [id]
  );

  return rows[0];
}

export function getResume() {
  return resumeJson;
}

export function getResumeText() {
  return resumeJson.text;
}

export async function filterVacancies({
  keyword,
  format,
  currency,
  minSalary,
  maxSalary,
  limit = 10,
} = {}) {
  const where = [];
  const params = [];

  if (keyword) {
    params.push(`%${keyword}%`);
    where.push(
      `(title ILIKE $${params.length} OR company ILIKE $${params.length} OR text ILIKE $${params.length})`,
    );
  }
  if (format) {
    params.push(format);
    where.push(`$${params.length} = ANY(work_formats)`);
  }
  if (currency) {
    params.push(currency);
    where.push(`currency = $${params.length}`);
  }
  if (minSalary != null) {
    params.push(minSalary);
    where.push(`COALESCE(salary_to, salary_from) >= $${params.length}`);
  }
  if (maxSalary != null) {
    params.push(maxSalary);
    where.push(`COALESCE(salary_from, salary_to) <= $${params.length}`);
  }

  params.push(limit);
  const sql =
    `SELECT id, title, company, city, work_formats, currency, salary_from, salary_to
       FROM vacancies
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY id
      LIMIT $${params.length}`;

  const { rows } = await query(sql, params);
  return rows;
}


export async function addApplication(company, position, vacancyId) {
  if (vacancyId != null) {
    // дозаполняем из вакансии, если не передали
    const v = await getVacancyById({ id: vacancyId });
    company ??= v?.company;
    position ??= v?.title;
  }
  if (!company || !position) {
    throw new Error('need company+position or valid vacancy_id');
  }
  const { rows } = await query(
      `INSERT INTO applications (vacancy_id, company, position)
       VALUES ($1, $2, $3)
       RETURNING id, vacancy_id, company, position, status, note, created_at, updated_at`,
      [vacancyId ?? null, company, position],
    );

  return rows[0];
}

export async function updateApplicationStatus(id, status) {
  if (!APP_STATUSES.includes(status)) {
    throw new Error(`invalid status: ${status}`);
  }
  const { rows } = await query(
    `UPDATE applications
        SET status = $2, updated_at = now()
      WHERE id = $1
      RETURNING id, vacancy_id, company, position, status, note, created_at, updated_at`,
    [id, status],
  );
  if (!rows[0]) throw new Error('application not found');
  return rows[0];
}

export async function deleteApplication(id) {
  const { rows } = await query(
    `DELETE FROM applications WHERE id = $1 RETURNING id`,
    [id],
  );
  if (!rows[0]) throw new Error('application not found');
  return { deleted: true, id: rows[0].id };
}

export async function listApplications() {
  const { rows } = await query(
    `SELECT id, vacancy_id, company, position, status, note, created_at, updated_at
       FROM applications
      ORDER BY id`,
  );
  return rows;
}


// Гибридный поиск по заметкам: по смыслу (векторы) + по словам (полнотекстовый поиск).
// Два списка склеиваем через RRF: чем выше кусок в любом из них, тем больше очков.
export async function searchNotes(q, { limit = 4 } = {}) {
  const [qVec] = await embed([q]);

  const byMeaning = await query(
    'SELECT id FROM chunks ORDER BY embedding <=> $1::vector LIMIT 10',
    [pgvector.toSql(qVec)],
  );

  // const byWords = await query(
  //   `SELECT id FROM chunks
  //     WHERE tsv @@ websearch_to_tsquery('russian', $1)
  //     ORDER BY ts_rank(tsv, websearch_to_tsquery('russian', $1)) DESC
  //     LIMIT 10`,
  //   [q],
  // );

  const byWords = await query(
    `SELECT id FROM chunks
      WHERE tsv @@ replace(plainto_tsquery('russian', $1)::text, '&', '|')::tsquery
      ORDER BY (tsv @@ websearch_to_tsquery('russian', $1)) DESC,
               ts_rank(tsv, replace(plainto_tsquery('russian', $1)::text, '&', '|')::tsquery) DESC
      LIMIT 10`,
    [q],
  );

  // RRF: score = Σ 1/(k + place), k = 60 — стандартная константа
  const scores = new Map();
  for (const { rows } of [byMeaning, byWords]) {
    rows.forEach((row, place) => {
      scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (60 + place));
    });
  }
  if (scores.size === 0) return [];

  const best = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id);

  const { rows } = await query(
    'SELECT id, source, content FROM chunks WHERE id = ANY($1::int[])',
    [best],
  );
  rows.sort((a, b) => best.indexOf(a.id) - best.indexOf(b.id));

  return rows.map((r) => ({
    source: r.source,
    content: r.content,
    score: Math.round(scores.get(r.id) * 1000) / 1000,
  }));
}
