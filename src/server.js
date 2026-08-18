// 共享的 MCP Server 构建：注册全部 File Station 工具
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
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

/**
 * @param {() => Promise<import('./client.js').SynologyClient>} getClient 懒获取已连接的 NAS 客户端
 */
export function createMcpServer(getClient) {
  const server = new McpServer({
    name: 'synology-filestation-mcp',
    version: '1.1.0',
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
  return server;
}
