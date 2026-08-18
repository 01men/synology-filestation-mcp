import { z } from 'zod';

export function registerExtractTools(server, getClient) {
  server.registerTool(
    'fs_extract',
    {
      title: '解压缩文件',
      description:
        '解压 NAS 上的压缩包到指定目录，异步执行返回 taskid，可用 fs_task_status 查询进度 (SYNO.FileStation.Extract)',
      inputSchema: {
        file_path: z.string().describe('NAS 上的压缩包路径'),
        dest_folder_path: z.string().describe('解压目标目录'),
        overwrite: z.boolean().optional().describe('同名时是否覆盖'),
        keep_dir: z.boolean().optional().describe('保留压缩包内目录结构，默认 true'),
        create_subfolder: z.boolean().optional().describe('以压缩包名创建子目录解压'),
        password: z.string().optional().describe('压缩包密码（如有）'),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.Extract', client.entryFor('SYNO.FileStation.Extract').maxVersion, 'start', {
        file_path: args.file_path,
        dest_folder_path: args.dest_folder_path,
        overwrite: args.overwrite === undefined ? undefined : String(args.overwrite),
        keep_dir: args.keep_dir === undefined ? undefined : String(args.keep_dir),
        create_subfolder: args.create_subfolder === undefined ? undefined : String(args.create_subfolder),
        password: args.password,
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}
