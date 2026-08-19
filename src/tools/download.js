import { z } from 'zod';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { SynologyApiError } from '../client.js';

export function registerDownloadTools(server, getClient) {
  server.registerTool(
    'fs_download',
    {
      title: '下载文件到本地',
      description:
        '把 NAS 上的文件（多个同名文件会以 zip 打包）下载到运行 MCP 服务的本机目录 (SYNO.FileStation.Download)',
      inputSchema: {
        path: z.array(z.string()).min(1).describe('NAS 上的文件/文件夹路径'),
        local_dir: z.string().optional().describe('本地保存目录，缺省用 SYNOLOGY_DOWNLOAD_DIR 或当前目录'),
        mode: z.enum(['download', 'open']).optional().describe('download=强制下载，open=尝试预览；默认 download'),
      },
    },
    async (args) => {
      const client = await getClient();
      const entry = client.entryFor('SYNO.FileStation.Download');

      // 包一层透明重登录：sid 过期时自动重登重试
      const { buf, filename } = await client.withReauth(async () => {
        const qs = new URLSearchParams({
          api: 'SYNO.FileStation.Download',
          version: String(entry.maxVersion),
          method: 'download',
          path: JSON.stringify(args.path),
          mode: args.mode ?? 'download',
          _sid: client.sid,
        });
        const res = await fetch(`${client.host}/webapi/${entry.path}?${qs}`);
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const json = await res.json();
          if (!json.success) throw new SynologyApiError('SYNO.FileStation.Download', json.error?.code ?? -1, json.error?.errors);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        // 从 Content-Disposition 取文件名，取不到就用最后一个路径段
        const cd = res.headers.get('content-disposition') || '';
        const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i);
        const fallback = path.posix.basename(args.path[args.path.length - 1]) + (args.path.length > 1 ? '.zip' : '');
        const filename = m ? decodeURIComponent(m[1].trim()) : fallback;
        return { buf, filename };
      });
      const dir = args.local_dir || process.env.SYNOLOGY_DOWNLOAD_DIR || process.cwd();
      await mkdir(dir, { recursive: true });
      const dest = path.join(dir, filename);
      await writeFile(dest, buf);
      return { content: [{ type: 'text', text: JSON.stringify({ saved_to: dest, bytes: buf.length }, null, 2) }] };
    }
  );
}
