// Нормализация вакансий для тестового приложения.
//
// Читает сырьё data/vacancies.json (не трогает его) и кладёт рядом
// data/vacancies.enriched.json — те же записи (flatten) + 4 типизированных поля:
//   salary_from, salary_to, currency, work_formats
//
// Детерминированно, без LLM: парсим свободный текст `salary` и составной `format`.
//
// Запуск:
//   node scripts/normalize-vacancies.mjs            # пишет файл целиком
//   node scripts/normalize-vacancies.mjs --limit=3  # dry-run: только превью, файл НЕ пишет

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(HERE, '..', 'data');
const SRC = join(DATA_DIR, 'vacancies.json');
const OUT = join(DATA_DIR, 'vacancies.enriched.json');

// Символ валюты → ISO-код (ISO, а не 'other' — чтобы потом можно было прикрутить FX).
const CURRENCY_BY_SYMBOL = {
  $: 'USD',
  '€': 'EUR',
  '₽': 'RUB',
  '₸': 'KZT',
  '₴': 'UAH',
  '₾': 'GEL',
  '£': 'GBP',
};

/**
 * Разбирает свободный текст зарплаты в типизированные поля.
 * Примеры:
 *   "до 3 500 $ за месяц до вычета налогов" → { from: null, to: 3500, currency: 'USD' }
 *   "270 000 ₽ за месяц до вычета налогов"   → { from: 270000, to: 270000, currency: 'RUB' }
 *   null                                      → { from: null, to: null, currency: null }
 */
function parseSalary(text) {
  if (!text) return { salary_from: null, salary_to: null, currency: null };

  const currency =
    Object.entries(CURRENCY_BY_SYMBOL).find(([symbol]) => text.includes(symbol))?.[1] ?? null;

  // Сумма — число, стоящее прямо перед символом валюты.
  // Якорь на символ валюты нужен, чтобы не поймать «до вычета налогов» и прочие цифры.
  const withCurrency = text.match(/(\d[\d\s\u00a0.,]*)\s*[$€₽₸₴₾£]/);
  const anyNumber = text.match(/(\d[\d\s\u00a0.,]*)/);
  const numRaw = withCurrency?.[1] ?? anyNumber?.[1];
  const amount = numRaw ? Number(numRaw.replace(/[\s\u00a0.,]/g, '')) : null;

  let salary_from = null;
  let salary_to = null;

  if (amount != null && Number.isFinite(amount)) {
    // Границу («от»/«до») смотрим только в слове НЕПОСРЕДСТВЕННО перед числом,
    // иначе «до вычета налогов» ложно трактуется как верхняя граница.
    if (withCurrency) {
      const before = text.slice(0, withCurrency.index).trim().toLowerCase();
      if (/(^|\s)от$/u.test(before)) salary_from = amount;
      else if (/(^|\s)до$/u.test(before)) salary_to = amount;
      else {
        salary_from = amount;
        salary_to = amount;
      }
    } else {
      // Нет символа валюты — считаем фиксированной суммой.
      salary_from = amount;
      salary_to = amount;
    }
  }

  return { salary_from, salary_to, currency };
}

/**
 * Составной `format` → массив флагов.
 * "на месте работодателя, удалённо или гибрид" → ['remote', 'hybrid', 'onsite']
 */
function parseFormats(format) {
  const text = (format || '').toLowerCase();
  const formats = [];
  if (text.includes('удалённо') || text.includes('удаленно')) formats.push('remote');
  if (text.includes('гибрид')) formats.push('hybrid');
  if (text.includes('на месте работодателя') || text.includes('офис')) formats.push('onsite');
  return formats;
}

/** Сырая запись + нормализованные поля (flatten, сырьё сохраняем). */
function enrich(vacancy) {
  return {
    ...vacancy,
    ...parseSalary(vacancy.salary),
    work_formats: parseFormats(vacancy.format),
  };
}

function parseLimitArg() {
  const arg = process.argv.find((a) => a.startsWith('--limit'));
  if (!arg) return Infinity;
  const value = Number(arg.split('=')[1]);
  return Number.isFinite(value) && value > 0 ? value : Infinity;
}

async function main() {
  const raw = JSON.parse(await readFile(SRC, 'utf8'));
  const enriched = raw.map(enrich);

  const limit = parseLimitArg();
  const isDryRun = limit !== Infinity;

  if (isDryRun) {
    console.log(`(dry-run --limit=${limit}: файл НЕ пишется)\n`);
  } else {
    await writeFile(OUT, JSON.stringify(enriched, null, 2) + '\n', 'utf8');
    console.log(`✅ записано ${enriched.length} → data/vacancies.enriched.json\n`);
  }

  const preview = enriched.slice(0, isDryRun ? limit : enriched.length);
  for (const v of preview) {
    console.log(
      `#${v.id}  salary_from=${v.salary_from}  salary_to=${v.salary_to}  ` +
        `currency=${v.currency}  formats=[${v.work_formats.join(',')}]  ` +
        `← "${v.salary ?? '—'}" | "${v.format}"`,
    );
  }
}

main().catch((err) => {
  console.error('❌', err);
  process.exit(1);
});
