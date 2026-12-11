// stdio-entry: MCP для локальных хостов (Cline / VS Code / Claude Code).
// Транспорт — stdin/stdout, портов нет: сервер запускает сам хост дочерним процессом.
// Ядро (тулы, whitelist, хендлеры) — core.js; HTTP-вход — http.js.
// Мутирующие тулы (add/update/delete_application) наружу не выставляем: у внешнего агента
// нет нашего confirm-узла и человека в цикле.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createMcpServer, EXPOSED } from './core.js';

// stdout — канал протокола: любой console.log ломает JSON-RPC, поэтому всё в stderr.
console.log = (...a) => console.error(...a);

const server = createMcpServer();
await server.connect(new StdioServerTransport());

console.error(
  `[mcp] find-work: ${Object.keys(EXPOSED).length} tools on stdio — ${Object.keys(EXPOSED).join(', ')}`,
);
