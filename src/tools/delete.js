import { z } from 'zod';

export function registerDeleteTools(server, getClient) {
  server.registerTool(
    'fs_delete',
    {
      title: '删除文件/文件夹',
      description:
        '删除文件/文件夹，异步执行并返回 taskid，可用 fs_task_status 查询进度 (SYNO.FileStation.Delete)。注意：删除不可恢复。',
      inputSchema: {
        path: z.array(z.string()).min(1).describe('要删除的路径列表'),
        accurate_progress: z.boolean().optional().describe('是否先计算精确大小以获得准确进度'),
        search_taskid: z.string().optional(),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.Delete', client.entryFor('SYNO.FileStation.Delete').maxVersion, 'start', {
        path: JSON.stringify(args.path),
        accurate_progress: args.accurate_progress === undefined ? undefined : String(args.accurate_progress),
        search_taskid: args.search_taskid,
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}
