import { z } from 'zod';

export function registerRenameTools(server, getClient) {
  server.registerTool(
    'fs_rename',
    {
      title: '重命名文件/文件夹',
      description: '重命名一个或多个文件/文件夹 (SYNO.FileStation.Rename)',
      inputSchema: {
        path: z.array(z.string()).min(1).describe('要重命名的完整路径'),
        name: z.array(z.string()).min(1).describe('新名称（仅文件名，不含路径），与 path 一一对应'),
        search_taskid: z.string().optional().describe('若配合搜索任务重命名结果，提供 taskid'),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.Rename', client.entryFor('SYNO.FileStation.Rename').maxVersion, 'rename', {
        path: JSON.stringify(args.path),
        name: JSON.stringify(args.name),
        search_taskid: args.search_taskid,
        additional: 'size,time,type',
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}
