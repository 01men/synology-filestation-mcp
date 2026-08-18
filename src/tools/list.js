import { z } from 'zod';

const additional = z
  .array(z.string())
  .optional()
  .describe('附加信息字段: real_path,size,owner,time,perm,type,mount_point_type,volume_status');

const toAdditional = (a) => (a ? JSON.stringify(a) : undefined);

export function registerListTools(server, getClient) {
  server.registerTool(
    'fs_list_shares',
    {
      title: '列出共享文件夹',
      description: '列出 NAS 上所有共享文件夹 (SYNO.FileStation.List list_share)',
      inputSchema: {
        additional,
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().optional(),
        sort_by: z.enum(['name', 'user', 'group', 'mtime', 'atime', 'ctime', 'crtime', 'size']).optional(),
        sort_direction: z.enum(['asc', 'desc']).optional(),
        onlywritable: z.boolean().optional().describe('只列出可写的共享文件夹'),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.List', client.entryFor('SYNO.FileStation.List').maxVersion, 'list_share', {
        ...args,
        additional: toAdditional(args.additional),
        onlywritable: args.onlywritable === undefined ? undefined : String(args.onlywritable),
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );

  server.registerTool(
    'fs_list',
    {
      title: '列出目录内容',
      description: '列出指定文件夹下的文件与子目录 (SYNO.FileStation.List list)',
      inputSchema: {
        folder_path: z.string().describe('NAS 上的目录路径，如 /home 或 /volume1/share'),
        additional,
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().optional(),
        sort_by: z.enum(['name', 'user', 'group', 'mtime', 'atime', 'ctime', 'crtime', 'size']).optional(),
        sort_direction: z.enum(['asc', 'desc']).optional(),
        pattern: z.string().optional().describe('文件名通配符过滤，如 *.txt'),
        filetype: z.enum(['all', 'file', 'dir']).optional(),
      },
    },
    async (args) => {
      const client = await getClient();
      const data = await client.get('SYNO.FileStation.List', client.entryFor('SYNO.FileStation.List').maxVersion, 'list', {
        ...args,
        additional: toAdditional(args.additional),
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}
