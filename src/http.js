#!/usr/bin/env node
// HTTP 入口：远程模式 (Streamable HTTP transport)
// 多用户凭据通过请求头传入：X-NAS-User / X-NAS-Password / X-NAS-Host(可选，缺省用服务端 SYNOLOGY_HOST)
// 多 NAS 路由：请求头 X-NAS-IP 指定目标 NAS 的 IP（或设备名），服务端查 nas-registry.json 得到地址（凭据需客户端头或环境变量提供）
// 若设置了 MCP_AUTH_TOKEN 或存在 nas-tokens.json，请求必须带 Authorization: Bearer <token>
import express from 'express';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { SynologyClient } from './client.js';
import { createMcpServer } from './server.js';
import { loadDotEnv } from './env.js';
import { TokenStore } from './tokens.js';
import { AccountStore } from './accounts.js';
import { registerAdmin } from './admin.js';

await loadDotEnv();

const PORT = Number(process.env.PORT || 3000);
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN || null;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || null;
const DEFAULT_NAS_HOST = process.env.SYNOLOGY_HOST || null;
const IDLE_TTL_MS = Number(process.env.SESSION_IDLE_TTL_MS || 30 * 60 * 1000);

// NAS 注册表：X-NAS-IP -> { name, ip, host }（仅用于路由取地址，不提供凭据；user/password 字段已废弃）
// 文件不存在时注册表为空，行为退化为单 NAS 模式（向后兼容）
const REGISTRY_FILE = process.env.NAS_REGISTRY_FILE
  || fileURLToPath(new URL('../nas-registry.json', import.meta.url));
/** @type {Array<{name:string, ip:string, host:string}>} */
let nasRegistry = [];
try {
  nasRegistry = JSON.parse(readFileSync(REGISTRY_FILE, 'utf8'));
} catch {
  /* 无注册表文件时仅支持 X-NAS-Host / SYNOLOGY_HOST */
}
const registryByIp = new Map(nasRegistry.map((e) => [e.ip, e]));
const registryByName = new Map(nasRegistry.map((e) => [String(e.name).toLowerCase(), e]));

function findNasEntry(key) {
  const k = String(key).trim();
  return registryByIp.get(k) || registryByName.get(k.toLowerCase()) || null;
}

// MCP 访问令牌存储（管理界面可增删）；MCP_AUTH_TOKEN 环境变量作为内置兜底令牌
const TOKENS_FILE = process.env.NAS_TOKENS_FILE
  || fileURLToPath(new URL('../nas-tokens.json', import.meta.url));
const tokenStore = new TokenStore(TOKENS_FILE);

// NAS 账户存储（管理界面可增删）；令牌可绑定账户，持该令牌的会话用所绑定账户登录 DSM
const ACCOUNTS_FILE = process.env.NAS_ACCOUNTS_FILE
  || fileURLToPath(new URL('../nas-accounts.json', import.meta.url));
const accountStore = new AccountStore(ACCOUNTS_FILE);

/** 校验 Bearer token，命中返回 { name, nasIp }，未命中返回 null */
function matchToken(token) {
  if (!token) return null;
  if (AUTH_TOKEN && token === AUTH_TOKEN) return { name: 'env:MCP_AUTH_TOKEN', nasIp: null };
  return tokenStore.get(token);
}

/** @type {Map<string, {transport: StreamableHTTPServerTransport, clientPromise: Promise<SynologyClient>|null, lastActive: number}>} */
const sessions = new Map();

const app = express();
app.use(express.json({ limit: '50mb' }));

// 鉴权：任一有效令牌即可；令牌若绑定 NAS（nasIp），记录到 req 供 initialize 强制路由
app.use('/mcp', (req, res, next) => {
  if (!AUTH_TOKEN && tokenStore.list().length === 0) return next();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const entry = matchToken(token);
  if (!entry) return res.status(401).json({ error: 'unauthorized' });
  req.tokenEntry = entry;
  next();
});

// Token 管理界面（需 ADMIN_TOKEN；未设置则不挂载）
registerAdmin(app, {
  adminToken: ADMIN_TOKEN,
  store: tokenStore,
  accounts: accountStore,
  listNas: () => nasRegistry.map(({ name, ip }) => ({ name, ip })),
});

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    sessions: sessions.size,
    nas_host: DEFAULT_NAS_HOST,
    nas_devices: nasRegistry.map(({ name, ip }) => ({ name, ip })),
  });
});

app.post('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  try {
    if (sessionId && sessions.has(sessionId)) {
      const s = sessions.get(sessionId);
      s.lastActive = Date.now();
      return await s.transport.handleRequest(req, res, req.body);
    }
    if (sessionId) {
      return res.status(404).json({ jsonrpc: '2.0', error: { code: -32000, message: 'session not found' }, id: null });
    }
    if (!isInitializeRequest(req.body)) {
      return res.status(400).json({ jsonrpc: '2.0', error: { code: -32000, message: 'expected initialize request' }, id: null });
    }

    // 从请求头取 NAS 凭据（缺省回落到服务端环境变量，支持服务端统一托管账号）
    // 最高优先级：令牌绑定 NAS 账户（accountId）——host/user/password 全部取账户，忽略客户端 X-NAS-* 头
    // 其次 X-NAS-IP：按 IP/设备名查注册表只用于路由（取 host），注册表不再提供凭据，
    //   凭据必须由客户端 X-NAS-User/X-NAS-Password 或服务端环境变量提供
    // 若令牌绑定了 NAS（管理界面设置），则强制路由到该 NAS，忽略客户端 X-NAS-IP
    let nasHost, nasUser, nasPassword;
    if (req.tokenEntry?.accountId) {
      const account = accountStore.get(req.tokenEntry.accountId);
      if (!account) {
        return res.status(400).json({
          jsonrpc: '2.0',
          error: { code: -32000, message: `令牌绑定的 NAS 账户不存在（可能已被删除）: ${req.tokenEntry.accountId}` },
          id: null,
        });
      }
      nasHost = account.host;
      nasUser = account.user;
      nasPassword = account.password;
    } else {
      const nasIp = req.tokenEntry?.nasIp || req.headers['x-nas-ip'];
      if (nasIp) {
        const entry = findNasEntry(nasIp);
        if (!entry) {
          const available = nasRegistry.map((e) => `${e.name}(${e.ip})`).join(', ') || '(注册表为空)';
          return res.status(400).json({
            jsonrpc: '2.0',
            error: { code: -32000, message: `unknown NASIP: ${nasIp}; available: ${available}` },
            id: null,
          });
        }
        nasHost = entry.host;
        nasUser = req.headers['x-nas-user'] || process.env.SYNOLOGY_USER;
        nasPassword = req.headers['x-nas-password'] || process.env.SYNOLOGY_PASSWORD;
      } else {
        nasHost = req.headers['x-nas-host'] || DEFAULT_NAS_HOST;
        nasUser = req.headers['x-nas-user'] || process.env.SYNOLOGY_USER;
        nasPassword = req.headers['x-nas-password'] || process.env.SYNOLOGY_PASSWORD;
      }
    }
    if (!nasHost || !nasUser || !nasPassword) {
      return res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'missing NAS credentials: X-NAS-IP / X-NAS-Host / X-NAS-User / X-NAS-Password' },
        id: null,
      });
    }

    const session = { transport: null, clientPromise: null, lastActive: Date.now() };
    const getClient = () => {
      if (!session.clientPromise) {
        session.clientPromise = new SynologyClient({ host: nasHost, user: nasUser, password: nasPassword }).connect();
      }
      return session.clientPromise;
    };

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => sessions.set(sid, session),
    });
    session.transport = transport;
    transport.onclose = async () => {
      const sid = transport.sessionId;
      if (sid) sessions.delete(sid);
      if (session.clientPromise) {
        const client = await session.clientPromise.catch(() => null);
        await client?.logout();
      }
    };

    const server = createMcpServer(getClient);
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('[mcp] request error:', err);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'internal error' }, id: null });
    }
  }
});

app.get('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  const s = sessionId && sessions.get(sessionId);
  if (!s) return res.status(404).json({ error: 'session not found' });
  s.lastActive = Date.now();
  await s.transport.handleRequest(req, res);
});

app.delete('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  const s = sessionId && sessions.get(sessionId);
  if (!s) return res.status(404).json({ error: 'session not found' });
  await s.transport.handleRequest(req, res);
});

// 空闲会话清理
setInterval(() => {
  const now = Date.now();
  for (const [sid, s] of sessions) {
    if (now - s.lastActive > IDLE_TTL_MS) {
      sessions.delete(sid);
      s.transport.close().catch(() => {});
    }
  }
}, 60 * 1000).unref();

app.listen(PORT, () => {
  console.log(`synology-filestation-mcp HTTP server listening on :${PORT}`);
  console.log(`  NAS default host: ${DEFAULT_NAS_HOST || '(由客户端 X-NAS-Host 提供)'}`);
  console.log(`  NAS registry: ${nasRegistry.length} 台 (${nasRegistry.map((e) => `${e.name}=${e.ip}`).join(', ') || '未配置，X-NAS-IP 不可用'})`);
  console.log(`  auth tokens: env=${AUTH_TOKEN ? 1 : 0}, file=${tokenStore.list().length} (未配置任何令牌则不鉴权)`);
  console.log(`  NAS accounts: ${accountStore.list().length} 个 (nas-accounts.json)`);
  console.log(`  admin UI: ${ADMIN_TOKEN ? `http://localhost:${PORT}/admin` : 'disabled (设置 ADMIN_TOKEN 开启)'}`);
});
