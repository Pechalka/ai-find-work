// Минимальный MCP-клиент: поднимает наш stdio-сервер дочерним процессом и дёргает ОДИН тул.
// Это ровно то, что делает Cline под капотом, просто инициатор — скрипт:
//   initialize → notifications/initialized → tools/call → ответ.
// Запуск: node tools/mcp-probe.mjs                       (наш Node-сервер, тул get_resume)
//          node tools/mcp-probe.mjs <путь-к-бинарю> <тул> '<json-аргументы>'
//          node tools/mcp-probe.mjs src/mcp/go-mcp/bin/applications-stats applications_stats '{}'
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const SERVER = process.argv[2] ?? path.join(import.meta.dirname, '..', 'src', 'mcp', 'stdio.js');
const TOOL = process.argv[3] ?? 'get_resume';
const TOOL_ARGS = process.argv[4] ? JSON.parse(process.argv[4]) : {};

// .js запускаем через текущий node, всё остальное (Go-бинарь и т.п.) — как есть.
const isJs = SERVER.endsWith('.js');
const transport = new StdioClientTransport({
  command: isJs ? process.execPath : SERVER,
  args: isJs ? [SERVER] : [],
});
const client = new Client({ name: 'probe', version: '0.0.1' }, { capabilities: {} });

await client.connect(transport); // здесь внутри initialize + notifications/initialized
console.log('сервер:', client.getServerVersion());

// const { tools } = await client.listTools();
// console.log('тулов:', tools.length);
// for (const t of tools) console.log('-', t.name, '|', t.description.slice(0, 45) + '…');
// console.log(JSON.stringify(tools[1], null, 2));


const res = await client.callTool({ name: TOOL, arguments: TOOL_ARGS });
console.log(res.isError ? `ошибка: ${res.content[0].text}` : res.content[0].text.slice(0, 400));
if (res.structuredContent) console.log('structured:', JSON.stringify(res.structuredContent));

await client.close(); // важно: иначе дочерний процесс останется висеть
