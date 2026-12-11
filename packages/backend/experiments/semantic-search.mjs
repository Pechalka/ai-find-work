// Семантический поиск по вакансиям (in-memory, без Postgres).
// Запуск из корня: node packages/backend/experiments/semantic-search.mjs "работают с AI" 5
// Требует запущенной Ollama + модели bge-m3.

import { embed } from '../src/utils.js';
import { listVacancies } from '../src/storage.js';

const cosine = (a, b) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
};

// что именно превращаем в вектор для вакансии (чем больше сигнала — тем лучше матч)
const docText = (v) =>
  [v.title, v.company, v.city, v.experience, v.text].filter(Boolean).join('\n');

const query = process.argv[2] ?? 'работают с AI';
const limit = 5;// Number(process.argv[3] ?? 5);

try {
  // (1) ИНДЕКСАЦИЯ — обычно один раз: векторы всех вакансий
  const vacancies = listVacancies();
  const docVectors = await embed(vacancies.map(docText)); // number[][] — по вектору на вакансию
  console.log(
    `Проиндексировано: ${docVectors.length} вакансий, размерность ${docVectors[0].length}`,
  );

  // (2) РАНТАЙМ — эмбеддим ЗАПРОС тем же способом, что и документы
  const [qVec] = await embed([query]);

  // (3) сравниваем вектор запроса со всеми — сортировка по убыванию, top-k
  const top = vacancies
    .map((v, i) => ({ v, score: cosine(qVec, docVectors[i]) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  console.log(`\nЗапрос: «${query}» — top ${limit}:`);
  for (const { v, score } of top) {
    console.log(`${score.toFixed(3)}  #${v.id}  ${v.title} — ${v.company}`);
  }
} catch (e) {
  console.error('Ошибка:', e.message);
  console.error('Проверь: ollama serve запущен? модель bge-m3 загружена?');
  process.exit(1);
}
