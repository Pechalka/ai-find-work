// ── Реестр реализаций ─────────────────────────────────────────────────────────
// Выбор: AGENT_IMPL в packages/backend/.env → loop | graph | graph-lc.
//
// 01/02 НЕ регистрируются: это исторические этапы на колбэках, они несовместимы
// с контрактом (шапки этих файлов объясняют старый вызов).
import '../llm.js';   // dotenv: .env должен быть прочитан ДО выбора реализации

import * as loop from './03-loop-generator.js';
import * as graph from './04-graph-raw.js';
import * as graphLc from './05-graph-lc.js';

const requested = process.env.AGENT_IMPL;
const KNOWN = ['loop', 'graph', 'graph-lc'];

export const agents = { loop, graph, ['graph-lc']: graphLc };



if (requested && !KNOWN.includes(requested)) {
  console.warn(`AGENT_IMPL="${requested}" неизвестен, беру loop (есть: ${KNOWN.join(', ')})`);
} 

console.log('agent', requested)

export const AGENT_IMPL = agents[requested] ? requested : 'loop';
export const agent = agents[AGENT_IMPL];

// Лимит раундов живёт в контракте; реэкспорт — чтобы server.js не тянул два модуля.
export { MAX_STEPS } from '../agent-contract.js';
