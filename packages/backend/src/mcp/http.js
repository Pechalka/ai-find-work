// http-entry: сколько кода реально нужно, чтобы MCP заговорил по HTTP.
// Четыре строки SDK-ядра (createMcpServer → transport → connect → handleRequest)
// плюс слушатель порта. Ни express, ни сессий, ни /health:
//   • тело транспорт читает и парсит САМ (readRequestBody + JSON.parse, лимит 4 MiB,
//     413 / 400 -32700 внутри webStandardStreamableHttp.js) — express.json() не обязателен;
//   • URL не разбираем: транспорт берёт из запроса то, что ему нужно (любой путь работает);
//   • новый сервер + транспорт на каждый запрос: так требует SDK в stateless-режиме.
// Подключение: { "type": "http", "url": "http://127.0.0.1:5001/mcp" }.
// Запуск: pnpm --filter backend mcp:http [порт]
import http from 'node:http';

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import { createMcpServer } from './core.js';

const port = Number(process.argv[2] ?? process.env.MCP_HTTP_PORT ?? 5001);

// Логи — в stderr: stdout в MCP принадлежит протоколу (на stdio один console.log = битый кадр),
// поэтому привычка «логирую в stderr» делает код переносимым между транспортами.
// [req] печатается на КАЖДЫЙ HTTP-запрос: один Connect в инспекторе — это не одно соединение,
// а initialize + notifications/initialized + GET-стрим + tools/list.
http
  .createServer(async (req, res) => {
    const accept = req.headers.accept?.includes('text/event-stream') ? 'sse' : 'json';
    console.error(`[req] ${req.method} ${req.url} accept=${accept} session=${req.headers['mcp-session-id'] ?? '-'}`);
    const server = createMcpServer();
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.on('close', () => {
      // 'close' = HTTP-ответ завершён (для GET-стрима — только при отключении клиента).
      console.error(`[close] ${req.method} ${req.url}`);
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  })
  .listen(port, '127.0.0.1', () => console.error(`[mcp] find-work: HTTP на http://127.0.0.1:${port}/mcp`));
