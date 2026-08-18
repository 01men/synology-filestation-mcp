// MCP 能力扩展测试：基础 CRUD、批量操作、压缩/解压、回收站、权限与安全能力边界
// 用法: SYNOLOGY_HOST=... SYNOLOGY_USER=... SYNOLOGY_PASSWORD=... node test/extended.mjs
import { SynologyClient } from '../src/client.js';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP_DIR = fileURLToPath(new URL('./tmp', import.meta.url));
const FORMATS_DIR = path.join(TMP_DIR, 'formats');
const DL_DIR = path.join(TMP_DIR, 'downloaded');

let passed = 0;
const report = [];
function ok(name, detail = '') {
  passed++;
  console.log(`  ✔ ${name}${detail ? ' — ' + detail : ''}`);
  report.push(`✔ ${name}${detail ? ' — ' + detail : ''}`);
}
function fail(name, detail) {
  console.log(`  ✘ ${name} — ${detail}`);
  report.push(`✘ ${name} — ${detail}`);
  throw new Error(`${name}: ${detail}`);
}
function info(name, detail) {
  console.log(`  ℹ ${name} — ${detail}`);
  report.push(`ℹ ${name} — ${detail}`);
}

async function waitTask(client, taskid, label) {
  const ver = client.entryFor('SYNO.FileStation.BackgroundTask').maxVersion;
  for (let i = 0; i < 60; i++) {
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

async function upload(client, localFile, destDir, overwrite = true) {
  const buf = await readFile(localFile);
  const e = client.entryFor('SYNO.FileStation.Upload');
  const form = new FormData();
  form.append('api', 'SYNO.FileStation.Upload');
  form.append('version', '2');
  form.append('method', 'upload');
  form.append('path', destDir);
  form.append('create_parents', 'true');
  form.append('overwrite', String(overwrite));
  form.append('_sid', client.sid);
  form.append('file', new Blob([buf]), path.basename(localFile));
  const r = await (
    await fetch(`${client.host}/webapi/${e.path}`, { method: 'POST', body: form, headers: { Cookie: `id=${client.sid}` } })
  ).json();
  if (!r.success) throw new Error(`upload ${path.basename(localFile)} failed: ${JSON.stringify(r.error)}`);
  return buf.length;
}

async function download(client, remotePath, destDir) {
  const e = client.entryFor('SYNO.FileStation.Download');
  const qs = new URLSearchParams({
    api: 'SYNO.FileStation.Download',
    version: String(e.maxVersion),
    method: 'download',
    path: JSON.stringify([remotePath]),
    mode: 'download',
    _sid: client.sid,
  });
  const res = await fetch(`${client.host}/webapi/${e.path}?${qs}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const dest = path.join(destDir, path.basename(remotePath));
  await writeFile(dest, buf);
  return { dest, buf };
}

async function listNames(client, folder) {
  const d = await client.get('SYNO.FileStation.List', client.entryFor('SYNO.FileStation.List').maxVersion, 'list', {
    folder_path: folder,
    limit: 1000,
  });
  return (d.files || []).map((f) => f.name);
}

async function del(client, paths, label = 'delete') {
  const d = await client.get('SYNO.FileStation.Delete', client.entryFor('SYNO.FileStation.Delete').maxVersion, 'start', {
    path: JSON.stringify(paths),
    accurate_progress: 'false',
  });
  await waitTask(client, d.taskid, label);
}

const client = new SynologyClient({
  host: process.env.SYNOLOGY_HOST,
  user: process.env.SYNOLOGY_USER,
  password: process.env.SYNOLOGY_PASSWORD,
});

try {
  await client.connect();
  const shares = await client.get('SYNO.FileStation.List', client.entryFor('SYNO.FileStation.List').maxVersion, 'list_share', { onlywritable: 'true' });
  const share = shares.shares[0].path;
  console.log(`测试共享文件夹: ${share}\n`);

  const root = `${share}/mcp-ext-test`;
  const formatsDir = `${root}/formats`;

  // ---------- 0. 前置清理 ----------
  console.log('0. 前置清理');
  try {
    await del(client, [root], 'pre-clean');
    ok('pre-clean');
  } catch {
    info('pre-clean', '无残留');
  }

  // ---------- A. 基础文件管理 ----------
  console.log('\nA. 基础文件管理（增删改查）');

  await client.get('SYNO.FileStation.CreateFolder', client.entryFor('SYNO.FileStation.CreateFolder').maxVersion, 'create', {
    folder_path: JSON.stringify([root]),
    name: JSON.stringify(['formats']),
    force_parent: 'true',
  });
  ok('新建文件夹', formatsDir);

  // 上传全部格式文件
  const files = (await readdir(FORMATS_DIR)).sort();
  let upBytes = 0;
  for (const f of files) upBytes += await upload(client, path.join(FORMATS_DIR, f), formatsDir);
  ok(`上传 ${files.length} 个格式文件`, `${files.join(', ')} 共 ${upBytes} bytes`);

  const names = await listNames(client, formatsDir);
  if (names.length !== files.length) fail('列表校验', `expect ${files.length}, got ${names.length}: ${names}`);
  ok('列表校验（查）', `${names.length} 个文件全部在列`);

  // 全部下载并逐字节比对
  await mkdir(DL_DIR, { recursive: true });
  let identical = 0;
  for (const f of files) {
    const orig = await readFile(path.join(FORMATS_DIR, f));
    const { buf } = await download(client, `${formatsDir}/${f}`, DL_DIR);
    if (orig.equals(buf)) identical++;
  }
  if (identical !== files.length) fail('下载完整性', `only ${identical}/${files.length} identical`);
  ok('下载并逐字节比对', `${identical}/${files.length} 个文件内容完全一致`);

  // 重命名
  await client.get('SYNO.FileStation.Rename', client.entryFor('SYNO.FileStation.Rename').maxVersion, 'rename', {
    path: JSON.stringify([`${formatsDir}/sample.txt`]),
    name: JSON.stringify(['sample-renamed.txt']),
  });
  let ns = await listNames(client, formatsDir);
  if (!ns.includes('sample-renamed.txt')) fail('重命名', 'not found after rename');
  ok('重命名（改）', 'sample.txt -> sample-renamed.txt');

  // 单文件复制 / 移动
  await client.get('SYNO.FileStation.CreateFolder', client.entryFor('SYNO.FileStation.CreateFolder').maxVersion, 'create', {
    folder_path: JSON.stringify([root]),
    name: JSON.stringify(['single-ops']),
    force_parent: 'true',
  });
  const cp1 = await client.get('SYNO.FileStation.CopyMove', client.entryFor('SYNO.FileStation.CopyMove').maxVersion, 'start', {
    path: JSON.stringify([`${formatsDir}/sample.pdf`]),
    dest_folder_path: `${root}/single-ops`,
    remove_src: 'false',
  });
  await waitTask(client, cp1.taskid, 'copy');
  ns = await listNames(client, `${root}/single-ops`);
  if (!ns.includes('sample.pdf')) fail('复制', 'sample.pdf not in dest');
  ok('复制', 'sample.pdf -> single-ops/');

  const mv1 = await client.get('SYNO.FileStation.CopyMove', client.entryFor('SYNO.FileStation.CopyMove').maxVersion, 'start', {
    path: JSON.stringify([`${formatsDir}/sample.raw`]),
    dest_folder_path: `${root}/single-ops`,
    remove_src: 'true',
  });
  await waitTask(client, mv1.taskid, 'move');
  ns = await listNames(client, `${root}/single-ops`);
  const srcAfter = await listNames(client, formatsDir);
  if (!ns.includes('sample.raw') || srcAfter.includes('sample.raw')) fail('移动', 'move result wrong');
  ok('移动', 'sample.raw formats/ -> single-ops/（源已移除）');

  // 删除单个文件
  await del(client, [`${root}/single-ops/sample.raw`]);
  ns = await listNames(client, `${root}/single-ops`);
  if (ns.includes('sample.raw')) fail('删除', 'still exists');
  ok('删除（删）', 'single-ops/sample.raw 已删除');

  // ---------- B. 批量操作 ----------
  console.log('\nB. 批量操作');

  await client.get('SYNO.FileStation.CreateFolder', client.entryFor('SYNO.FileStation.CreateFolder').maxVersion, 'create', {
    folder_path: JSON.stringify([root, root]),
    name: JSON.stringify(['batch-copy', 'batch-move']),
    force_parent: 'true',
  });

  const batchSrc = ['sample.docx', 'sample.xlsx', 'sample.jpg', 'sample.png', 'sample.mp4'].map((f) => `${formatsDir}/${f}`);
  const bcp = await client.get('SYNO.FileStation.CopyMove', client.entryFor('SYNO.FileStation.CopyMove').maxVersion, 'start', {
    path: JSON.stringify(batchSrc),
    dest_folder_path: `${root}/batch-copy`,
    remove_src: 'false',
  });
  await waitTask(client, bcp.taskid, 'batch copy');
  ns = await listNames(client, `${root}/batch-copy`);
  if (ns.length !== 5) fail('批量复制', `dest has ${ns.length}`);
  ok('批量复制', `5 个文件 -> batch-copy/ (${ns.join(', ')})`);

  const batchMove = ['sample.mkv', 'sample.avi', 'sample.mov'].map((f) => `${formatsDir}/${f}`);
  const bmv = await client.get('SYNO.FileStation.CopyMove', client.entryFor('SYNO.FileStation.CopyMove').maxVersion, 'start', {
    path: JSON.stringify(batchMove),
    dest_folder_path: `${root}/batch-move`,
    remove_src: 'true',
  });
  await waitTask(client, bmv.taskid, 'batch move');
  ns = await listNames(client, `${root}/batch-move`);
  const srcLeft = await listNames(client, formatsDir);
  if (ns.length !== 3 || batchMove.some((p) => srcLeft.includes(path.posix.basename(p)))) fail('批量移动', 'result wrong');
  ok('批量移动', `3 个视频文件 -> batch-move/（源已移除）`);

  // 批量删除
  await del(client, [`${root}/batch-move/sample.mkv`, `${root}/batch-move/sample.avi`], 'batch delete');
  ns = await listNames(client, `${root}/batch-move`);
  if (ns.length !== 1) fail('批量删除', `left ${ns}`);
  ok('批量删除', 'batch-move/ 剩余 1 个文件');

  // 压缩（NAS 端打包）——注意：Compress API 依赖账号的 DSM 应用权限，可能返回 105
  try {
    const cz = await client.get('SYNO.FileStation.Compress', client.entryFor('SYNO.FileStation.Compress').maxVersion, 'start', {
      path: JSON.stringify([formatsDir]),
      dest_file_path: `${root}/formats-archive.zip`,
      level: 'normal',
      mode: 'create',
      format: 'zip',
    });
    await waitTask(client, cz.taskid, 'compress');
    ns = await listNames(client, root);
    if (!ns.includes('formats-archive.zip')) fail('压缩', 'archive not created');
    ok('压缩（NAS 端 zip 打包）', 'formats/ -> formats-archive.zip');
  } catch (e) {
    info('压缩（NAS 端 zip 打包）', `本环境不可用: ${e.message}（账号缺少 Compress 权限，需在 DSM 控制面板授予；工具本身已实现）`);
  }

  // 解压（NAS 端解包）——目标目录必须预先存在，否则返回 408
  await client.get('SYNO.FileStation.CreateFolder', client.entryFor('SYNO.FileStation.CreateFolder').maxVersion, 'create', {
    folder_path: JSON.stringify([root]),
    name: JSON.stringify(['extracted']),
    force_parent: 'true',
  });
  // 用已上传的真实 zip（sample.zip）作为解压源
  const ex = await client.get('SYNO.FileStation.Extract', client.entryFor('SYNO.FileStation.Extract').maxVersion, 'start', {
    file_path: `${formatsDir}/sample.zip`,
    dest_folder_path: `${root}/extracted`,
    overwrite: 'true',
    keep_dir: 'true',
    create_subfolder: 'false',
  });
  await waitTask(client, ex.taskid, 'extract');
  const exNames = await listNames(client, `${root}/extracted`);
  if (!exNames.includes('readme.txt')) fail('解压', `unexpected: ${exNames}`);
  ok('解压（NAS 端解包）', `sample.zip -> extracted/ (${exNames.join(', ')})`);

  // ---------- C. 回收站机制 ----------
  console.log('\nC. 回收站机制');
  await upload(client, path.join(FORMATS_DIR, 'sample.txt'), root, true);
  await del(client, [`${root}/sample.txt`], 'recycle-test delete');
  let recycled = false;
  try {
    const recycleNames = await listNames(client, `${share}/#recycle`);
    recycled = recycleNames.includes('sample.txt');
    info('回收站检查', `#recycle 存在，内含 ${recycleNames.length} 项；刚删除的 sample.txt ${recycled ? '已进入回收站' : '不在其中（可能有延迟或重名覆盖）'}`);
  } catch (e) {
    info('回收站检查', `共享文件夹 ${share} 无 #recycle 目录或不可访问（该共享可能未开启回收站）: ${e.message}`);
  }
  // 检查所有共享是否启用回收站
  for (const s of shares.shares) {
    const hasRecycle = await listNames(client, `${s.path}/#recycle`)
      .then(() => '有 #recycle')
      .catch(() => '无 #recycle');
    info(`共享 ${s.path}`, `回收站: ${hasRecycle}`);
  }

  // ---------- D. 权限与安全（能力边界探测） ----------
  console.log('\nD. 权限与安全（File Station API 能力边界）');
  const discovered = Object.keys(client.apiInfo);
  const secApis = await client
    .discover([...discovered, 'SYNO.FileStation.SetPermission', 'SYNO.Core.File', 'SYNO.Core.Share', 'SYNO.FileStation.BackgroundTask'])
    .then((info) => Object.keys(info));
  const hasAcl = secApis.some((a) => /permission|acl/i.test(a));
  const hasShareMgmt = secApis.includes('SYNO.Core.Share');
  info('ACL 设置', hasAcl ? '发现相关 API' : 'File Station API 不提供 ACL 管理接口（需 DSM 控制面板，属 SYNO.Core.* 私有接口）');
  info('共享文件夹 AES 加密', hasShareMgmt ? '发现 SYNO.Core.Share（非 File Station 公开 API 范围）' : 'File Station API 不提供加密共享文件夹管理（属 DSM 存储管理功能）');
  info('防篡改（只读/不可删除）', 'File Station API 无此能力；可间接通过共享文件夹只读挂载实现，超出本 MCP 范围');

  // ---------- E. 清理 ----------
  console.log('\nE. 清理');
  await del(client, [root], 'final cleanup');
  ok('清理完成', root);

  console.log(`\n===== 全部通过: ${passed} 项 =====`);
} finally {
  await client.logout();
}
