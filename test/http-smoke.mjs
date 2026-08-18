// HTTP 模式自测：启动服务 → 鉴权 → initialize → tools/list → 建删目录 → 关闭会话
// 用法: SYNOLOGY_HOST=... SYNOLOGY_USER=... SYNOLOGY_PASSWORD=... node test/http-smoke.mjs
import { spawn } from 'node:child_process';

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-token-123';
let passed = 0;
const ok = (n, d = '') => { passed++; console.log(`  ✔ ${n}${d ? ' — ' + d : ''}`); };
const fail = (n, d) => { console.log(`  ✘ ${n} — ${d}`); process.exit(1); };

function parseSse(text) {
  // Streamable HTTP 可能返回 SSE，提取最后一个 data: JSON
  const lines = text.split('\n').filter((l) => l.startsWith('data:'));
  return JSON.parse(lines.length ? lines[lines.length - 1].slice(5) : text);
}

async function rpc(method, params, { sessionId, headers = {}, id = 1 } = {}) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${TOKEN}`,
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  return { status: res.status, sid: res.headers.get('mcp-session-id'), body: text ? parseSse(text) : null };
}

const nasHeaders = {
  'X-NAS-Host': process.env.SYNOLOGY_HOST,
  'X-NAS-User': process.env.SYNOLOGY_USER,
  'X-NAS-Password': process.env.SYNOLOGY_PASSWORD,
};

// 启动服务
const server = spawn('node', ['src/http.js'], {
  env: { ...process.env, PORT: String(PORT), MCP_AUTH_TOKEN: TOKEN, SYNOLOGY_HOST: '' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
  server.on('exit', () => reject(new Error('server exited early')));
  setTimeout(() => reject(new Error('server start timeout')), 10000);
});

try {
  console.log('1. 健康检查');
  const health = await (await fetch(`${BASE}/health`)).json();
  if (health.status !== 'ok') fail('health', JSON.stringify(health));
  ok('health', JSON.stringify(health));

  console.log('2. 鉴权（无 token 应 401）');
  const noAuth = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (noAuth.status !== 401) fail('auth', `got ${noAuth.status}`);
  ok('auth', '401 unauthorized');

  console.log('3. 缺少 NAS 凭据应 400');
  const noCred = await rpc('initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' },
  });
  if (noCred.status !== 400) fail('missing credentials', `got ${noCred.status}`);
  ok('missing credentials', '400');

  console.log('4. initialize（带 NAS 凭据 header）');
  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'http-smoke', version: '0.1' },
  }, { headers: nasHeaders });
  if (!init.sid || init.body?.error) fail('initialize', JSON.stringify(init.body));
  const sid = init.sid;
  ok('initialize', `session=${sid.slice(0, 8)}...`);
  await rpc('notifications/initialized', undefined, { sessionId: sid });

  console.log('5. tools/list');
  const tools = await rpc('tools/list', {}, { sessionId: sid, id: 2 });
  const names = tools.body?.result?.tools?.map((t) => t.name) || [];
  if (names.length !== 15) fail('tools/list', `got ${names.length}: ${names}`);
  ok('tools/list', `${names.length} 个工具`);

  console.log('6. 调用 fs_list_shares（真实 NAS）');
  const ls = await rpc('tools/call', { name: 'fs_list_shares', arguments: {} }, { sessionId: sid, id: 3 });
  const sharesText = ls.body?.result?.content?.[0]?.text || '';
  if (!sharesText.includes('"shares"')) fail('fs_list_shares', sharesText.slice(0, 200));
  ok('fs_list_shares', '返回共享文件夹列表');

  console.log('7. 建目录→删目录 回环');
  const share = JSON.parse(sharesText).shares[0].path;
  const mk = await rpc('tools/call', {
    name: 'fs_create_folder',
    arguments: { folder_path: [share], name: ['mcp-http-smoke'], force_parent: true },
  }, { sessionId: sid, id: 4 });
  if (mk.body?.result?.isError) fail('create_folder', JSON.stringify(mk.body.result).slice(0, 200));
  ok('fs_create_folder', `${share}/mcp-http-smoke`);

  const del = await rpc('tools/call', {
    name: 'fs_delete', arguments: { path: [`${share}/mcp-http-smoke`] },
  }, { sessionId: sid, id: 5 });
  if (del.body?.result?.isError) fail('fs_delete', JSON.stringify(del.body.result).slice(0, 200));
  ok('fs_delete', 'taskid 已返回');

  console.log('8. 关闭会话（DELETE /mcp）');
  const closeRes = await fetch(`${BASE}/mcp`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${TOKEN}`, 'mcp-session-id': sid },
  });
  if (closeRes.status !== 200) fail('delete session', `got ${closeRes.status}`);
  ok('delete session', '200');

  console.log(`\n全部通过 (${passed} 项检查)`);
} finally {
  server.kill();
}
