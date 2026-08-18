import { z } from 'zod';

export function registerSearchTools(server, getClient) {
  server.registerTool(
    'fs_search',
    {
      title: '搜索文件',
      description:
        '在指定目录中按模式搜索文件/目录。内部执行 SYNO.FileStation.Search start + list 并返回结果；任务保留在 NAS 上，可用 fs_search_stop 停止或 fs_search_clean 清理。',
      inputSchema: {
        folder_path: z.string().describe('搜索起始目录，如 /volume1/share'),
        pattern: z.string().optional().describe('文件名通配符，如 *.log；为空匹配全部'),
        extension: z.string().optional().describe('按扩展名过滤，不带点，如 txt'),
        filetype: z.enum(['all', 'file', 'dir']).optional(),
        recursive: z.boolean().optional().describe('是否递归子目录，默认 true'),
        limit: z.number().int().optional().describe('返回条数上限，默认 100'),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (args) => {
      const client = await getClient();
      const ver = client.entryFor('SYNO.FileStation.Search').maxVersion;
      const start = await client.get('SYNO.FileStation.Search', ver, 'start', {
        folder_path: args.folder_path,
        pattern: args.pattern,
        extension: args.extension,
        filetype: args.filetype,
        recursive: args.recursive === undefined ? undefined : String(args.recursive),
      });
      const taskid = start.taskid;
      // 搜索是异步的，轮询 list 直到 finished
      let result = null;
      for (let i = 0; i < 20; i++) {
        result = await client.get('SYNO.FileStation.Search', ver, 'list', {
          taskid,
          offset: args.offset,
          limit: args.limit ?? 100,
          additional: JSON.stringify(['size', 'time', 'type']),
        });
        if (result.finished) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ taskid, ...result }, null, 2) }],
      };
    }
  );

  server.registerTool(
    'fs_search_stop',
    {
      title: '停止搜索任务',
      description: '停止一个或多个搜索任务 (SYNO.FileStation.Search stop)',
      inputSchema: { taskid: z.array(z.string()).min(1) },
    },
    async ({ taskid }) => {
      const client = await getClient();
      await client.get('SYNO.FileStation.Search', client.entryFor('SYNO.FileStation.Search').maxVersion, 'stop', {
        taskid: JSON.stringify(taskid),
      });
      return { content: [{ type: 'text', text: 'stopped' }] };
    }
  );

  server.registerTool(
    'fs_search_clean',
    {
      title: '清理所有搜索任务',
      description: '停止并删除所有搜索任务 (SYNO.FileStation.Search clean)',
      inputSchema: {},
    },
    async () => {
      const client = await getClient();
      await client.get('SYNO.FileStation.Search', client.entryFor('SYNO.FileStation.Search').maxVersion, 'clean');
      return { content: [{ type: 'text', text: 'cleaned' }] };
    }
  );
}
