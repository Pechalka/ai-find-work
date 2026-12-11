// Минимальный MCP-клиент без SDK: только node:child_process и JSON-RPC.
// Показывает, что «магия» клиента — это NDJSON по stdin/stdout:
//   initialize → notifications/initialized → tools/call → ответ.
// Запуск: node tools/mcp-probe-raw.mjs
import { spawn } from 'node:child_process';
import path from 'node:path';

const SERVER = path.join(import.meta.dirname, '..', 'src', 'mcp', 'stdio.js');

// stdout — канал протокола (pipe), stderr наследуем: баннер и ошибки сервера видно сразу.
const child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'] });

const pending = new Map(); // id запроса -> { resolve, reject, timer }
let buf = '';
let seq = 0;

// Сервер пишет по одному JSON на строку. Режем поток на кадры тем же способом, что и транспорт.
child.stdout.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    console.error('←', line);
    // notification'ы (notifications/message, ...) приходят без id — их просто печатаем
    const waiter = pending.get(msg.id);
    if (!waiter) continue;
    pending.delete(msg.id);
    clearTimeout(waiter.timer);
    msg.error ? waiter.reject(new Error(msg.error.message)) : waiter.resolve(msg.result);
  }
});

// Сервер умер — будить всех, кто ждёт ответ, иначе получим таймаут без причины.
child.on('exit', (code) => {
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(new Error(`сервер завершился (code ${code})`));
  }
  pending.clear();
});


const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

const request = (method, params = {}, timeoutMs = 10_000) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method}: таймаут ${timeoutMs}ms`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    // console.log('>> ', JSON.stringify({ jsonrpc: '2.0', ...({ id, method, params }) }))
    send({ id, method, params });
    console.error('→', JSON.stringify({ id, method }));
  });

const notify = (method, params = {}) => send({ method, params }); // без id = notification

// ── 1. рукопожатие (его в SDK делает connect()) ──────────────────────────────
const init = await request('initialize', {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'probe-raw', version: '0.0.1' },
});
console.log('сервер:', init.serverInfo);
notify('notifications/initialized');

// ── 2. один вызов (в SDK — client.callTool) ──────────────────────────────────
const res = await request('tools/call', { name: 'get_resume', arguments: {} });

if (res.isError) console.log('ошибка:', res.content[0].text);
else console.log(res.content[0].text.slice(0, 300));



// const seen = await request('tools/list');

// console.log( seen);
// console.log(JSON.stringify(seen, null, 2));


child.kill(); // в SDK это делает client.close(): stdin.end() → SIGTERM → SIGKILL
