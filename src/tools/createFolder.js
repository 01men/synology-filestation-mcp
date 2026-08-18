import { z } from 'zod';

export function registerCreateFolderTools(server, getClient) {
  server.registerTool(
    'fs_create_folder',
    {
      title: '创建文件夹',
      description: '在指定父目录下创建一个或多个文件夹 (SYNO.FileStation.CreateFolder)',
      inputSchema: {
        folder_path: z.array(z.string()).min(1).describe('父目录路径，如 ["/volume1/share"]'),
        name: z.array(z.string()).min(1).describe('新文件夹名称，与 folder_path 一一对应'),
        force_parent: z.boolean().optional().describe('父目录不存在时是否自动创建'),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.CreateFolder', client.entryFor('SYNO.FileStation.CreateFolder').maxVersion, 'create', {
        folder_path: JSON.stringify(args.folder_path),
        name: JSON.stringify(args.name),
        force_parent: args.force_parent === undefined ? undefined : String(args.force_parent),
        additional: 'size,time,type',
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}
