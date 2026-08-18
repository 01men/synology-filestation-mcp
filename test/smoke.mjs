// 对真实 NAS 的全链路冒烟测试
// 用法: SYNOLOGY_HOST=... SYNOLOGY_USER=... SYNOLOGY_PASSWORD=... node test/smoke.mjs
import { SynologyClient } from '../src/client.js';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP_DIR = fileURLToPath(new URL('./tmp', import.meta.url));
let passed = 0;

function ok(name, detail = '') {
  passed++;
  console.log(`  ✔ ${name}${detail ? ' — ' + detail : ''}`);
}

async function waitTask(client, taskid, label) {
  const ver = client.entryFor('SYNO.FileStation.BackgroundTask').maxVersion;
  for (let i = 0; i < 30; i++) {
    const data = await client.get('SYNO.FileStation.BackgroundTask', ver, 'list', { taskid });
    const st = (data.tasks || []).find((t) => t.taskid === taskid);
    if (st?.finished) {
      if (st.progress < 0) throw new Error(`${label} task failed: ${JSON.stringify(st)}`);
      return st;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} task timeout`);
}

const client = new SynologyClient({
  host: process.env.SYNOLOGY_HOST,
  user: process.env.SYNOLOGY_USER,
  password: process.env.SYNOLOGY_PASSWORD,
});

try {
  console.log('1. 连接与认证');
  await client.connect();
  ok('discover + login', `sid=${client.sid.slice(0, 8)}...`);

  console.log('2. 列出共享文件夹');
  const shares = await client.get('SYNO.FileStation.List', client.entryFor('SYNO.FileStation.List').maxVersion, 'list_share', { onlywritable: 'true' });
  if (!shares.shares?.length) throw new Error('no writable share');
  const share = shares.shares[0].path;
  ok('list_share', `writable share: ${share}`);

  const testDir = `${share}/mcp-smoke-test`;

  // 前置清理：删除上次可能遗留的测试产物（忽略错误）
  try {
    const pre = await client.get('SYNO.FileStation.Delete', client.entryFor('SYNO.FileStation.Delete').maxVersion, 'start', {
      path: JSON.stringify([testDir, `${share}/hello-renamed.txt`]),
      accurate_progress: 'false',
    });
    await waitTask(client, pre.taskid, 'pre-clean');
  } catch {
    /* 无残留时忽略 */
  }

  console.log('3. 创建测试文件夹');
  await client.get('SYNO.FileStation.CreateFolder', client.entryFor('SYNO.FileStation.CreateFolder').maxVersion, 'create', {
    folder_path: JSON.stringify([share]),
    name: JSON.stringify(['mcp-smoke-test']),
    force_parent: 'true',
  });
  ok('create folder', testDir);

  console.log('4. 上传文件');
  await mkdir(TMP_DIR, { recursive: true });
  const localFile = path.join(TMP_DIR, 'hello.txt');
  await writeFile(localFile, 'hello from synology-filestation-mcp\n');
  const buf = await readFile(localFile);
  const upEntry = client.entryFor('SYNO.FileStation.Upload');
  const form = new FormData();
  form.append('api', 'SYNO.FileStation.Upload');
  form.append('version', '2');
  form.append('method', 'upload');
  form.append('path', testDir);
  form.append('create_parents', 'true');
  form.append('overwrite', 'true');
  form.append('_sid', client.sid);
  form.append('file', new Blob([buf]), 'hello.txt');
  const upRes = await (
    await fetch(`${client.host}/webapi/${upEntry.path}`, {
      method: 'POST',
      body: form,
      headers: { Cookie: `id=${client.sid}` },
    })
  ).json();
  if (!upRes.success) throw new Error(`upload failed: ${JSON.stringify(upRes.error)}`);
  ok('upload', `${buf.length} bytes`);

  console.log('5. 列出目录内容');
  const listed = await client.get('SYNO.FileStation.List', client.entryFor('SYNO.FileStation.List').maxVersion, 'list', {
    folder_path: testDir,
    additional: 'size,time',
  });
  if (!listed.files?.some((f) => f.name === 'hello.txt')) throw new Error('uploaded file not found in list');
  ok('list', `${listed.files.length} file(s)`);

  console.log('6. 获取文件信息');
  const iVer = client.entryFor('SYNO.FileStation.List').maxVersion;
  const info = await client.get('SYNO.FileStation.List', iVer, 'getinfo', {
    path: JSON.stringify([`${testDir}/hello.txt`]),
    additional: JSON.stringify(['size', 'time']),
  });
  ok('getinfo', `size=${info.files[0].additional?.size}`);

  console.log('7. 重命名');
  await client.get('SYNO.FileStation.Rename', client.entryFor('SYNO.FileStation.Rename').maxVersion, 'rename', {
    path: JSON.stringify([`${testDir}/hello.txt`]),
    name: JSON.stringify(['hello-renamed.txt']),
  });
  ok('rename', 'hello.txt -> hello-renamed.txt');

  console.log('8. 复制（异步任务）');
  const cp = await client.get('SYNO.FileStation.CopyMove', client.entryFor('SYNO.FileStation.CopyMove').maxVersion, 'start', {
    path: JSON.stringify([`${testDir}/hello-renamed.txt`]),
    dest_folder_path: share,
    overwrite: 'true',
    remove_src: 'false',
  });
  await waitTask(client, cp.taskid, 'copy');
  ok('copy_move', `taskid=${cp.taskid}`);

  console.log('9. 搜索');
  const sVer = client.entryFor('SYNO.FileStation.Search').maxVersion;
  let found = false;
  // 搜索服务对刚写入的文件可能有可见性延迟，允许重试
  for (let attempt = 0; attempt < 5 && !found; attempt++) {
    const search = await client.get('SYNO.FileStation.Search', sVer, 'start', { folder_path: testDir, pattern: 'hello*', recursive: 'true' });
    let results = null;
    for (let i = 0; i < 20; i++) {
      results = await client.get('SYNO.FileStation.Search', sVer, 'list', { taskid: search.taskid, limit: 10 });
      if (results.finished) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    found = !!results.files?.some((f) => f.name === 'hello-renamed.txt');
    if (!found) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!found) throw new Error('search did not find renamed file');
  ok('search', 'found hello-renamed.txt');
  await client.get('SYNO.FileStation.Search', sVer, 'clean').catch(() => {});

  console.log('10. 下载');
  const dlEntry = client.entryFor('SYNO.FileStation.Download');
  const qs = new URLSearchParams({
    api: 'SYNO.FileStation.Download',
    version: String(dlEntry.maxVersion),
    method: 'download',
    path: JSON.stringify([`${testDir}/hello-renamed.txt`]),
    mode: 'download',
    _sid: client.sid,
  });
  const dlRes = await fetch(`${client.host}/webapi/${dlEntry.path}?${qs}`);
  const content = Buffer.from(await dlRes.arrayBuffer()).toString();
  if (!content.includes('hello from synology-filestation-mcp')) throw new Error('download content mismatch');
  ok('download', 'content verified');

  console.log('11. 清理（删除测试文件夹与复制的文件）');
  const del = await client.get('SYNO.FileStation.Delete', client.entryFor('SYNO.FileStation.Delete').maxVersion, 'start', {
    path: JSON.stringify([testDir, `${share}/hello-renamed.txt`]),
    accurate_progress: 'false',
  });
  await waitTask(client, del.taskid, 'delete');
  ok('delete', `taskid=${del.taskid}`);

  console.log(`\n全部通过 (${passed} 项检查)`);
} finally {
  await client.logout();
}
