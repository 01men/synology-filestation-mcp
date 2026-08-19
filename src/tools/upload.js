import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SynologyApiError } from '../client.js';

export function registerUploadTools(server, getClient) {
  server.registerTool(
    'fs_upload',
    {
      title: '上传文件到 NAS',
      description: '把本机文件上传到 NAS 指定目录 (SYNO.FileStation.Upload，multipart/form-data)',
      inputSchema: {
        local_file: z.string().describe('本机文件完整路径'),
        dest_path: z.string().describe('NAS 目标目录，如 /volume1/share/folder'),
        create_parents: z.boolean().optional().describe('目标目录不存在时自动创建，默认 true'),
        overwrite: z.boolean().optional().describe('同名时是否覆盖，默认 true'),
      },
    },
    async (args) => {
      const client = await getClient();
      const entry = client.entryFor('SYNO.FileStation.Upload');
      const buf = await readFile(args.local_file);
      const filename = path.basename(args.local_file);

      // 包一层透明重登录：sid 过期时自动重登重试（表单里的 _sid 需要重建）
      await client.withReauth(async () => {
        const form = new FormData();
        form.append('api', 'SYNO.FileStation.Upload');
        // 使用 version 2：实测 v3 下 overwrite 参数不生效（同名文件返回 414）
        form.append('version', '2');
        form.append('method', 'upload');
        form.append('path', args.dest_path);
        form.append('create_parents', String(args.create_parents ?? true));
        form.append('overwrite', String(args.overwrite ?? true));
        form.append('_sid', client.sid);
        form.append('file', new Blob([buf]), filename);

        const res = await fetch(`${client.host}/webapi/${entry.path}`, {
          method: 'POST',
          body: form,
          headers: { Cookie: `id=${client.sid}` },
        });
        const json = await res.json();
        if (!json.success) throw new SynologyApiError('SYNO.FileStation.Upload', json.error?.code ?? -1, json.error?.errors);
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ uploaded: `${args.dest_path}/${filename}`, bytes: buf.length }, null, 2) }],
      };
    }
  );
}
