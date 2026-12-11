// Печать схемы живого графа агента (05) в mermaid.
// Запуск (из packages/backend): node tools/draw-graph.mjs
import { drawGraph } from '../src/agents/05-graph-lc.js';
console.log(await drawGraph());