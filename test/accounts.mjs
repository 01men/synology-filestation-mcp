// NAS 账户分组令牌自测：账户 CRUD → 令牌绑定 → 引用保护 → 持令牌 initialize 路由 → 旧式令牌回归 → X-NAS-IP 不再提供注册表凭据
// 不依赖真实 NAS：账户 host 指向不可达地址，仅验证凭据解析路由
// 用法: npm run test:accounts
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 3998;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_TOKEN = 'test-admin-accounts';
const ENV_TOKEN = 'test-env-token';
const TMP_DIR = fileURLToPath(new URL('./tmp', import.meta.url));
const ACCOUNTS_FILE = `${TMP_DIR}/accounts-${process.pid}.json`;
const TOKENS_FILE = `${TMP_DIR}/tokens-${process.pid}.json`;
const REGISTRY_FILE = `${TMP_DIR}/registry-${process.pid}.json`;

let passed = 0;
const ok = (n, d = '') => { passed++; console.log(`  ✔ ${n}${d ? ' — ' + d : ''}`); };
const fail = (n, d) => { console.log(`  ✘ ${n} — ${d}`); process.exit(1); };

function parseSse(text) {
  const lines = text.split('\n').filter((l) => l.startsWith('data:'));
  return JSON.parse(lines.length ? lines[lines.length - 1].slice(5) : text);
}

async function adminApi(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function rpc(token, method, params, { sessionId, id = 1, extraHeaders = {} } = {}) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      ...extraHeaders,
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  return { status: res.status, sid: res.headers.get('mcp-session-id'), body: text ? parseSse(text) : null };
}

// 启动服务（全部存储指向临时文件，不触碰真实 nas-accounts.json / nas-tokens.json / nas-registry.json）
mkdirSync(TMP_DIR, { recursive: true });
// 注册表故意带 user/password 字段：用于验证这些字段已被废弃、不再作为凭据来源
writeFileSync(REGISTRY_FILE, JSON.stringify([
  { name: 'Test_NAS', ip: '10.255.255.1', host: 'http://10.255.255.1:5000', user: 'qhadmin', password: 'should-be-ignored' },
]));
const server = spawn(process.execPath, ['src/http.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    ADMIN_TOKEN,
    MCP_AUTH_TOKEN: ENV_TOKEN,
    NAS_ACCOUNTS_FILE: ACCOUNTS_FILE,
    NAS_TOKENS_FILE: TOKENS_FILE,
    NAS_REGISTRY_FILE: REGISTRY_FILE,
    SYNOLOGY_HOST: '', SYNOLOGY_USER: '', SYNOLOGY_PASSWORD: '',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
  server.on('exit', () => reject(new Error('server exited early')));
  setTimeout(() => reject(new Error('server start timeout')), 10000);
});

try {
  console.log('1. 创建 NAS 账户，列表不含明文密码');
  const create = await adminApi('/admin/api/accounts', {
    method: 'POST',
    body: JSON.stringify({ name: '测试账户', host: 'http://127.0.0.1:1', user: 'tester', password: 's3cret' }),
  });
  if (create.status !== 201 || !create.body?.id) fail('create account', JSON.stringify(create.body));
  if ('password' in create.body) fail('create account', '响应包含 password 字段');
  const acc = create.body;
  const list = await adminApi('/admin/api/accounts');
  const listed = list.body?.find((a) => a.id === acc.id);
  if (!listed || 'password' in listed) fail('list accounts', JSON.stringify(list.body));
  ok('账户创建与列表', `id=${acc.id}`);

  console.log('2. 缺字段创建应 400');
  const bad = await adminApi('/admin/api/accounts', {
    method: 'POST',
    body: JSON.stringify({ name: '缺密码', host: 'http://127.0.0.1:1', user: 'tester' }),
  });
  if (bad.status !== 400) fail('missing field', `got ${bad.status}`);
  ok('缺字段校验', '400');

  console.log('3. 非法 accountId 创建令牌应 400');
  const badTok = await adminApi('/admin/api/tokens', {
    method: 'POST',
    body: JSON.stringify({ name: '坏绑定', accountId: 'deadbeefdeadbeef' }),
  });
  if (badTok.status !== 400) fail('bad accountId', `got ${badTok.status}`);
  ok('非法 accountId 校验', '400');

  console.log('4. 创建绑定账户的令牌');
  const tok = await adminApi('/admin/api/tokens', {
    method: 'POST',
    body: JSON.stringify({ name: '绑定账户令牌', accountId: acc.id }),
  });
  if (tok.status !== 201 || !tok.body?.token || tok.body.accountId !== acc.id) {
    fail('create bound token', JSON.stringify(tok.body));
  }
  ok('绑定账户令牌', `accountId=${tok.body.accountId}`);

  console.log('5. 删除被令牌引用的账户应 400');
  const delRef = await adminApi(`/admin/api/accounts/${acc.id}`, { method: 'DELETE' });
  if (delRef.status !== 400) fail('delete referenced account', `got ${delRef.status}`);
  ok('引用保护', '400');

  console.log('6. 持账户绑定令牌 initialize（host 不可达，验证路由用了账户凭据而非 missing credentials）');
  const init = await rpc(tok.body.token, 'initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'accounts-test', version: '0.1' },
  });
  if (init.status === 400 && String(init.body?.error?.message || '').includes('missing NAS credentials')) {
    fail('initialize with bound account', '走了凭据头分支而不是账户分支');
  }
  if (init.status !== 200 || !init.sid) fail('initialize with bound account', `got ${init.status}: ${JSON.stringify(init.body)}`);
  ok('initialize', '凭据解析通过（非 missing-credentials 400）');
  await rpc(tok.body.token, 'notifications/initialized', undefined, { sessionId: init.sid });
  const call = await rpc(tok.body.token, 'tools/call', { name: 'fs_list_shares', arguments: {} }, { sessionId: init.sid, id: 2 });
  if (!call.body?.result?.isError) fail('tools/call on unreachable host', JSON.stringify(call.body).slice(0, 200));
  ok('tools/call 连接失败', '证明用了账户的 host (127.0.0.1:1)');

  console.log('7. 回归：环境令牌 initialize 缺凭据应 400 missing NAS credentials');
  const noCred = await rpc(ENV_TOKEN, 'initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' },
  });
  if (noCred.status !== 400 || !String(noCred.body?.error?.message || '').includes('missing NAS credentials')) {
    fail('env token missing creds', `got ${noCred.status}: ${JSON.stringify(noCred.body)}`);
  }
  ok('旧式鉴权与凭据解析', '400 missing NAS credentials');

  console.log('8. 回归：X-NAS-IP 只路由不提供凭据（注册表 user/password 已废弃）');
  const viaIp = await rpc(ENV_TOKEN, 'initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' },
  }, { extraHeaders: { 'X-NAS-IP': '10.255.255.1' } });
  if (viaIp.status !== 400 || !String(viaIp.body?.error?.message || '').includes('missing NAS credentials')) {
    fail('X-NAS-IP registry creds', `注册表凭据仍生效？got ${viaIp.status}: ${JSON.stringify(viaIp.body)}`);
  }
  ok('X-NAS-IP 不再提供注册表凭据', '400 missing NAS credentials');

  console.log('9. 先删令牌再删账户应成功');
  const delTok = await adminApi(`/admin/api/tokens/${tok.body.token}`, { method: 'DELETE' });
  if (delTok.status !== 200) fail('delete token', `got ${delTok.status}`);
  const delAcc = await adminApi(`/admin/api/accounts/${acc.id}`, { method: 'DELETE' });
  if (delAcc.status !== 200) fail('delete account', `got ${delAcc.status}`);
  ok('删除令牌与账户', '200');

  console.log(`\n全部通过 (${passed} 项检查)`);
} finally {
  server.kill();
  rmSync(ACCOUNTS_FILE, { force: true });
  rmSync(TOKENS_FILE, { force: true });
  rmSync(REGISTRY_FILE, { force: true });
}
