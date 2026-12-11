// Тест эмбеддингов через Ollama (аналог питоновского примера на JS).
// Запуск (из корня репо): node packages/backend/experiments/embed-test.mjs
// Требует: ollama serve + ollama pull bge-m3

import { embed } from '../src/utils.js';

// cosine similarity = a·b / (|a|·|b|)
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const texts = [
  'Ищем Go-разработчика в команду платежей',
  'Нужен бэкендер на Golang в финтех',
  'Требуется повар в итальянский ресторан',
];
const query = 'вакансия backend Go';
// const query = 'работа на кухне';

try {
  const vectors = await embed([...texts, query]); // один батч: 3 вакансии + запрос
  console.log('Чисел в одном векторе:', vectors[0].length);
  console.log('Первые 5:', vectors[0].slice(0, 5).map((x) => Number(x.toFixed(3))));

  const q = vectors[vectors.length - 1];          // вектор запроса — последний
  const rows = texts.map((text, i) => ({ text, score: cosine(q, vectors[i]) }));

  console.log(`\nПохожесть (cosine) — по убыванию: ${query}`);
  for (const r of rows.sort((a, b) => b.score - a.score)) {
    console.log(`${r.score.toFixed(3)}  ${r.text}`);
  }
} catch (e) {
  console.error('Ошибка эмбеддинга:', e.message);
  console.error('Проверь: ollama serve запущен? модель загружена (ollama pull bge-m3)?');
  process.exit(1);
}
