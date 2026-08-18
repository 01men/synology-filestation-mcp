#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { connectFromEnv } from './client.js';
import { registerListTools } from './tools/list.js';
import { registerInfoTools } from './tools/info.js';
import { registerSearchTools } from './tools/search.js';
import { registerCreateFolderTools } from './tools/createFolder.js';
import { registerRenameTools } from './tools/rename.js';
import { registerCopyMoveTools } from './tools/copyMove.js';
import { registerDeleteTools } from './tools/delete.js';
import { registerDownloadTools } from './tools/download.js';
import { registerUploadTools } from './tools/upload.js';
import { registerCompressTools } from './tools/compress.js';
import { registerExtractTools } from './tools/extract.js';

// 简易 .env 加载（避免引入 dotenv 依赖）
try {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const envPath = fileURLToPath(new URL('../.env', import.meta.url));
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {
  /* 无 .env 时使用真实环境变量 */
}

let clientPromise = null;
/** 懒连接：第一次调用工具时才登录 NAS */
function getClient() {
  if (!clientPromise) clientPromise = connectFromEnv();
  return clientPromise;
}

const server = new McpServer({
  name: 'synology-filestation-mcp',
  version: '1.0.0',
});

registerListTools(server, getClient);
registerInfoTools(server, getClient);
registerSearchTools(server, getClient);
registerCreateFolderTools(server, getClient);
registerRenameTools(server, getClient);
registerCopyMoveTools(server, getClient);
registerDeleteTools(server, getClient);
registerDownloadTools(server, getClient);
registerUploadTools(server, getClient);
registerCompressTools(server, getClient);
registerExtractTools(server, getClient);

const transport = new StdioServerTransport();
await server.connect(transport);

process.on('SIGINT', async () => {
  if (clientPromise) {
    const client = await clientPromise.catch(() => null);
    await client?.logout();
  }
  process.exit(0);
});
