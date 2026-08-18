import { z } from 'zod';

export function registerCompressTools(server, getClient) {
  server.registerTool(
    'fs_compress',
    {
      title: '压缩文件/文件夹',
      description:
        '把一个或多个文件/文件夹压缩为 zip/7z 等归档，异步执行返回 taskid，可用 fs_task_status 查询进度 (SYNO.FileStation.Compress)',
      inputSchema: {
        path: z.array(z.string()).min(1).describe('要压缩的源路径列表'),
        dest_file_path: z.string().describe('目标压缩包完整路径，如 /volume1/share/archive.zip'),
        level: z.enum(['store', 'fastest', 'fast', 'normal', 'maximum', 'ultra']).optional().describe('压缩级别，默认 normal'),
        mode: z.enum(['create', 'update', 'refresh', 'sync']).optional().describe('create=新建, update=追加更新, refresh=刷新, sync=同步'),
        format: z.enum(['zip', '7z']).optional().describe('压缩格式，默认 zip'),
        password: z.string().optional().describe('压缩包密码（可选）'),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.Compress', client.entryFor('SYNO.FileStation.Compress').maxVersion, 'start', {
        path: JSON.stringify(args.path),
        dest_file_path: args.dest_file_path,
        level: args.level,
        mode: args.mode,
        format: args.format,
        password: args.password,
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}
