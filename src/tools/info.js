import { z } from 'zod';

export function registerInfoTools(server, getClient) {
  server.registerTool(
    'fs_get_info',
    {
      title: '获取文件/目录信息',
      description: '获取一个或多个文件/目录的详细信息（底层调用 SYNO.FileStation.List getinfo）',
      inputSchema: {
        path: z.array(z.string()).min(1).describe('一个或多个 NAS 路径'),
        additional: z
          .array(z.string())
          .optional()
          .describe('附加信息字段: real_path,size,owner,time,perm,type,mount_point_type,volume_status'),
      },
    },
    async ({ path, additional }) => {
      const client = await getClient();
      const ver = client.entryFor('SYNO.FileStation.List').maxVersion;
      // 官方文档中文件信息查询为 SYNO.FileStation.List 的 getinfo 方法
      const data = await client.get('SYNO.FileStation.List', ver, 'getinfo', {
        path: JSON.stringify(path),
        // List v2 要求 JSON 数组格式
        additional: additional ? JSON.stringify(additional) : undefined,
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}
