#!/usr/bin/env node
// HTTP 入口：远程模式 (Streamable HTTP transport)
// 多用户凭据通过请求头传入：X-NAS-User / X-NAS-Password / X-NAS-Host(可选，缺省用服务端 SYNOLOGY_HOST)
// 若设置了 MCP_AUTH_TOKEN，请求必须带 Authorization: Bearer <token>
import express from 'express';
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { SynologyClient } from './client.js';
import { createMcpServer } from './server.js';
import { loadDotEnv } from './env.js';

await loadDotEnv();

const PORT = Number(process.env.PORT || 3000);
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN || null;
const DEFAULT_NAS_HOST = process.env.SYNOLOGY_HOST || null;
const IDLE_TTL_MS = Number(process.env.SESSION_IDLE_TTL_MS || 30 * 60 * 1000);

/** @type {Map<string, {transport: StreamableHTTPServerTransport, clientPromise: Promise<SynologyClient>|null, lastActive: number}>} */
const sessions = new Map();

const app = express();
app.use(express.json({ limit: '50mb' }));

// 简易鉴权
app.use('/mcp', (req, res, next) => {
  if (!AUTH_TOKEN) return next();
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token !== AUTH_TOKEN) return res.status(401).json({ error: 'unauthorized' });
  next();
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', sessions: sessions.size, nas_host: DEFAULT_NAS_HOST });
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
    const nasHost = req.headers['x-nas-host'] || DEFAULT_NAS_HOST;
    const nasUser = req.headers['x-nas-user'] || process.env.SYNOLOGY_USER;
    const nasPassword = req.headers['x-nas-password'] || process.env.SYNOLOGY_PASSWORD;
    if (!nasHost || !nasUser || !nasPassword) {
      return res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'missing NAS credentials: X-NAS-Host / X-NAS-User / X-NAS-Password' },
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
  console.log(`  auth token: ${AUTH_TOKEN ? 'enabled' : 'disabled (设置 MCP_AUTH_TOKEN 开启)'}`);
});
