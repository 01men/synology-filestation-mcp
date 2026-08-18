#!/usr/bin/env node
// stdio 入口：本地模式，凭据来自环境变量
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { connectFromEnv } from './client.js';
import { createMcpServer } from './server.js';
import { loadDotEnv } from './env.js';

await loadDotEnv();

let clientPromise = null;
/** 懒连接：第一次调用工具时才登录 NAS */
function getClient() {
  if (!clientPromise) clientPromise = connectFromEnv();
  return clientPromise;
}

const server = createMcpServer(getClient);
const transport = new StdioServerTransport();
await server.connect(transport);

process.on('SIGINT', async () => {
  if (clientPromise) {
    const client = await clientPromise.catch(() => null);
    await client?.logout();
  }
  process.exit(0);
});
