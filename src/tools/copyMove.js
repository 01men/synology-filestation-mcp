import { z } from 'zod';

export function registerCopyMoveTools(server, getClient) {
  server.registerTool(
    'fs_copy_move',
    {
      title: '复制/移动文件',
      description:
        '复制或移动文件/文件夹，异步执行并返回 taskid，可用 fs_task_status 查询进度 (SYNO.FileStation.CopyMove)',
      inputSchema: {
        path: z.array(z.string()).min(1).describe('源路径列表'),
        dest_folder_path: z.string().describe('目标目录'),
        overwrite: z.boolean().optional().describe('同名时是否覆盖'),
        remove_src: z.boolean().describe('true=移动，false=复制'),
        accurate_progress: z.boolean().optional().describe('是否先计算精确大小以获得准确进度'),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.CopyMove', client.entryFor('SYNO.FileStation.CopyMove').maxVersion, 'start', {
        path: JSON.stringify(args.path),
        dest_folder_path: args.dest_folder_path,
        overwrite: args.overwrite === undefined ? undefined : String(args.overwrite),
        remove_src: String(args.remove_src),
        accurate_progress: args.accurate_progress === undefined ? undefined : String(args.accurate_progress),
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );

  server.registerTool(
    'fs_task_status',
    {
      title: '查询后台任务状态',
      description: '查询 CopyMove/Delete 等后台任务的进度与结果 (SYNO.FileStation.BackgroundTask)',
      inputSchema: {
        taskid: z.string().describe('任务 ID'),
      },
    },
    async ({ taskid }) => {
      const client = await getClient();
      // DSM 7.x 的 BackgroundTask 只有 list 方法（无 status），按 taskid 过滤
      const data = await client.get('SYNO.FileStation.BackgroundTask', client.entryFor('SYNO.FileStation.BackgroundTask').maxVersion, 'list', {
        taskid,
      });
      const tasks = data.tasks || [];
      const found = tasks.filter((t) => t.taskid === taskid);
      return { content: [{ type: 'text', text: JSON.stringify(found.length ? found : tasks, null, 2) }] };
    }
  );
}
